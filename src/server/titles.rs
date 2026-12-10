//! Thread titles from the first message (#150), like T3 Code names threads.
//!
//! Without a `[small_model]` endpoint the title comes from a one-shot
//! `claude -p` on the user's own login: the cheapest model, no tools, no
//! settings, hooks or MCP servers, no saved session, in a neutral folder.
//! Anything that goes wrong (no CLI, a usage limit, a timeout, an empty
//! answer) falls back to the first words of the message. It runs on its own
//! thread, so a turn never waits for it.

use std::io::{Read, Write};
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::Value;

/// How long the CLI may take before the fallback is used.
pub(super) const TIMEOUT: Duration = Duration::from_secs(20);
/// The most of the message the model sees.
const MAX_MESSAGE: usize = 4000;
const MAX_OUTPUT: u64 = 65_536;
const MAX_WORDS: usize = 8;
const FALLBACK_WORDS: usize = 6;
const MAX_CHARS: usize = 60;
const INSTRUCTION: &str = "You name chat threads. Given the first message of a thread, reply with \
a short topic title of 2 to 6 words in sentence case, like \"Explain traefik setup\". No quotes, \
no trailing period, no preamble. Reply with the title only; never answer the message.";

static RUNNING: AtomicUsize = AtomicUsize::new(0);
/// Most title processes at once.
const MAX_RUNNING: usize = 4;

/// A place among the [`MAX_RUNNING`] title processes, given back on drop.
pub(super) struct Slot;

impl Slot {
    pub(super) fn take() -> Option<Self> {
        RUNNING
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
                (n < MAX_RUNNING).then_some(n + 1)
            })
            .ok()
            .map(|_| Self)
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        RUNNING.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Characters a title never keeps: controls and bidi overrides.
pub(super) fn shown(c: char) -> bool {
    !c.is_control()
        && !matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// `words` joined, at most [`MAX_CHARS`] long (cut between words), without
/// trailing punctuation, first letter upper case.
fn finish<'a>(words: impl Iterator<Item = &'a str>, max_words: usize) -> Option<String> {
    let mut out = String::new();
    for word in words.take(max_words) {
        if out.chars().count() + 1 + word.chars().count() > MAX_CHARS {
            if out.is_empty() {
                out = word.chars().take(MAX_CHARS).collect();
            }
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    let out = out.trim_end_matches(['.', ',', ';', ':', '-', ' ']);
    let mut chars = out.chars();
    let first = chars.next()?;
    Some(first.to_uppercase().chain(chars).collect())
}

/// Marks a model wraps a title or its label in.
const WRAP: &[char] = &['"', '\'', '`', '*', '_', '“', '”', '‘', '’', '«', '»'];

/// `line` without the label a model puts before its title ("Title:",
/// "Thread title:", "Here is the title:"). Only those words make a label, so
/// "Docker: fix DNS" or "Page title: wrong font" stay as they are.
fn unlabel(line: &str) -> &str {
    let Some((label, rest)) = line.split_once(':') else {
        return line;
    };
    let label = label.to_lowercase();
    let mut words = label.split_whitespace().map(|w| w.trim_matches(WRAP)).rev();
    let named = match words.next() {
        Some("title") => true,
        Some("name") => matches!(words.clone().next(), Some("thread" | "chat")),
        _ => false,
    };
    let filler = |w| {
        matches!(
            w,
            "thread"
                | "chat"
                | "conversation"
                | "session"
                | "suggested"
                | "proposed"
                | "short"
                | "the"
                | "a"
                | "here"
                | "is"
                | "here's"
        )
    };
    if named && words.all(filler) {
        rest.trim()
    } else {
        line
    }
}

/// A model's answer as a title: its first line without a label, markdown,
/// quotes or a trailing period, at most [`MAX_WORDS`] words.
pub(super) fn tidy(raw: &str) -> Option<String> {
    // A label alone on its line has the title below it.
    let line = raw.lines().find_map(|l| {
        let l: String = l.chars().filter(|&c| shown(c)).collect();
        let l = unlabel(
            l.trim()
                .trim_start_matches(['#', '*', '-', '>', ' '])
                .trim(),
        );
        let l = l.trim_matches(|c: char| WRAP.contains(&c) || c.is_whitespace());
        (!l.is_empty()).then(|| l.to_string())
    })?;
    let line = line.trim_end_matches('.').trim_matches(WRAP);
    finish(line.split_whitespace(), MAX_WORDS)
}

/// The title when no model answers: the message's first words.
pub(super) fn fallback(message: &str) -> Option<String> {
    let text: String = message
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .filter(|&c| shown(c))
        .collect();
    finish(
        text.split_whitespace()
            .map(|w| w.trim_matches(|c: char| matches!(c, '"' | '`' | '*' | '_' | '#'))),
        FALLBACK_WORDS,
    )
}

/// Ask `program` (a `claude` executable) for a title of `message`.
pub(super) fn from_cli(
    program: &str,
    env: &[(String, String)],
    message: &str,
    timeout: Duration,
) -> Result<String, String> {
    one_shot(program, env, INSTRUCTION, "title", message, timeout)?
        .as_deref()
        .and_then(tidy)
        .ok_or_else(|| "the title model returned no title".into())
}

/// One locked-down `claude -p` call on the cheapest model: no tools,
/// settings, hooks, MCP servers or slash commands, no saved session, in a
/// neutral folder, its own process group, stopped at `timeout`. The
/// message goes in as data after `system`; the answer is the `result` text
/// of its JSON output. `what` names the call in errors ("title").
pub(super) fn one_shot(
    program: &str,
    env: &[(String, String)],
    system: &str,
    what: &str,
    message: &str,
    timeout: Duration,
) -> Result<Option<String>, String> {
    #[cfg(test)]
    if !program.starts_with('/') {
        return Err("tests only run a fake by full path".into());
    }
    let mut command = Command::new(program);
    command
        .args(["-p", "--model", "haiku", "--output-format", "json"])
        .args(["--no-session-persistence", "--tools", ""])
        .args(["--setting-sources", "", "--strict-mcp-config"])
        .args(["--disable-slash-commands", "--system-prompt", system])
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        // Its own group to stop as a whole, in the daemon's session, so
        // the orphan reaper leaves it alone.
        .process_group(0);
    for name in ["PARENT", "SOCKET", "PANE_TOKEN"] {
        for var in crate::compat::env_names(name) {
            command.env_remove(var);
        }
    }
    command.env_remove("CLAUDECODE");
    command.envs(env.iter().map(|(k, v)| (k, v)));
    let mut child = command
        .spawn()
        .map_err(|e| format!("starting {program}: {e}"))?;
    let message: String = message.chars().take(MAX_MESSAGE).collect();
    let mut stdin = child.stdin.take().unwrap();
    let wrote = stdin.write_all(format!("First message of the thread:\n\n{message}\n").as_bytes());
    drop(stdin);
    let stdout = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.take(MAX_OUTPUT).read_to_end(&mut out);
        let _ = tx.send(out);
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                // SAFETY: the group is the child's own (`process_group(0)`).
                unsafe { libc::killpg(child.id() as i32, libc::SIGKILL) };
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("the {what} model timed out"));
            }
        }
    };
    wrote.map_err(|e| format!("writing the message: {e}"))?;
    let out = rx
        .recv_timeout(Duration::from_secs(1))
        .map_err(|_| format!("no answer from the {what} model"))?;
    let reply: Value = serde_json::from_slice(&out)
        .map_err(|_| format!("the {what} model gave no JSON result"))?;
    if !status.success() || reply["is_error"] != false {
        return Err(format!("the {what} model failed"));
    }
    Ok(reply["result"].as_str().map(String::from))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_answers_become_short_plain_titles() {
        assert_eq!(
            tidy("\"Explain traefik setup.\"").as_deref(),
            Some("Explain traefik setup")
        );
        assert_eq!(
            tidy("\n\nTitle: **fix the login bug**\nMore text").as_deref(),
            Some("Fix the login bug")
        );
        assert_eq!(
            tidy("“Plan a trip to Tunisia”").as_deref(),
            Some("Plan a trip to Tunisia")
        );
        assert_eq!(
            tidy("# Debug \u{202e}nginx\x1b logs").as_deref(),
            Some("Debug nginx logs")
        );
        let long = tidy("one two three four five six seven eight nine ten").unwrap();
        assert_eq!(long, "One two three four five six seven eight");
        let wide = tidy(&format!("{} end", "x".repeat(80))).unwrap();
        assert!(wide.chars().count() <= MAX_CHARS, "{wide}");
        assert_eq!(tidy("  \n \"\" \n"), None);
        assert_eq!(tidy("..."), None);
    }

    #[test]
    fn a_label_before_a_title_goes_and_a_real_colon_stays() {
        for raw in [
            "Thread title: Touch recorded.txt file",
            "**Thread title:** Touch recorded.txt file",
            "**Thread Title**: Touch recorded.txt file",
            "\"Chat title: Touch recorded.txt file\"",
            "Here's a short title: Touch recorded.txt file",
            "Thread name: touch recorded.txt file.",
            "Thread title:\n\nTouch recorded.txt file",
        ] {
            assert_eq!(
                tidy(raw).as_deref(),
                Some("Touch recorded.txt file"),
                "{raw:?}"
            );
        }
        for real in [
            "Docker: fix DNS lookups",
            "Page title: wrong font",
            "Fix title: casing in header",
            "Rename title: and subtitle fields",
            "Variable name: pick a better one",
            "Subtitle: sync offsets",
        ] {
            assert_eq!(tidy(real).as_deref(), Some(real), "{real:?}");
        }
    }

    #[test]
    fn the_fallback_is_the_first_words_of_the_message() {
        assert_eq!(
            fallback("  can you explain\nhow my traefik setup routes containers?").as_deref(),
            Some("Can you explain how my traefik")
        );
        assert_eq!(fallback("Fix it.").as_deref(), Some("Fix it"));
        assert_eq!(fallback(" \n\t "), None);
        let one = fallback(&"y".repeat(200)).unwrap();
        assert_eq!(one.chars().count(), MAX_CHARS);
    }

    mod server {
        use std::time::{Duration, Instant};

        use super::super::super::agent_panes::tests::{FAKE, Harness};
        use super::super::super::delegation::Delegation;
        use crate::proto::{Request, SpawnReq};

        fn titled(h: &mut Harness, pane: u32, message: &str) -> Option<String> {
            h.server.user_agent_prompt(pane, message).unwrap();
            h.pump("the title", |s| {
                !s.panes[&pane].agent.as_ref().unwrap().pending_title
            });
            h.server.panes[&pane]
                .agent
                .as_ref()
                .unwrap()
                .links
                .title
                .clone()
        }

        fn auto(name: &str) -> Harness {
            let mut h = Harness::with_store(name);
            h.server.cfg.agents.auto_title = true;
            h
        }

        #[test]
        fn a_first_message_gets_a_title_that_survives_a_restart() {
            let mut h = auto("title-cli");
            let pane = h.new_agent();
            let id = h.server.panes[&pane].agent.as_ref().unwrap().id.clone();
            let title = titled(&mut h, pane, "can you explain how my traefik setup works");
            assert_eq!(title.as_deref(), Some("Explain traefik setup"));
            assert_eq!(h.server.panes[&pane].meta().title, "Explain traefik setup");
            let log = std::fs::read_to_string(h.dir.join("fake.log")).unwrap();
            let call = log
                .lines()
                .find(|l| l.contains("--no-session-persistence"))
                .unwrap();
            for flag in [
                r#""-p", "--model", "haiku""#,
                r#""--tools", """#,
                r#""--setting-sources", """#,
                r#""--strict-mcp-config""#,
            ] {
                assert!(call.contains(flag), "{flag} in {call}");
            }
            assert!(log.contains("my traefik setup works"), "{log}");
            // Only the first message names the thread.
            h.server
                .user_agent_prompt(pane, "and now something else")
                .unwrap();
            assert!(!h.server.panes[&pane].agent.as_ref().unwrap().pending_title);

            let h = h.restart();
            let restored = h
                .server
                .panes
                .values()
                .find(|p| p.agent.as_ref().is_some_and(|a| a.id == id))
                .unwrap();
            assert_eq!(restored.meta().title, "Explain traefik setup");
            assert_eq!(restored.title(), "Explain traefik setup");
        }

        #[test]
        fn without_an_answer_the_title_is_the_first_words() {
            let mut h = auto("title-fallback");
            let pane = h.new_agent();
            h.server
                .agent_mut(pane)
                .unwrap()
                .spec
                .env
                .push(("FAKE_TITLE".into(), "fail".into()));
            let title = titled(&mut h, pane, "please look at the failing nginx config now");
            assert_eq!(title.as_deref(), Some("Please look at the failing nginx"));
        }

        #[test]
        fn a_rename_wins_and_stops_auto_titles() {
            let mut h = auto("title-rename");
            let pane = h.new_agent();
            let id = h.server.panes[&pane].agent.as_ref().unwrap().id.clone();
            h.server.agent_rename(pane, &id, "My name").unwrap();
            h.server.user_agent_prompt(pane, "explain traefik").unwrap();
            assert!(!h.server.panes[&pane].agent.as_ref().unwrap().pending_title);

            // Renamed while the title is on its way.
            let other = h.new_agent();
            let id = h.server.panes[&other].agent.as_ref().unwrap().id.clone();
            h.server
                .user_agent_prompt(other, "explain traefik")
                .unwrap();
            assert!(h.server.panes[&other].agent.as_ref().unwrap().pending_title);
            h.server.agent_rename(other, &id, "Mine").unwrap();
            h.pump("the title", |s| {
                !s.panes[&other].agent.as_ref().unwrap().pending_title
            });
            let agent = h.server.panes[&other].agent.as_ref().unwrap();
            assert!(agent.links.title.is_none());
            assert_eq!(h.server.panes[&other].meta().title, "Mine");
            let h = h.restart();
            let restored = h
                .server
                .panes
                .values()
                .find(|p| p.agent.as_ref().is_some_and(|a| a.id == id))
                .unwrap();
            assert_eq!(restored.meta().title, "Mine");
        }

        #[test]
        fn delegated_threads_and_the_switch_keep_their_titles() {
            let mut h = auto("title-delegated");
            let pane = h.new_agent();
            h.server.agent_mut(pane).unwrap().links.delegation = Some(Delegation {
                parent: None,
                title: Some("Helper".into()),
                read_only: false,
                permission: Default::default(),
                max: None,
            });
            h.server.user_agent_prompt(pane, "explain traefik").unwrap();
            assert!(!h.server.panes[&pane].agent.as_ref().unwrap().pending_title);

            h.server.cfg.agents.auto_title = false;
            let off = h.new_agent();
            h.server.user_agent_prompt(off, "explain traefik").unwrap();
            assert!(!h.server.panes[&off].agent.as_ref().unwrap().pending_title);
        }

        fn spawned(h: &mut Harness, req: SpawnReq) -> u32 {
            let reply = h.server.request(Request::Spawn(req));
            assert_eq!(reply["ok"], true, "{reply}");
            reply["pane"]["id"].as_u64().unwrap() as u32
        }

        fn task(h: &Harness, task: &str) -> SpawnReq {
            SpawnReq {
                preset: Some("fake-agent".into()),
                cwd: Some(h.dir.display().to_string()),
                task: Some(task.into()),
                ..Default::default()
            }
        }

        #[test]
        fn a_spawned_or_sent_task_titles_an_untitled_thread() {
            let mut h = auto("title-spawn");
            let req = task(&h, "run the test suite and fix what fails");
            let outside = spawned(&mut h, req);
            assert_eq!(
                h.server.panes[&outside].meta().title,
                "Run the test suite and fix"
            );
            let parent = h.new_agent();
            let token = h.server.panes[&parent].token.clone();
            let req = SpawnReq {
                from: Some(parent),
                token: Some(token),
                cwd: None,
                ..task(&h, "count the examples")
            };
            let helper = spawned(&mut h, req);
            assert_eq!(h.server.panes[&helper].meta().title, "Count the examples");
            let req = SpawnReq {
                name: Some("tests".into()),
                ..task(&h, "count again")
            };
            let named = spawned(&mut h, req);
            assert_eq!(h.server.panes[&named].meta().title, "tests");

            // `perch send` as a thread's first message names it once.
            let sent = h.new_agent();
            h.server.agent_prompt(sent, "look at nginx").unwrap();
            h.server.agent_prompt(sent, "and now traefik").unwrap();
            assert_eq!(h.server.panes[&sent].meta().title, "Look at nginx");

            let id = h.server.panes[&outside].agent.as_ref().unwrap().id.clone();
            let h = h.restart();
            let pane = h.server.pane_of(&id).unwrap();
            assert_eq!(
                h.server.panes[&pane].meta().title,
                "Run the test suite and fix"
            );
        }

        #[test]
        fn a_stored_untitled_thread_is_named_when_it_is_restored() {
            // Off, as before spawned threads were named: no title is stored.
            let mut h = Harness::with_store("title-restore");
            let req = task(&h, "summarise the open pull requests");
            let pane = spawned(&mut h, req);
            assert_eq!(h.server.panes[&pane].meta().title, "claude");
            let id = h.server.panes[&pane].agent.as_ref().unwrap().id.clone();
            let h = h.restart_with(|cfg| cfg.agents.auto_title = true);
            let pane = h.server.pane_of(&id).unwrap();
            assert_eq!(
                h.server.panes[&pane].meta().title,
                "Summarise the open pull requests"
            );
            // Kept without the setting, like any generated title.
            let h = h.restart();
            let pane = h.server.pane_of(&id).unwrap();
            assert_eq!(
                h.server.panes[&pane].meta().title,
                "Summarise the open pull requests"
            );
        }

        #[test]
        fn a_slow_cli_is_stopped_at_the_timeout() {
            let env = [("FAKE_TITLE".to_string(), "hang".to_string())];
            let start = Instant::now();
            let e = super::from_cli(FAKE, &env, "explain", Duration::from_millis(500)).unwrap_err();
            assert!(e.contains("timed out"), "{e}");
            assert!(start.elapsed() < Duration::from_secs(5));
            let e = super::from_cli("claude", &[], "explain", Duration::from_secs(1)).unwrap_err();
            assert!(e.contains("full path"), "{e}");
        }
    }
}
