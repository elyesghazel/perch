//! Signing in to Claude or Codex from the app (#248).
//!
//! The CLI's own sign-in runs as a child process of the daemon (the same
//! command, environment and account folder as the terminal sign-in of #35),
//! with its output read instead of shown in a terminal. Codex's
//! `login --device-auth` prints a page and a code; Claude's `auth login` prints
//! a page and then waits for the code that page shows. Both go to the app,
//! which polls until the process ends. The token stays with the CLI: perch
//! only ever reads the page and the code, and never keeps the pasted code.

use std::io::{Read, Write};
use std::os::unix::process::CommandExt;
use std::process::{ChildStdin, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::setup::{PROVIDERS, command, program};
use super::state::Server;

/// A sign-in that nobody finishes is stopped after this.
const LIMIT: Duration = if cfg!(test) {
    Duration::from_secs(20)
} else {
    Duration::from_secs(15 * 60)
};
/// The most output kept: a prompt is a few lines.
const MAX_OUT: usize = 32 * 1024;
const MAX_URL: usize = 2048;
const MAX_CODE_INPUT: usize = 1024;

/// What the CLI asked the user to do.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Prompt {
    pub url: Option<String>,
    pub code: Option<String>,
}

/// `text` without terminal escapes and control characters other than newlines.
pub(super) fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.peek() {
                Some('[') => {
                    chars.next();
                    for c in chars.by_ref() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    // An OSC ends with BEL or ESC \.
                    while let Some(c) = chars.next() {
                        if c == '\u{7}' || (c == '\u{1b}' && chars.next_if_eq(&'\\').is_some()) {
                            break;
                        }
                    }
                }
                _ => {
                    chars.next();
                }
            },
            '\n' => out.push('\n'),
            '\r' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

/// An https URL fit to show and open: no spaces, no credentials in it.
fn url_ok(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    url.len() <= MAX_URL
        && !host.is_empty()
        && !host.contains('@')
        && url.chars().all(|c| c.is_ascii_graphic())
}

/// A device code like `ABCD-1234` or `ABCD-EFGHI`.
fn code_ok(token: &str) -> bool {
    let Some((a, b)) = token.split_once('-') else {
        return false;
    };
    let part = |s: &str| {
        (3..=8).contains(&s.len())
            && s.chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
    };
    part(a) && part(b)
}

/// The page and the code in what a CLI printed so far.
pub(super) fn parse_prompt(output: &str) -> Prompt {
    let text = plain(output);
    let mut prompt = Prompt::default();
    for token in text.split_whitespace() {
        let token = token
            .trim_matches(|c: char| matches!(c, '(' | ')' | '<' | '>' | '"' | '\'' | ',' | '.'));
        if prompt.url.is_none() && url_ok(token) {
            prompt.url = Some(token.to_owned());
        } else if prompt.code.is_none() && code_ok(token) {
            prompt.code = Some(token.to_owned());
        }
    }
    prompt
}

/// A pasted code: what an OAuth page shows, nothing a shell or the CLI could
/// take for more.
pub(super) fn pasted_ok(code: &str) -> bool {
    (1..=MAX_CODE_INPUT).contains(&code.len())
        && code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '#' | '.' | '~' | '='))
}

#[derive(Default)]
struct Inner {
    out: String,
    /// None while it runs; then whether it signed in.
    exit: Option<bool>,
    stdin: Option<ChildStdin>,
    cancelled: bool,
}

/// One sign-in in progress or finished.
pub(super) struct Login {
    provider: &'static str,
    inner: Arc<Mutex<Inner>>,
    pid: u32,
}

impl Login {
    fn view(&self) -> Value {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let prompt = parse_prompt(&inner.out);
        let (state, error) = match inner.exit {
            None if prompt.url.is_some() => ("waiting", None),
            None => ("starting", None),
            Some(true) => ("done", None),
            Some(false) if inner.cancelled => ("cancelled", None),
            Some(false) => ("failed", Some("Sign-in did not finish. Start it again.")),
        };
        json!({
            "ok": true,
            "state": state,
            "url": prompt.url,
            "code": prompt.code,
            // Claude's page shows a code that is pasted back here.
            "paste": self.provider == "claude" && state == "waiting",
            "error": error,
        })
    }

    fn stop(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.cancelled = true;
            inner.stdin = None;
        }
        kill_group(self.pid);
    }

    fn running(&self) -> bool {
        self.inner
            .lock()
            .map(|inner| inner.exit.is_none())
            .unwrap_or(false)
    }
}

fn kill_group(pid: u32) {
    if pid > 1 {
        // SAFETY: the group is the child's own (`process_group(0)`); a stale
        // pid after the child was reaped is guarded by `exit` being set first.
        unsafe { libc::killpg(pid as i32, libc::SIGKILL) };
    }
}

fn read_into(mut from: impl Read + Send + 'static, inner: Arc<Mutex<Inner>>) {
    std::thread::spawn(move || {
        let mut buf = [0u8; 2048];
        while let Ok(n) = from.read(&mut buf) {
            if n == 0 {
                return;
            }
            if let Ok(mut inner) = inner.lock()
                && inner.out.len() < MAX_OUT
            {
                inner.out.push_str(&String::from_utf8_lossy(&buf[..n]));
            }
        }
    });
}

impl Server {
    /// `provider_login`: `start`, `poll`, `input` (a pasted code) or `cancel`
    /// the sign-in of the agent account `preset`.
    pub(super) fn provider_login(
        &mut self,
        preset: &str,
        action: &str,
        code: Option<&str>,
    ) -> Value {
        let err = |e: &str| json!({"ok": false, "error": e});
        match action {
            "start" => {
                if let Some(old) = self.logins.get(preset)
                    && old.running()
                {
                    return old.view();
                }
                match self.login_spawn(preset) {
                    Ok(login) => {
                        self.logins.insert(preset.to_owned(), login);
                        self.logins[preset].view()
                    }
                    Err(e) => err(&e),
                }
            }
            "poll" => match self.logins.get(preset) {
                Some(login) => login.view(),
                None => json!({"ok": true, "state": "none"}),
            },
            "input" => {
                let Some(code) = code.map(str::trim).filter(|c| pasted_ok(c)) else {
                    return err("that is not a sign-in code");
                };
                let Some(login) = self.logins.get(preset) else {
                    return err("no sign-in is running");
                };
                let mut inner = login.inner.lock().unwrap_or_else(|e| e.into_inner());
                let sent = inner.stdin.as_mut().is_some_and(|stdin| {
                    writeln!(stdin, "{code}")
                        .and_then(|()| stdin.flush())
                        .is_ok()
                });
                drop(inner);
                if sent {
                    login.view()
                } else {
                    err("the sign-in is no longer waiting for a code")
                }
            }
            "cancel" => {
                if let Some(login) = self.logins.remove(preset) {
                    login.stop();
                }
                json!({"ok": true, "state": "none"})
            }
            _ => err("unknown sign-in step"),
        }
    }

    fn login_spawn(&self, preset: &str) -> Result<Login, String> {
        let found = self
            .account_preset(preset)
            .ok_or_else(|| "sign-in is for an installed Claude or Codex account".to_string())?;
        let provider = PROVIDERS
            .iter()
            .find(|p| Some(p.id) == found.agent.as_deref())
            .ok_or_else(|| "no sign-in for this provider".to_string())?;
        let bin = program(found).ok_or_else(|| super::agent_cli::missing_preset(found))?;
        let mut cmd = command(found, &bin, provider.sign_in);
        // No browser from a daemon without a screen would hang some CLIs.
        cmd.env("BROWSER", "true")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0);
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("could not start it ({})", e.kind()))?;
        let pid = child.id();
        let inner = Arc::new(Mutex::new(Inner {
            stdin: child.stdin.take(),
            ..Inner::default()
        }));
        if let Some(out) = child.stdout.take() {
            read_into(out, inner.clone());
        }
        if let Some(out) = child.stderr.take() {
            read_into(out, inner.clone());
        }
        let shared = inner.clone();
        std::thread::spawn(move || {
            let started = Instant::now();
            let ok = loop {
                match child.try_wait() {
                    Ok(Some(status)) => break status.success(),
                    Ok(None) if started.elapsed() < LIMIT => {
                        std::thread::sleep(Duration::from_millis(150));
                    }
                    _ => {
                        let _ = child.kill();
                        kill_group(child.id());
                        let _ = child.wait();
                        break false;
                    }
                }
            };
            if let Ok(mut inner) = shared.lock() {
                inner.stdin = None;
                inner.exit = Some(ok);
            }
        });
        Ok(Login {
            provider: provider.id,
            inner,
            pid,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::server::agent_panes::tests::Harness;

    #[test]
    fn codex_device_output_gives_the_page_and_the_code() {
        let out = "\u{1b}[1mWelcome to Codex\u{1b}[0m\n\n1. Open this link\n   \u{1b}[94mhttps://auth.example.com/codex/device\u{1b}[0m\n\n2. Enter this one-time code\n   \u{1b}[94mAB12-CD34E\u{1b}[0m\n";
        assert_eq!(
            parse_prompt(out),
            Prompt {
                url: Some("https://auth.example.com/codex/device".into()),
                code: Some("AB12-CD34E".into())
            }
        );
    }

    #[test]
    fn claude_output_gives_a_page_and_no_code() {
        let out = "Opening browser to sign in...\nIf the browser didn't open, visit: https://claude.ai/oauth/authorize?code=true&client_id=x&state=y\n";
        let prompt = parse_prompt(out);
        assert_eq!(
            prompt.url.as_deref(),
            Some("https://claude.ai/oauth/authorize?code=true&client_id=x&state=y")
        );
        assert_eq!(prompt.code, None);
    }

    #[test]
    fn only_https_pages_without_credentials_count() {
        for bad in [
            "http://example.com/x",
            "javascript:alert(1)",
            "https://user:pw@example.com/",
            "https:///nohost",
        ] {
            assert_eq!(parse_prompt(bad).url, None, "{bad}");
        }
        assert_eq!(parse_prompt("version 1.2.3-beta").code, None);
        assert_eq!(parse_prompt("Not-logged").code, None);
    }

    #[test]
    fn escapes_and_control_characters_are_dropped() {
        assert_eq!(
            plain("a\u{1b}[31mb\u{1b}[0m\r\nc\u{7}d\u{1b}]0;title\u{7}e"),
            "ab\ncde"
        );
    }

    #[test]
    fn a_pasted_code_is_one_plain_token() {
        assert!(pasted_ok("abc123-_#XYZ"));
        for bad in ["", "a b", "a;b", "a\nb", "$(x)", &"a".repeat(2000)] {
            assert!(!pasted_ok(bad), "{bad:?}");
        }
    }

    fn fake(dir: &std::path::Path, name: &str, body: &str) -> String {
        let path = dir.join(name);
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        path.display().to_string()
    }

    fn set_command(h: &mut Harness, preset: &str, bin: String) {
        let found = h.server.cfg.presets.iter_mut().find(|p| p.name == preset);
        found.unwrap().command = vec![bin];
    }

    fn poll_until(h: &mut Harness, preset: &str, state: &str) -> Value {
        for _ in 0..100 {
            let v = h.server.provider_login(preset, "poll", None);
            if v["state"] == state {
                return v;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        panic!(
            "never reached {state}: {}",
            h.server.provider_login(preset, "poll", None)
        );
    }

    #[test]
    fn a_codex_sign_in_shows_its_code_and_ends_signed_in() {
        let mut h = Harness::new("login-codex");
        let bin = fake(
            &h.dir,
            "codex",
            "case \"$1\" in --version) echo 1.0;; login) echo 'https://auth.example.com/device'; echo 'WXYZ-1234'; sleep 1;; esac",
        );
        set_command(&mut h, "fake-codex", bin);
        let started = h.server.provider_login("fake-codex", "start", None);
        assert_eq!(started["ok"], true, "{started}");
        let waiting = poll_until(&mut h, "fake-codex", "waiting");
        assert_eq!(waiting["url"], "https://auth.example.com/device");
        assert_eq!(waiting["code"], "WXYZ-1234");
        assert_eq!(waiting["paste"], false);
        let done = poll_until(&mut h, "fake-codex", "done");
        assert_eq!(done["ok"], true);
    }

    #[test]
    fn a_claude_sign_in_takes_the_pasted_code_and_a_cancel_stops_it() {
        let mut h = Harness::new("login-claude");
        let bin = fake(
            &h.dir,
            "claude",
            "case \"$1\" in auth) echo 'visit https://claude.ai/oauth/authorize?x=1'; read code; [ \"$code\" = good ] && exit 0; exit 1;; esac",
        );
        set_command(&mut h, "fake-agent", bin);
        h.server.provider_login("fake-agent", "start", None);
        let waiting = poll_until(&mut h, "fake-agent", "waiting");
        assert_eq!(waiting["paste"], true);
        let bad = h.server.provider_login("fake-agent", "input", Some("a b"));
        assert_eq!(bad["ok"], false);
        h.server.provider_login("fake-agent", "input", Some("good"));
        poll_until(&mut h, "fake-agent", "done");
        // A second one, cancelled while it waits.
        h.server.provider_login("fake-agent", "start", None);
        poll_until(&mut h, "fake-agent", "waiting");
        let gone = h.server.provider_login("fake-agent", "cancel", None);
        assert_eq!(gone["state"], "none");
        assert_eq!(
            h.server.provider_login("fake-agent", "poll", None)["state"],
            "none"
        );
    }

    #[test]
    fn a_failed_sign_in_says_so_without_the_cli_output() {
        let mut h = Harness::new("login-fail");
        let bin = fake(&h.dir, "claude", "echo 'secret detail'; exit 1");
        set_command(&mut h, "fake-agent", bin);
        h.server.provider_login("fake-agent", "start", None);
        let failed = poll_until(&mut h, "fake-agent", "failed");
        assert!(!failed.to_string().contains("secret"));
        let unknown = h.server.provider_login("nobody", "start", None);
        assert_eq!(unknown["ok"], false);
    }
}
