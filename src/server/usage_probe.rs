//! Reading an account's plan usage without an agent pane (#135).
//!
//! A short-lived provider process, started like the title call
//! (`titles.rs`): the preset's own program and environment, no tools, no
//! settings, hooks or MCP servers, no saved session, an empty folder of its own
//! that only perch can open, its own process group and a hard timeout. It is asked for usage over the same
//! control channel an agent pane uses and killed once it answers. No prompt is
//! ever sent, so a read costs no usage; a provider that can't answer without
//! one has no numbers to show.
//!
//! The same lockdown asks which sign-in an account is (`identity`), so the
//! app can show one login once across environments: Claude Code's
//! `auth status` (organisation id and email), Codex's `account/read` (ChatGPT
//! user id and workspace id). Only a hash of them leaves this module; the
//! values themselves are never kept, logged or sent, and no credential file is
//! read. No answer, an API key or an older CLI is no identity.

use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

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
type Answer<T> = fn(&str) -> Option<Result<T, String>>;
/// The id of Codex's `account/read`.
const CODEX_ACCOUNT_ID: u64 = 3;
/// Ids and emails longer than this are not taken for one.
const MAX_PART: usize = 320;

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

/// The models Codex offers (`model/list`), read without a thread or a
/// prompt, so the picker can list them before any Codex agent has run (#248).
pub(super) fn codex_models(
    program: &str,
    env: &[(String, String)],
    timeout: Duration,
) -> Result<Vec<crate::models::ModelInfo>, String> {
    run(
        program,
        &["app-server"],
        env,
        &codex_models_requests(),
        codex_models_answer,
        timeout,
    )
}

/// The id of Codex's `model/list`.
const CODEX_MODELS_ID: u64 = 4;

fn codex_models_requests() -> String {
    [
        json!({"id": 1, "method": "initialize", "params": {
            "clientInfo": {"name": "perch", "title": "perch", "version": env!("CARGO_PKG_VERSION")},
            "capabilities": {"experimentalApi": false, "requestAttestation": false},
        }}),
        json!({"method": "initialized"}),
        json!({"id": CODEX_MODELS_ID, "method": "model/list", "params": {}}),
    ]
    .iter()
    .map(|line| format!("{line}\n"))
    .collect()
}

/// The answer to `model/list`, from one line of its output.
fn codex_models_answer(line: &str) -> Option<Result<Vec<crate::models::ModelInfo>, String>> {
    let message: Value = serde_json::from_str(line).ok()?;
    if message["id"] != CODEX_MODELS_ID {
        return None;
    }
    Some(match message.get("result") {
        Some(result) => crate::models::from_codex(result, super::agent::CODEX_EFFORTS)
            .filter(|models| !models.is_empty())
            .ok_or_else(|| "it listed no models".into()),
        None => Err("this Codex version doesn't list models".into()),
    })
}

/// A hash naming the sign-in `program` uses under `env`, or None when it has
/// none perch can tell apart: signed out, an API key, a CLI without the
/// fields. The hash covers the provider, the organisation or workspace and
/// the user, so one person in two organisations is two accounts.
pub(super) fn identity(
    provider: &str,
    program: &str,
    env: &[(String, String)],
    timeout: Duration,
) -> Result<Option<String>, String> {
    match provider {
        "claude" => {
            output(program, &["auth", "status"], env, timeout).map(|out| claude_identity(&out))
        }
        "codex" => run(
            program,
            &["app-server"],
            env,
            &codex_account_requests(),
            codex_identity,
            timeout,
        ),
        other => Err(format!("{other} has no sign-in to read")),
    }
}

/// One id or email as given: trimmed, and only when it plausibly is one.
fn part(value: &Value) -> Option<&str> {
    let text = value.as_str()?.trim();
    (!text.is_empty() && text.len() <= MAX_PART && !text.chars().any(char::is_control))
        .then_some(text)
}

fn digest(parts: &[&str]) -> String {
    let mut hash = Sha256::new();
    hash.update(b"perch-account-1");
    for part in parts {
        hash.update([0]);
        hash.update(part.as_bytes());
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// `claude auth status` prints JSON with `loggedIn`, `orgId` and `email`.
fn claude_identity(out: &str) -> Option<String> {
    let status: Value = serde_json::from_str(out.trim()).ok()?;
    if status["loggedIn"] != true {
        return None;
    }
    let org = part(&status["orgId"])?;
    let email = part(&status["email"])?.to_lowercase();
    Some(digest(&["claude", org, &email]))
}

/// The handshake and `account/read`, with the experimental API off and no
/// thread opened. Codex 0.174 puts the workspace id in `workspaceRouting`.
fn codex_account_requests() -> String {
    [
        json!({"id": 1, "method": "initialize", "params": {
            "clientInfo": {"name": "perch", "title": "perch", "version": env!("CARGO_PKG_VERSION")},
            "capabilities": {"experimentalApi": false, "requestAttestation": false},
        }}),
        json!({"method": "initialized"}),
        json!({"id": CODEX_ACCOUNT_ID, "method": "account/read", "params": {}}),
    ]
    .iter()
    .map(|line| format!("{line}\n"))
    .collect()
}

/// The answer to `account/read`: a ChatGPT sign-in with its user and
/// workspace ids, from one line of its output.
fn codex_identity(line: &str) -> Option<Result<Option<String>, String>> {
    let message: Value = serde_json::from_str(line).ok()?;
    if message["id"] != CODEX_ACCOUNT_ID {
        return None;
    }
    let Some(result) = message.get("result") else {
        return Some(Err("this Codex version doesn't say who is signed in".into()));
    };
    if result["account"]["type"] != "chatgpt" {
        return Some(Ok(None));
    }
    let named = part(&result["userId"])
        .zip(part(&result["workspaceRouting"]["chatgptAccountId"]))
        .map(|(user, workspace)| digest(&["codex", workspace, user]));
    Some(Ok(named))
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
fn run<T: Send + 'static>(
    program: &str,
    args: &[&str],
    env: &[(String, String)],
    input: &str,
    answer: Answer<T>,
    timeout: Duration,
) -> Result<T, String> {
    let (mut child, _folder) = command(program, args, env, Stdio::piped())?;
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

/// Where the probes' folders go: perch's private state folder (0700). Not the
/// shared temp folder: a CLI reads project settings from its working folder,
/// and anyone can put a `.claude` folder there.
fn probe_root() -> Result<std::path::PathBuf, String> {
    #[cfg(not(test))]
    let root = crate::ipc::state_dir().map(|dir| dir.join("probes"));
    // Tests keep away from the real state folder.
    #[cfg(test)]
    let root: anyhow::Result<_> = Ok(std::env::temp_dir().join(format!(
        "perch-probe-tests-{}",
        // SAFETY: getuid has no preconditions.
        unsafe { libc::getuid() }
    )));
    let root = root.map_err(|_| "no folder to run it in".to_string())?;
    crate::ipc::ensure_private_dir(&root).map_err(|_| "no folder to run it in".to_string())?;
    Ok(root)
}

/// A new empty folder for one process, removed when dropped.
fn private_folder() -> Result<tempfile::TempDir, String> {
    use std::os::unix::fs::PermissionsExt;
    tempfile::Builder::new()
        .prefix("probe-")
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in(probe_root()?)
        .map_err(|e| format!("no folder to run it in ({})", e.kind()))
}

/// Start `program` locked down: an empty private folder, its own process
/// group, no perch variables, the preset's environment. The folder goes when
/// the returned `TempDir` is dropped, after the process.
fn command(
    program: &str,
    args: &[&str],
    env: &[(String, String)],
    stdin: Stdio,
) -> Result<(std::process::Child, tempfile::TempDir), String> {
    #[cfg(test)]
    if !program.starts_with('/') {
        return Err("tests only run a fake by full path".into());
    }
    let folder = private_folder()?;
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(folder.path())
        .stdin(stdin)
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
    let child = command
        .spawn()
        // No program path: the note goes to every client, panes included.
        .map_err(|e| format!("the program didn't start ({})", e.kind()))?;
    Ok((child, folder))
}

/// Run `program` with nothing on its input and take what it printed, at most
/// `MAX_OUTPUT`, within `timeout`; killed with its group however this ends.
fn output(
    program: &str,
    args: &[&str],
    env: &[(String, String)],
    timeout: Duration,
) -> Result<String, String> {
    let (mut child, _folder) = command(program, args, env, Stdio::null())?;
    let stdout = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let read = stdout.take(MAX_OUTPUT).read_to_string(&mut text);
        let _ = tx.send(read.map(|_| text));
    });
    let result = match rx.recv_timeout(timeout) {
        Ok(Ok(text)) => Ok(text),
        Ok(Err(_)) => Err("its answer was not text".into()),
        Err(mpsc::RecvTimeoutError::Timeout) => Err("it timed out".into()),
        Err(mpsc::RecvTimeoutError::Disconnected) => Err("it exited without an answer".into()),
    };
    // SAFETY: as in `run`.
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
    fn the_codex_model_read_opens_no_thread_and_matches_its_id() {
        let methods: Vec<String> = codex_models_requests()
            .lines()
            .map(|l| {
                let l: Value = serde_json::from_str(l).unwrap();
                l["method"].as_str().unwrap().to_owned()
            })
            .collect();
        assert_eq!(methods, ["initialize", "initialized", "model/list"]);
        let list = json!({"id": CODEX_MODELS_ID, "result": {"data": [
            {"model": "gpt-x", "displayName": "GPT X", "isDefault": true,
             "supportedReasoningEfforts": [{"reasoningEffort": "low"}, {"reasoningEffort": "high"}]},
            {"model": "hidden-one", "hidden": true}]}});
        assert!(codex_models_answer(r#"{"id":1,"result":{}}"#).is_none());
        let models = codex_models_answer(&list.to_string()).unwrap().unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].efforts, ["low", "high"]);
        let empty = json!({"id": CODEX_MODELS_ID, "result": {"data": []}});
        assert!(codex_models_answer(&empty.to_string()).unwrap().is_err());
        let error = codex_models_answer(r#"{"id":4,"error":{"message":"secret"}}"#)
            .unwrap()
            .unwrap_err();
        assert!(!error.contains("secret"));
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

    fn env(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn is_hash(text: &str) -> bool {
        text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit())
    }

    #[test]
    fn a_claude_sign_in_is_its_organisation_and_email_hashed() {
        let status = |org: &str, email: &str| {
            json!({"loggedIn": true, "email": email, "orgId": org, "subscriptionType": "max"})
                .to_string()
        };
        let one = claude_identity(&status("org-1", "Someone@Example.com")).unwrap();
        assert!(is_hash(&one), "{one}");
        assert!(!one.contains("someone") && !one.contains("org-1"));
        // Pretty-printed or not, any case of the email: the same sign-in.
        let pretty = serde_json::to_string_pretty(&json!({"loggedIn": true,
            "email": "someone@example.com", "orgId": "org-1"}))
        .unwrap();
        assert_eq!(claude_identity(&pretty).as_deref(), Some(one.as_str()));
        // The same person in another organisation is another account.
        assert_ne!(
            claude_identity(&status("org-2", "someone@example.com")).unwrap(),
            one
        );
        assert_ne!(
            claude_identity(&status("org-1", "other@example.com")).unwrap(),
            one
        );
        for none in [
            json!({"loggedIn": false, "email": "someone@example.com", "orgId": "org-1"})
                .to_string(),
            json!({"loggedIn": true, "authMethod": "api_key"}).to_string(),
            json!({"loggedIn": true, "email": "someone@example.com"}).to_string(),
            json!({"loggedIn": true, "email": "", "orgId": "org-1"}).to_string(),
            "Not logged in".to_string(),
        ] {
            assert_eq!(claude_identity(&none), None, "{none}");
        }
    }

    #[test]
    fn a_codex_sign_in_is_its_workspace_and_user_hashed() {
        let line = |result: Value| json!({"id": CODEX_ACCOUNT_ID, "result": result}).to_string();
        let chatgpt = |user: &str, workspace: Option<&str>| {
            let mut result = json!({"account": {"type": "chatgpt", "email": "someone@example.com",
                "planType": "team"}, "userId": user, "requiresOpenaiAuth": true});
            if let Some(workspace) = workspace {
                result["workspaceRouting"] = json!({"chatgptAccountId": workspace,
                    "backendOrigin": "https://chatgpt.example", "accountRoutingOverride": "NO_CONSTRAINT"});
            }
            line(result)
        };
        assert!(codex_identity(&json!({"id": 1, "result": {}}).to_string()).is_none());
        let one = codex_identity(&chatgpt("user-1", Some("ws-1")))
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(is_hash(&one));
        assert_ne!(
            codex_identity(&chatgpt("user-1", Some("ws-2")))
                .unwrap()
                .unwrap()
                .unwrap(),
            one
        );
        assert_eq!(
            codex_identity(&chatgpt("user-1", None)).unwrap().unwrap(),
            None
        );
        let key = line(json!({"account": {"type": "apiKey"}, "requiresOpenaiAuth": true}));
        assert_eq!(codex_identity(&key).unwrap().unwrap(), None);
        let out = line(json!({"account": null, "requiresOpenaiAuth": true}));
        assert_eq!(codex_identity(&out).unwrap().unwrap(), None);
        let error = codex_identity(r#"{"id":3,"error":{"message":"secret detail"}}"#)
            .unwrap()
            .unwrap_err();
        assert!(!error.contains("secret"), "{error}");
    }

    #[test]
    fn the_codex_account_read_opens_no_thread() {
        let methods: Vec<String> = codex_account_requests()
            .lines()
            .map(|line| {
                let line: Value = serde_json::from_str(line).unwrap();
                line["method"].as_str().unwrap().to_owned()
            })
            .collect();
        assert_eq!(methods, ["initialize", "initialized", "account/read"]);
        let first: Value =
            serde_json::from_str(codex_account_requests().lines().next().unwrap()).unwrap();
        assert_eq!(first["params"]["capabilities"]["experimentalApi"], false);
    }

    #[test]
    fn a_probe_runs_in_an_empty_folder_only_perch_can_open() {
        let script = "pwd; ls -A | wc -l; stat -c %a .; stat -c %a ..";
        let out = output("/bin/sh", &["-c", script], &[], TIMEOUT).unwrap();
        let lines: Vec<&str> = out.lines().collect();
        let [folder, entries, mode, parent] = lines[..] else {
            panic!("{out}")
        };
        let folder = std::path::Path::new(folder);
        assert_ne!(folder, std::env::temp_dir());
        assert!(folder.starts_with(probe_root().unwrap()), "{out}");
        assert_eq!((entries.trim(), mode, parent), ("0", "700", "700"));
        assert!(!folder.exists(), "the folder goes with the process");
    }

    #[test]
    fn fake_clis_say_who_is_signed_in() {
        let claude = fake("fake-claude.py");
        let one = identity("claude", &claude, &[], TIMEOUT).unwrap().unwrap();
        assert!(is_hash(&one));
        let other_org =
            identity("claude", &claude, &env(&[("FAKE_ORG", "org-2")]), TIMEOUT).unwrap();
        assert_ne!(other_org.as_deref(), Some(one.as_str()));
        let out = env(&[("FAKE_AUTH", r#"{"loggedIn": false}"#)]);
        assert_eq!(identity("claude", &claude, &out, TIMEOUT).unwrap(), None);

        let codex = fake("fake-codex.py");
        let one = identity("codex", &codex, &[], TIMEOUT).unwrap().unwrap();
        assert!(is_hash(&one));
        let other = identity(
            "codex",
            &codex,
            &env(&[("FAKE_CODEX_WORKSPACE", "ws-2")]),
            TIMEOUT,
        )
        .unwrap();
        assert_ne!(other.as_deref(), Some(one.as_str()));
        let key = env(&[("FAKE_CODEX_ACCOUNT", r#"{"type": "apiKey"}"#)]);
        assert_eq!(identity("codex", &codex, &key, TIMEOUT).unwrap(), None);
        assert!(identity("acp", "/bin/true", &[], TIMEOUT).is_err());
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
