//! Text-only model requests. No tools, provider SDK or coding agent process.

use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value, json};

use crate::config::{SmallModelConfig, SmallModelProvider};
use crate::layout::PaneId;
use crate::proto::SmallModelTask;

use super::agent::AgentPane;
use super::{Server, ServerEvent, titles};

const MAX_INPUT: usize = 8192;
const MAX_RESPONSE: u64 = 65_536;
static RUNNING: AtomicUsize = AtomicUsize::new(0);

pub(super) struct Slot;

impl Slot {
    pub(super) fn take() -> Result<Self, String> {
        RUNNING
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
                (n < 2).then_some(n + 1)
            })
            .map(|_| Self)
            .map_err(|_| "the small model is busy, try again shortly".into())
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        RUNNING.fetch_sub(1, Ordering::Relaxed);
    }
}

pub(super) fn compatible_base(base: &str) -> bool {
    if base.len() > 512
        || !base.bytes().all(|b| b.is_ascii_graphic())
        || base.contains(['@', '?', '#', '%', '\\', '{', '}'])
    {
        return false;
    }
    if let Some(rest) = base.strip_prefix("https://") {
        return !rest.split('/').next().unwrap_or("").is_empty();
    }
    let Some(rest) = base.strip_prefix("http://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or("");
    ["127.0.0.1", "[::1]"].iter().any(|host| {
        authority.strip_prefix(host).is_some_and(|suffix| {
            suffix.is_empty()
                || suffix
                    .strip_prefix(':')
                    .is_some_and(|port| port.parse::<u16>().is_ok_and(|port| port > 0))
        })
    })
}

fn endpoint(cfg: &SmallModelConfig) -> Result<String, String> {
    use SmallModelProvider::*;
    if cfg.model.is_empty() || cfg.model.len() > 256 || cfg.model.chars().any(char::is_control) {
        return Err("the small model has no model set".into());
    }
    let (base, route) = match cfg.provider {
        Anthropic => ("https://api.anthropic.com/v1", "messages"),
        OpenAi => ("https://api.openai.com/v1", "chat/completions"),
        OpenRouter => ("https://openrouter.ai/api/v1", "chat/completions"),
        Compatible => (
            cfg.base_url
                .as_deref()
                .filter(|url| compatible_base(url))
                .ok_or_else(|| {
                    "the small model needs a base URL: HTTPS, or plain HTTP to 127.0.0.1 or [::1]"
                        .to_string()
                })?,
            "chat/completions",
        ),
    };
    if cfg.provider != Compatible {
        if cfg.base_url.is_some() {
            return Err("a custom base URL needs the OpenAI-compatible provider".into());
        }
        if cfg.api_key_file.is_none() {
            return Err("the small model needs an API key".into());
        }
    }
    if base.starts_with("http://") && (!cfg.allow_loopback_http || cfg.api_key_file.is_some()) {
        return Err("plain HTTP needs \"Plain HTTP to this machine\" on and no API key".into());
    }
    if cfg
        .api_key_file
        .as_ref()
        .is_some_and(|path| !path.is_absolute())
    {
        return Err("set an absolute [small_model] api_key_file path".into());
    }
    Ok(format!("{}/{route}", base.trim_end_matches('/')))
}

/// What keeps the small model from working, for Settings (#173): the
/// endpoint, or a key file that can't be read. Never the key itself.
pub(super) fn problem(cfg: &SmallModelConfig) -> Option<String> {
    if let Err(error) = endpoint(cfg) {
        return Some(error);
    }
    cfg.api_key_file
        .as_deref()
        .and_then(|path| read_key(path).err())
}

fn read_key(path: &Path) -> Result<String, String> {
    let bad_file =
        "the small model API key file must be a private regular file owned by the daemon user";
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| bad_file)?;
    let meta = file.metadata().map_err(|_| bad_file)?;
    if !meta.is_file() || meta.uid() != crate::ipc::uid() || meta.mode() & 0o077 != 0 {
        return Err(bad_file.into());
    }
    let mut key = String::new();
    file.take(4099)
        .read_to_string(&mut key)
        .map_err(|_| "could not read the small model API key")?;
    let key = key.trim_end_matches(['\r', '\n']);
    if key.is_empty() || key.len() > 4096 || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("invalid small model API key".into());
    }
    Ok(key.to_owned())
}

fn instruction(task: SmallModelTask) -> &'static str {
    match task {
        SmallModelTask::Test => "Reply with the single word OK.",
        SmallModelTask::Title => "Name this thread in 3 to 7 words. Return only the title.",
        SmallModelTask::Branch => {
            "Suggest a short lowercase git branch name. Use only letters, numbers and hyphens. Return only the name."
        }
        SmallModelTask::Commit => {
            "Write one imperative git commit subject under 72 characters. Return only the subject."
        }
        SmallModelTask::PullRequest => {
            "Draft a pull request from this summary. Return a short title on the first line and a concise description after it. Don't claim tests were run."
        }
    }
}

fn clean(task: SmallModelTask, raw: &str) -> Result<String, String> {
    use SmallModelTask::*;
    let text: String = raw
        .chars()
        .filter(|&c| {
            c == '\n' || (!c.is_control() && !matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        })
        .collect();
    let mut lines = text
        .trim()
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty());
    let first = lines
        .next()
        .unwrap_or_default()
        .trim_matches(['`', '"', '\''])
        .trim();
    let output: String = match task {
        Branch => {
            let name: String = first
                .chars()
                .flat_map(char::to_lowercase)
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                .take(64)
                .collect();
            name.split('-')
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join("-")
        }
        PullRequest => {
            let title: String = first.chars().take(100).collect();
            let body: String = lines
                .collect::<Vec<_>>()
                .join("\n")
                .chars()
                .take(4000)
                .collect();
            format!("{title}\n{body}").trim().to_owned()
        }
        Test | Title | Commit => first.chars().take(72).collect(),
    };
    if output.is_empty() {
        return Err("the small model returned no usable text".into());
    }
    if task == Test && !output.eq_ignore_ascii_case("ok") {
        return Err("the small model did not return OK".into());
    }
    Ok(output)
}

pub(super) fn generate(
    cfg: &SmallModelConfig,
    task: SmallModelTask,
    text: &str,
) -> Result<String, String> {
    if task != SmallModelTask::Test && text.trim().is_empty() {
        return Err("enter a description for the small model".into());
    }
    let url = endpoint(cfg)?;
    let text = if task == SmallModelTask::Test {
        "Connection test"
    } else {
        text
    };
    let mut limit = text.len().min(MAX_INPUT);
    while !text.is_char_boundary(limit) {
        limit -= 1;
    }
    let text = &text[..limit];
    let system = instruction(task);
    let anthropic = cfg.provider == SmallModelProvider::Anthropic;
    let key = cfg.api_key_file.as_deref().map(read_key).transpose()?;
    let mut headers = String::from("Content-Type: application/json\n");
    if let Some(key) = key {
        if anthropic {
            headers.push_str(&format!(
                "x-api-key: {key}\nanthropic-version: 2023-06-01\n"
            ));
        } else {
            headers.push_str(&format!("Authorization: Bearer {key}\n"));
        }
    }

    let body = if anthropic {
        json!({
            "model": cfg.model, "system": system, "max_tokens": 512,
            "messages": [{"role": "user", "content": text}],
        })
    } else {
        let mut body = json!({
            "model": cfg.model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": text},
            ],
        });
        let cap = if cfg.provider == SmallModelProvider::OpenAi {
            "max_completion_tokens"
        } else {
            "max_tokens"
        };
        body[cap] = 512.into();
        body
    };

    let response = post(&url, &headers, &body)?;
    let raw = if anthropic {
        response["content"].as_array().and_then(|blocks| {
            blocks.iter().find(|block| block["type"] == "text")?["text"].as_str()
        })
    } else {
        response["choices"][0]["message"]["content"].as_str()
    };
    clean(task, raw.unwrap_or_default())
}

fn post(url: &str, headers: &str, body: &Value) -> Result<Value, String> {
    // The request is private, and headers (including the API key) go over
    // stdin instead of appearing in argv. No user curl config or redirects.
    let mut data =
        tempfile::NamedTempFile::new().map_err(|_| "could not prepare the small model request")?;
    serde_json::to_writer(data.as_file_mut(), body)
        .map_err(|_| "could not write the small model request")?;
    let protocol = if url.starts_with("https://") {
        "=https"
    } else {
        "=http"
    };
    let mut child = Command::new("curl")
        .env_clear()
        .args([
            "-q",
            "--silent",
            "--globoff",
            "--noproxy",
            "*",
            "--proto",
            protocol,
            "--connect-timeout",
            "3",
            "--max-time",
            "12",
            "--max-filesize",
            "65536",
            "--write-out",
            "\n%{http_code}",
            "--header",
            "@-",
        ])
        .arg("--data-binary")
        .arg(format!("@{}", data.path().display()))
        .args(["--", url])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "could not run curl for the small model")?;
    let written = child.stdin.take().unwrap().write_all(headers.as_bytes());
    let mut output = Vec::new();
    let read = child
        .stdout
        .take()
        .unwrap()
        .take(MAX_RESPONSE + 5)
        .read_to_end(&mut output);
    if output.len() as u64 > MAX_RESPONSE + 4 || read.is_err() || written.is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("could not read a bounded small model response".into());
    }
    let status = child.wait().map_err(|_| "could not wait for curl")?;
    if !status.success() {
        return Err("could not reach the small model or read its response".into());
    }
    let split = output
        .iter()
        .rposition(|&b| b == b'\n')
        .ok_or("missing small model response")?;
    let code = std::str::from_utf8(&output[split + 1..])
        .ok()
        .and_then(|code| code.parse::<u16>().ok())
        .filter(|code| (100..600).contains(code))
        .ok_or("invalid small model HTTP status")?;
    if !(200..300).contains(&code) {
        return Err(format!("the small model returned HTTP {code}"));
    }
    serde_json::from_slice(&output[..split]).map_err(|_| "invalid small model response".into())
}

/// Whether the next message is a new thread's first and may name it.
fn awaits_title(agent: &AgentPane) -> bool {
    agent.profile.is_none()
        && !agent.pending_title
        && agent.links.title.is_none()
        && agent.links.custom_title.is_none()
        && agent.in_memory(0, usize::MAX).is_some_and(|events| {
            !events.iter().any(|(_, event)| {
                serde_json::from_str::<Value>(event).is_ok_and(|event| event["kind"] == "user")
            })
        })
}

impl Server {
    pub(super) fn small_model_status(&self) -> Value {
        let cfg = &self.cfg.small_model;
        json!({"ok": true, "enabled": endpoint(cfg).is_ok(), "provider": cfg.provider,
            "model": cfg.model, "thread_titles": cfg.thread_titles})
    }

    /// Name a new thread from its first message (#150): with the
    /// `[small_model]` endpoint when thread titles are on there, else with
    /// the Claude CLI (`[agents] auto_title`); the first words of the message
    /// when neither answers. Never for a renamed, delegated or profile thread.
    pub(super) fn start_thread_title(&mut self, pane: PaneId, text: &str) {
        let http = {
            let cfg = &self.cfg.small_model;
            cfg.thread_titles && endpoint(cfg).is_ok()
        };
        let auto = self.cfg.agents.auto_title;
        if !http && !auto {
            return;
        }
        let cli = if http { None } else { self.title_program(pane) };
        let Some(agent) = self
            .panes
            .get_mut(&pane)
            .and_then(|p| p.agent.as_deref_mut())
        else {
            return;
        };
        if agent.links.delegation.is_some() || !awaits_title(agent) {
            return;
        }
        let text: String = text.chars().take(MAX_INPUT).collect();
        let fallback = if auto { titles::fallback(&text) } else { None };
        agent.pending_title = true;
        let agent = agent.id.clone();
        // At most a few at once; a busy daemon names the thread right away.
        let slot: Option<Box<dyn Send>> = match http {
            true => Slot::take().ok().map(|s| Box::new(s) as Box<dyn Send>),
            false => titles::Slot::take().map(|s| Box::new(s) as Box<dyn Send>),
        };
        let Some(slot) = slot else {
            self.thread_title_done(pane, &agent, fallback);
            return;
        };
        let cfg = self.cfg.small_model.clone();
        let events = self.events.clone();
        std::thread::spawn(move || {
            let title = if http {
                generate(&cfg, SmallModelTask::Title, &text)
                    .ok()
                    .and_then(|title| titles::tidy(&title))
            } else {
                cli.and_then(|(program, env)| {
                    titles::from_cli(&program, &env, &text, titles::TIMEOUT).ok()
                })
            };
            drop(slot);
            let _ = events.send(ServerEvent::ThreadTitle(pane, agent, title.or(fallback)));
        });
    }

    /// Name a thread no model is asked about (`perch spawn`, `perch send`,
    /// a brief) by its first message's first words, so it is not listed by
    /// its provider's name until someone loads the conversation.
    pub(super) fn first_words_title(&mut self, pane: PaneId, text: &str) {
        let waiting = self
            .panes
            .get(&pane)
            .and_then(|p| p.agent.as_deref())
            .is_some_and(awaits_title);
        if self.cfg.agents.auto_title
            && waiting
            && let Some(title) = titles::fallback(text)
        {
            self.set_thread_title(pane, title);
        }
    }

    /// Title a thread after what started it: an automation's name, or the
    /// thread it continues. A rename still wins.
    pub(super) fn set_thread_title(&mut self, pane: PaneId, title: String) {
        if let Ok(agent) = self.agent_mut(pane) {
            agent.links.title = Some(title);
            self.save_links(pane);
        }
    }

    /// The `claude` to ask for a title, with its preset's environment: the
    /// pane's own for a Claude thread, else the first Claude preset's.
    fn title_program(&self, pane: PaneId) -> Option<(String, Vec<(String, String)>)> {
        let spec = &self.panes.get(&pane)?.agent.as_deref()?.spec;
        if spec.provider == "claude" {
            return Some((spec.program.first()?.clone(), spec.env.clone()));
        }
        self.claude_cli(None)
    }

    /// The `claude` of Claude preset `preset` with its environment, else
    /// of the first Claude preset; `None` when there is none.
    pub(super) fn claude_cli(
        &self,
        preset: Option<&str>,
    ) -> Option<(String, Vec<(String, String)>)> {
        let claude =
            |p: &&crate::config::Preset| !p.disabled && p.agent.as_deref() == Some("claude");
        let preset = match preset {
            Some(name) => self
                .cfg
                .presets
                .iter()
                .filter(claude)
                .find(|p| p.name == name),
            None => self.cfg.presets.iter().find(claude),
        }?;
        let program = preset.command.first().map_or("claude", String::as_str);
        Some((program.to_owned(), preset.env.clone().into_iter().collect()))
    }

    pub(super) fn thread_title_done(&mut self, pane: PaneId, id: &str, title: Option<String>) {
        let Some(agent) = self
            .panes
            .get_mut(&pane)
            .and_then(|p| p.agent.as_deref_mut())
        else {
            return;
        };
        // A rename while the title was on its way wins.
        if agent.id == id
            && std::mem::take(&mut agent.pending_title)
            && title.is_some()
            && agent.links.custom_title.is_none()
        {
            agent.links.title = title;
            self.save_links(pane);
            self.publish_state();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;
    use std::time::Duration;

    use super::*;
    use crate::proto::Request;

    #[test]
    fn plain_http_only_uses_literal_loopback_and_urls_cannot_hide_credentials() {
        for url in [
            "http://127.0.0.1:11434/v1",
            "http://[::1]:11434/v1",
            "https://example.invalid/v1",
        ] {
            assert!(compatible_base(url), "{url}");
        }
        for url in [
            "file:///etc/hosts",
            "http://127.0.0.1.example.invalid/v1",
            "http://127.0.0.1:0/v1",
            "http://192.0.2.1/v1",
            "https://u:p@example.invalid/v1",
            "https://example.invalid/v1?key=secret",
            "https://example.invalid\\@another.invalid/v1",
        ] {
            assert!(!compatible_base(url), "{url}");
        }
        let external = SmallModelConfig {
            provider: SmallModelProvider::OpenAi,
            model: "example".into(),
            base_url: Some("https://example.invalid/v1".into()),
            ..Default::default()
        };
        assert!(endpoint(&external).is_err());
    }

    #[test]
    fn loopback_requires_opt_in_and_refuses_credentials() {
        let mut cfg = SmallModelConfig {
            model: "tiny".into(),
            base_url: Some("http://127.0.0.1:11434/v1".into()),
            ..Default::default()
        };
        assert!(endpoint(&cfg).is_err());
        cfg.allow_loopback_http = true;
        assert!(endpoint(&cfg).is_ok());
        cfg.api_key_file = Some("/run/credentials/perch/tiny".into());
        assert!(endpoint(&cfg).is_err());
    }

    #[test]
    fn credentials_must_come_from_a_private_regular_file() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("key");
        std::fs::write(&file, "fixture-key\n").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(read_key(&file).is_err());
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(read_key(&file).unwrap(), "fixture-key");
        let alias = dir.path().join("alias");
        symlink(&file, &alias).unwrap();
        assert!(read_key(&alias).is_err());
        std::fs::write(&file, "fixture-key\r\nExtra: header").unwrap();
        assert!(read_key(&file).is_err());
    }

    #[test]
    fn generated_title_names_the_thread_and_cannot_reappear_after_purge() {
        use super::super::agent_panes::tests::Harness;

        let mut h = Harness::with_store("small-model-purge");
        let pane = h.new_agent();
        let wi = h.server.ws_of(pane).unwrap();
        let workspace = h.server.ws_name(wi);
        let id = h.server.panes[&pane].agent.as_ref().unwrap().id.clone();
        h.server.agent_mut(pane).unwrap().pending_title = true;
        h.server
            .thread_title_done(pane, &id, Some("A private title".into()));
        assert_eq!(h.server.panes[&pane].meta().title, "A private title");
        assert_eq!(h.server.ws_name(wi), workspace);
        assert_eq!(h.server.panes[&pane].title(), "A private title");
        h.server.agent_mut(pane).unwrap().pending_title = true;
        h.server.agents_purge(Some(pane)).unwrap();
        h.server
            .thread_title_done(pane, &id, Some("A delayed private title".into()));
        assert!(h.server.agent_mut(pane).unwrap().links.title.is_none());
    }

    #[test]
    fn drafts_are_bounded_and_branch_text_is_a_safe_ref_component() {
        assert_eq!(
            clean(SmallModelTask::Branch, " `Fix / Login` ").unwrap(),
            "fix-login"
        );
        assert_eq!(
            clean(SmallModelTask::Title, "Review \u{202e}login\x1b\nMore").unwrap(),
            "Review login"
        );
        assert_eq!(
            clean(SmallModelTask::PullRequest, "Fix login\n\n- Handle errors").unwrap(),
            "Fix login\n- Handle errors"
        );
        assert!(clean(SmallModelTask::Branch, "⚠").is_err());
        assert!(clean(SmallModelTask::Test, "No").is_err());
    }

    #[test]
    fn title_generation_uses_the_local_completion_api_without_an_agent() {
        check_endpoint(
            "200 OK",
            SmallModelTask::Title,
            "Draft a login fix",
            "Fix login validation",
        );
    }

    #[test]
    fn connectivity_test_uses_a_fixed_message_and_redirects_are_refused() {
        check_endpoint(
            "307 Temporary Redirect",
            SmallModelTask::Test,
            "do not send",
            "Connection test",
        );
    }

    fn check_endpoint(
        status: &'static str,
        task: SmallModelTask,
        input: &'static str,
        expected: &str,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let client = std::thread::spawn(move || {
            generate(
                &SmallModelConfig {
                    model: "tiny".into(),
                    base_url: Some(base),
                    allow_loopback_http: true,
                    ..Default::default()
                },
                task,
                input,
            )
        });
        let user = if task == SmallModelTask::Test {
            expected
        } else {
            input
        };
        reply_to_completion(&listener, status, user, expected);
        if task == SmallModelTask::Test {
            assert_eq!(
                client.join().unwrap().unwrap_err(),
                "the small model returned HTTP 307"
            );
            assert!(listener.accept().is_err());
        } else {
            assert_eq!(client.join().unwrap().unwrap(), expected);
        }
    }

    fn reply_to_completion(listener: &TcpListener, status: &str, user: &str, response: &str) {
        let start = std::time::Instant::now();
        let mut stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(err)
                    if err.kind() == std::io::ErrorKind::WouldBlock
                        && start.elapsed() < Duration::from_secs(5) =>
                {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(err) => panic!("missing local completion request: {err}"),
            }
        };
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(&mut stream);
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        assert_eq!(line.trim(), "POST /v1/chat/completions HTTP/1.1");
        let mut size = 0;
        loop {
            line.clear();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            let line = line.trim().to_ascii_lowercase();
            if line.is_empty() {
                break;
            }
            assert!(!line.starts_with("authorization:"));
            if let Some(value) = line.strip_prefix("content-length: ") {
                size = value.parse().unwrap();
            }
        }
        let mut body = vec![0; size];
        reader.read_exact(&mut body).unwrap();
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["model"], "tiny");
        assert_eq!(body["messages"][1]["content"], user);
        assert!(body.get("tools").is_none());
        let reply = json!({"choices":[{"message":{"content": response}}]}).to_string();
        write!(stream, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nLocation: /must-not-follow\r\nConnection: close\r\n\r\n{reply}", reply.len()).unwrap();
        drop(stream);
    }

    #[test]
    fn diff_comment_title_only_sends_the_authors_words() {
        use super::super::agent_panes::tests::Harness;

        let mut h = Harness::new("small-model-comment");
        let pane = h.new_agent();
        let ws = h.server.workspaces[h.server.ws_of(pane).unwrap()].id;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        h.server.cfg.small_model = SmallModelConfig {
            model: "tiny".into(),
            base_url: Some(format!("http://{}/v1", listener.local_addr().unwrap())),
            allow_loopback_http: true,
            thread_titles: true,
            ..Default::default()
        };
        h.server
            .diff_comment(
                ws,
                "private.rs",
                Some(3),
                "private source",
                "Please remove this",
                Some(pane),
            )
            .unwrap();
        reply_to_completion(&listener, "200 OK", "Please remove this", "Remove old code");
        loop {
            if let ServerEvent::ThreadTitle(_, _, title) =
                h.rx.recv_timeout(Duration::from_secs(5)).unwrap()
            {
                assert_eq!(title.as_deref(), Some("Remove old code"));
                break;
            }
        }
    }

    #[test]
    fn generation_and_status_are_refused_inside_panes() {
        assert!(Request::SmallModelStatus.refused_in_pane());
        assert!(
            Request::SmallModelGenerate {
                task: SmallModelTask::Test,
                text: String::new(),
            }
            .refused_in_pane()
        );
    }
}
