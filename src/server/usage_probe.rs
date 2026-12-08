//! Reading an account's plan usage without an agent pane (#135).
//!
//! A short-lived provider process, started like the title call
//! (`titles.rs`): the preset's own program and environment, no tools, no
//! settings, hooks or MCP servers, no saved session, a neutral folder, its own
//! process group and a hard timeout. It is asked for usage over the same
//! control channel an agent pane uses and killed once it answers. No prompt is
//! ever sent, so a read costs no usage; a provider that can't answer without
//! one has no numbers to show.

use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{Value, json};

use super::agent::usage::{UsageReport, claude_report, codex_report};

/// How long a process may take before the read is given up on.
pub(super) const TIMEOUT: Duration = Duration::from_secs(30);
/// The most of the answer stream that is read.
const MAX_OUTPUT: u64 = 1 << 20;
/// The id of the Claude request, and of Codex's `account/rateLimits/read`.
const CLAUDE_ID: &str = "perch-usage-probe";
const CODEX_ID: u64 = 2;

const CLAUDE_ARGS: &[&str] = &[
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--tools",
    "",
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--disable-slash-commands",
];

/// What one line of a process's output means for the read.
type Answer = fn(&str) -> Option<Result<UsageReport, String>>;

/// The plan usage of the account `program` signs in to under `env`.
pub(super) fn read(
    provider: &str,
    program: &str,
    env: &[(String, String)],
    timeout: Duration,
) -> Result<UsageReport, String> {
    match provider {
        "claude" => run(
            program,
            CLAUDE_ARGS,
            env,
            &format!("{}\n", claude_request()),
            claude_answer,
            timeout,
        ),
        "codex" => run(
            program,
            &["app-server"],
            env,
            &codex_requests(),
            codex_answer,
            timeout,
        ),
        other => Err(format!("{other} doesn't report usage")),
    }
}

fn claude_request() -> Value {
    // `skip_behaviors`: only the plan's windows, no scan of local transcripts.
    json!({
        "type": "control_request",
        "request_id": CLAUDE_ID,
        "request": {"subtype": "get_usage", "skip_behaviors": true},
    })
}

/// The handshake and the one read. It starts no thread, so Codex (0.174, tried
/// with a marker MCP server in the config) starts no MCP server for it: those
/// start with `thread/start`. Keep it that way: a request that opens a thread
/// would run whatever the user's `config.toml` lists.
fn codex_requests() -> String {
    [
        json!({"id": 1, "method": "initialize", "params": {
            "clientInfo": {"name": "perch", "title": "perch", "version": env!("CARGO_PKG_VERSION")},
            "capabilities": {"experimentalApi": false, "requestAttestation": false},
        }}),
        json!({"method": "initialized"}),
        json!({"id": CODEX_ID, "method": "account/rateLimits/read",
            "params": {"excludeResetCreditDetails": true}}),
    ]
    .iter()
    .map(|line| format!("{line}\n"))
    .collect()
}

/// The answer to the Claude request, from one line of its output.
fn claude_answer(line: &str) -> Option<Result<UsageReport, String>> {
    let message: Value = serde_json::from_str(line).ok()?;
    let response = message
        .get("response")
        .filter(|_| message["type"] == "control_response")?;
    if response["request_id"] != CLAUDE_ID {
        return None;
    }
    Some(if response["subtype"] == "success" {
        claude_report(&response["response"]).ok_or_else(|| "it reported no plan windows".into())
    } else {
        Err("this Claude Code version doesn't report usage".into())
    })
}

/// The answer to `account/rateLimits/read`, from one line of its output.
fn codex_answer(line: &str) -> Option<Result<UsageReport, String>> {
    let message: Value = serde_json::from_str(line).ok()?;
    if message["id"] != CODEX_ID {
        return None;
    }
    Some(match message.get("result") {
        Some(result) => codex_report(result).ok_or_else(|| "it reported no plan windows".into()),
        None => Err("this Codex version doesn't report usage".into()),
    })
}

/// Start `program`, send `input` and wait for the line `answer` accepts. The
/// process is killed with its whole group however this ends; what it printed is
/// never part of the error, as it could hold anything.
fn run(
    program: &str,
    args: &[&str],
    env: &[(String, String)],
    input: &str,
    answer: Answer,
    timeout: Duration,
) -> Result<UsageReport, String> {
    #[cfg(test)]
    if !program.starts_with('/') {
        return Err("tests only run a fake by full path".into());
    }
    let mut command = Command::new(program);
    command
        .args(args)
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
        // No program path: the note goes to every client, panes included.
        .map_err(|e| format!("the program didn't start ({})", e.kind()))?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout.take(MAX_OUTPUT)).lines() {
            let Ok(line) = line else { return };
            if let Some(result) = answer(&line) {
                let _ = tx.send(result);
                return;
            }
        }
    });
    // Stdin stays open until the answer is in: a closed one ends the session.
    let result = match stdin
        .write_all(input.as_bytes())
        .and_then(|()| stdin.flush())
    {
        Err(e) if e.kind() != ErrorKind::BrokenPipe => Err(format!("writing the request: {e}")),
        // A broken pipe means the process is already done reading, often
        // because it exited before the write: its output says what happened.
        _ => match rx.recv_timeout(timeout) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => Err("it timed out".into()),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err("it exited without an answer".into()),
        },
    };
    drop(stdin);
    // SAFETY: the group is the child's own (`process_group(0)`), and the pid
    // is still ours until `wait`.
    unsafe { libc::killpg(child.id() as i32, libc::SIGKILL) };
    let _ = child.kill();
    let _ = child.wait();
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    const DATA: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/src/server/testdata");

    fn fake(name: &str) -> String {
        format!("{DATA}/{name}")
    }

    fn used(report: &UsageReport) -> Vec<(String, u8)> {
        report
            .windows
            .iter()
            .map(|w| (w.kind.clone(), w.used))
            .collect()
    }

    #[test]
    fn claude_answers_are_matched_by_request_id() {
        let ok = |id: &str| {
            json!({"type": "control_response", "response": {
                "subtype": "success", "request_id": id, "response": {"rate_limits": {
                    "five_hour": {"utilization": 30, "resets_at": "2026-01-01T16:00:00+00:00"}}}}})
            .to_string()
        };
        assert!(claude_answer(&ok("perch-init")).is_none());
        assert!(claude_answer("not json").is_none());
        assert!(claude_answer(r#"{"type":"system","subtype":"init"}"#).is_none());
        let report = claude_answer(&ok(CLAUDE_ID)).unwrap().unwrap();
        assert_eq!(used(&report), [("five_hour".to_string(), 30)]);
        let refused = json!({"type": "control_response", "response": {
            "subtype": "error", "request_id": CLAUDE_ID, "error": "secret detail"}});
        let error = claude_answer(&refused.to_string()).unwrap().unwrap_err();
        assert!(!error.contains("secret"), "{error}");
        let empty = json!({"type": "control_response", "response": {
            "subtype": "success", "request_id": CLAUDE_ID, "response": {}}});
        assert!(claude_answer(&empty.to_string()).unwrap().is_err());
    }

    #[test]
    fn the_codex_read_opens_no_thread() {
        let methods: Vec<String> = codex_requests()
            .lines()
            .map(|line| {
                let line: Value = serde_json::from_str(line).unwrap();
                line["method"].as_str().unwrap().to_owned()
            })
            .collect();
        assert_eq!(
            methods,
            ["initialize", "initialized", "account/rateLimits/read"]
        );
    }

    #[test]
    fn codex_answers_are_matched_by_id() {
        let line = |id: u64| {
            json!({"id": id, "result": {"rateLimits": {"limitId": "codex",
                "primary": {"usedPercent": 3, "windowDurationMins": 300, "resetsAt": 1767225600}}}})
            .to_string()
        };
        assert!(codex_answer(&line(1)).is_none());
        assert!(codex_answer(r#"{"method":"account/rateLimits/updated"}"#).is_none());
        let report = codex_answer(&line(CODEX_ID)).unwrap().unwrap();
        assert_eq!(used(&report), [("five_hour".to_string(), 3)]);
        let error = codex_answer(r#"{"id":2,"error":{"message":"secret detail"}}"#)
            .unwrap()
            .unwrap_err();
        assert!(!error.contains("secret"), "{error}");
    }

    #[test]
    fn a_fake_claude_is_read_without_a_prompt() {
        let env = vec![(
            "FAKE_USAGE".to_string(),
            r#"{"five_hour":{"utilization":17,
            "resets_at":"2026-01-01T16:00:00+00:00"}}"#
                .to_string(),
        )];
        let report = read("claude", &fake("fake-claude.py"), &env, TIMEOUT).unwrap();
        assert_eq!(used(&report), [("five_hour".to_string(), 17)]);
    }

    #[test]
    fn a_fake_codex_is_read_after_its_handshake() {
        let report = read("codex", &fake("fake-codex.py"), &[], TIMEOUT).unwrap();
        assert_eq!(
            used(&report),
            [("five_hour".to_string(), 3), ("weekly".to_string(), 78)]
        );
    }

    #[test]
    fn a_process_that_never_answers_is_killed_at_the_timeout() {
        let started = std::time::Instant::now();
        // `run`, not `read`: `sleep` would reject the provider's flags and exit.
        let error = run(
            "/bin/sleep",
            &["60"],
            &[],
            "",
            claude_answer,
            Duration::from_millis(300),
        )
        .unwrap_err();
        assert_eq!(error, "it timed out");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_process_that_exits_before_reading_gave_no_answer() {
        // More than a pipe holds, so the write always breaks.
        let input = "\n".repeat(1 << 20);
        let error = run(
            "/bin/sh",
            &["-c", "exit 0"],
            &[],
            &input,
            claude_answer,
            TIMEOUT,
        )
        .unwrap_err();
        assert_eq!(error, "it exited without an answer");
    }

    #[test]
    fn other_providers_and_missing_programs_are_errors() {
        assert!(
            read("acp", "/bin/true", &[], TIMEOUT)
                .unwrap_err()
                .contains("doesn't report")
        );
        let error = read("claude", "/nonexistent/claude", &[], TIMEOUT).unwrap_err();
        assert!(error.starts_with("the program didn't start"), "{error}");
    }
}
