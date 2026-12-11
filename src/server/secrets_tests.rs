//! Tests of secret requests (#184).

use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::super::agent_panes::tests::Harness;
use super::*;
use crate::proto::{ClientMsg, Request, SecretField, SecretValue, ThreadAction};

const T0: u64 = 1_800_000_000_000;
/// A value that must never show up anywhere but in its private file.
const CANARY: &str = "canary-7f3a91-hunter2-do-not-leak";

fn harness(name: &str, store: bool) -> Harness {
    let mut h = if store {
        Harness::with_store(name)
    } else {
        Harness::new(name)
    };
    h.server.clock = Some(T0);
    h
}

fn field(name: &str, label: &str) -> SecretField {
    SecretField {
        name: name.into(),
        label: label.into(),
    }
}

fn ask_with(
    h: &mut Harness,
    pane: PaneId,
    fields: Vec<SecretField>,
    timeout: Option<u64>,
) -> Value {
    let req = Request::SecretAsk {
        from: Some(pane),
        token: Some(h.server.panes[&pane].token.clone()),
        fields,
        reason: "to sign in to the staging API".into(),
        timeout_secs: timeout,
    };
    h.server.request(req)
}

fn ask(h: &mut Harness, pane: PaneId) -> u64 {
    let reply = ask_with(h, pane, vec![field("api_key", "Staging API key")], None);
    assert_eq!(reply["ok"], true, "{reply}");
    reply["id"].as_u64().unwrap()
}

fn status(h: &mut Harness, pane: PaneId, id: u64) -> Value {
    let req = Request::SecretStatus {
        from: Some(pane),
        token: Some(h.server.panes[&pane].token.clone()),
        id,
    };
    h.server.request(req)
}

fn values(pairs: &[(&str, &str)]) -> BTreeMap<String, SecretValue> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), SecretValue::new(v)))
        .collect()
}

fn answer(h: &mut Harness, id: u64, value: &str) -> Value {
    h.server.request(Request::SecretAnswer {
        id,
        values: values(&[("api_key", value)]),
    })
}

fn agent_id(h: &Harness, pane: PaneId) -> String {
    h.server.panes[&pane].agent.as_deref().unwrap().id.clone()
}

fn files_of(reply: &Value) -> BTreeMap<String, PathBuf> {
    assert_eq!(reply["state"], "answered", "{reply}");
    serde_json::from_value(reply["files"].clone()).unwrap()
}

fn mode(path: &Path) -> u32 {
    fs::symlink_metadata(path).unwrap().mode() & 0o777
}

#[test]
fn an_answer_reaches_the_agent_as_private_files_never_as_text() {
    let mut h = harness("secret-answer", false);
    let pane = h.new_agent();
    let id = ask(&mut h, pane);
    assert_eq!(status(&mut h, pane, id)["state"], "waiting");
    assert_eq!(h.server.secret_metas().len(), 1);
    assert_eq!(answer(&mut h, id, "s3cr3t\nline"), json!({"ok": true}));
    assert!(h.server.secret_metas().is_empty(), "the card is gone");
    let reply = status(&mut h, pane, id);
    let files = files_of(&reply);
    assert!(!reply.to_string().contains("s3cr3t"), "{reply}");
    let path = &files["api_key"];
    assert!(path.is_absolute());
    assert_eq!(
        path,
        &h.server.secrets_root.join(id.to_string()).join("api_key")
    );
    assert_eq!(fs::read(path).unwrap(), b"s3cr3t\nline");
    assert_eq!(mode(path), 0o600);
    assert_eq!(mode(path.parent().unwrap()), 0o700);
    assert_eq!(mode(&h.server.secrets_root), 0o700);
    assert_eq!(mode(h.server.secrets_root.parent().unwrap()), 0o700);
    // The outcome is told once.
    assert_eq!(status(&mut h, pane, id)["ok"], false);
    // The thread says so in words, by label.
    let notices: Vec<String> = h
        .events(pane)
        .iter()
        .filter(|e| e["kind"] == "notice")
        .map(|e| e["text"].as_str().unwrap().to_string())
        .collect();
    assert!(
        notices
            .iter()
            .any(|t| t.contains("Asked you for a secret (Staging API key)")),
        "{notices:?}"
    );
    assert!(
        notices
            .iter()
            .any(|t| t.contains("You gave Staging API key in a private file")),
        "{notices:?}"
    );
}

#[test]
fn several_fields_get_one_file_each() {
    let mut h = harness("secret-fields", false);
    let pane = h.new_agent();
    let reply = ask_with(
        &mut h,
        pane,
        vec![
            field("user", "User name"),
            field("password", "Password"),
            field("otp_2", "2FA code"),
        ],
        None,
    );
    let id = reply["id"].as_u64().unwrap();
    let reply = h.server.request(Request::SecretAnswer {
        id,
        values: values(&[("user", "me"), ("password", "pw"), ("otp_2", "123456")]),
    });
    assert_eq!(reply["ok"], true, "{reply}");
    let files = files_of(&status(&mut h, pane, id));
    assert_eq!(files.len(), 3);
    assert_eq!(fs::read_to_string(&files["otp_2"]).unwrap(), "123456");
}

#[test]
fn a_request_needs_the_calling_threads_token_and_an_agent() {
    let mut h = harness("secret-caller", false);
    let (a, b) = (h.new_agent(), h.new_agent());
    let fields = vec![field("api_key", "Key")];
    // Claiming pane b with a's token.
    let req = Request::SecretAsk {
        from: Some(b),
        token: Some(h.server.panes[&a].token.clone()),
        fields: fields.clone(),
        reason: "x".into(),
        timeout_secs: None,
    };
    assert_eq!(h.server.request(req)["ok"], false);
    // A pane without its token.
    let req = Request::SecretAsk {
        from: Some(a),
        token: None,
        fields: fields.clone(),
        reason: "x".into(),
        timeout_secs: None,
    };
    assert_eq!(h.server.request(req)["ok"], false);
    // No pane at all: a person's shell or a web client.
    let req = Request::SecretAsk {
        from: None,
        token: None,
        fields: fields.clone(),
        reason: "x".into(),
        timeout_secs: None,
    };
    assert_eq!(h.server.request(req)["ok"], false);
    // A terminal pane.
    let preset = h
        .server
        .cfg
        .presets
        .iter()
        .find(|p| p.agent.is_none())
        .unwrap()
        .name
        .clone();
    let shell = h
        .server
        .spawn(&preset, Some(h.dir.clone()), 24, 80)
        .unwrap();
    let req = Request::SecretAsk {
        from: Some(shell),
        token: Some(h.server.panes[&shell].token.clone()),
        fields,
        reason: "x".into(),
        timeout_secs: None,
    };
    assert_eq!(h.server.request(req)["ok"], false);
    assert!(h.server.secret_metas().is_empty());

    // Only the asking pane, with its own token, learns the outcome.
    let id = ask(&mut h, a);
    answer(&mut h, id, "v");
    let forged = Request::SecretStatus {
        from: Some(a),
        token: Some(h.server.panes[&b].token.clone()),
        id,
    };
    assert_eq!(h.server.request(forged)["ok"], false);
    let other = status(&mut h, b, id);
    assert_eq!(other["ok"], false, "{other}");
    assert!(!other.to_string().contains("files"));
    let outside = h.server.request(Request::SecretStatus {
        from: None,
        token: None,
        id,
    });
    assert_eq!(outside["ok"], false);
    // Still there for the right one.
    files_of(&status(&mut h, a, id));
}

#[test]
fn another_threads_id_in_the_input_is_ignored() {
    let mut h = harness("secret-other", false);
    let (a, b) = (h.new_agent(), h.new_agent());
    let token = serde_json::to_value(&h.server.panes[&a].token).unwrap();
    let req: Request = serde_json::from_value(json!({
        "op": "secret_ask", "from": a, "token": token,
        "fields": [{"name": "k", "label": "Key"}], "reason": "why",
        "agent": agent_id(&h, b), "thread": agent_id(&h, b), "pane": b,
    }))
    .unwrap();
    assert_eq!(h.server.request(req)["ok"], true);
    assert_eq!(h.server.secret_metas()[0].agent, agent_id(&h, a));
}

#[test]
fn answering_and_declining_need_a_full_device_outside_every_pane() {
    use crate::auth::Scope;
    for req in [
        Request::SecretAnswer {
            id: 1,
            values: values(&[("k", "v")]),
        },
        Request::SecretDecline { id: 1 },
    ] {
        assert!(
            req.refused_in_pane(),
            "a pane process may not answer: {req:?}"
        );
        let message = ClientMsg::Request { id: 1, req };
        assert!(
            Scope::View
                .check(crate::server::remote::access(&message))
                .is_err()
        );
        assert!(
            Scope::Full
                .check(crate::server::remote::access(&message))
                .is_ok()
        );
    }
    // Asking and polling are what a pane may send.
    let asking = Request::SecretAsk {
        from: Some(1),
        token: None,
        fields: vec![],
        reason: String::new(),
        timeout_secs: None,
    };
    assert!(!asking.refused_in_pane());
    assert!(
        !Request::SecretStatus {
            from: Some(1),
            token: None,
            id: 1
        }
        .refused_in_pane()
    );
    // In-pane clients never get the list either: it goes to watcher
    // subscribers, and an in-pane client cannot subscribe.
    let mut h = harness("secret-pane-client", false);
    h.attach_as(7, true);
    h.server.watcher_subscribe(7);
    let pane = h.new_agent();
    ask(&mut h, pane);
    let got = h.messages(0);
    assert!(!got.iter().any(|m| m["t"] == "secrets"), "{got:?}");
}

#[test]
fn one_request_waits_per_thread() {
    let mut h = harness("secret-limit", false);
    let (a, b) = (h.new_agent(), h.new_agent());
    let first = ask(&mut h, a);
    let reply = ask_with(&mut h, a, vec![field("x", "X")], None);
    assert_eq!(reply["ok"], false);
    assert!(
        reply["error"]
            .as_str()
            .unwrap()
            .contains("already has a secret request"),
        "{reply}"
    );
    // Another thread has its own.
    ask(&mut h, b);
    // Once answered, the thread may ask again.
    h.server.secret_decline(first).unwrap();
    ask(&mut h, a);
}

#[test]
fn fields_and_reason_are_checked() {
    let mut h = harness("secret-valid", false);
    let pane = h.new_agent();
    let bad = |h: &mut Harness, fields: Vec<SecretField>| {
        let reply = ask_with(h, pane, fields, None);
        assert_eq!(reply["ok"], false, "{reply}");
    };
    bad(&mut h, vec![]);
    bad(
        &mut h,
        (0..5).map(|i| field(&format!("f{i}"), "F")).collect(),
    );
    bad(&mut h, vec![field("Api", "A")]);
    bad(&mut h, vec![field("../x", "A")]);
    bad(&mut h, vec![field("a.b", "A")]);
    bad(&mut h, vec![field("", "A")]);
    bad(&mut h, vec![field(&"a".repeat(33), "A")]);
    bad(&mut h, vec![field("a", "A"), field("a", "B")]);
    bad(&mut h, vec![field("a", " \u{1b} ")]);
    let reply = h.server.request(Request::SecretAsk {
        from: Some(pane),
        token: Some(h.server.panes[&pane].token.clone()),
        fields: vec![field("a", "A")],
        reason: "  ".into(),
        timeout_secs: None,
    });
    assert_eq!(reply["ok"], false);
    assert!(h.server.secret_metas().is_empty());
    // Labels and the reason are kept as plain, short text.
    let reply = h.server.request(Request::SecretAsk {
        from: Some(pane),
        token: Some(h.server.panes[&pane].token.clone()),
        fields: vec![field("a", &format!("Key\u{1b}[31m{}", "x".repeat(200)))],
        reason: format!("{}\u{7}", "r".repeat(500)),
        timeout_secs: Some(999_999),
    });
    assert_eq!(reply["ok"], true, "{reply}");
    assert_eq!(reply["timeout_secs"], MAX_TIMEOUT_SECS);
    let meta = &h.server.secret_metas()[0];
    assert!(meta.fields[0].label.chars().count() <= MAX_LABEL);
    assert!(!meta.fields[0].label.contains('\u{1b}'));
    assert!(meta.reason.chars().count() <= MAX_REASON);
    assert!(!meta.reason.contains('\u{7}'));
    assert_eq!(meta.expires_ms, T0 + MAX_TIMEOUT_SECS * 1000);
}

#[test]
fn a_wrong_answer_is_refused_and_the_request_stays() {
    let mut h = harness("secret-wrong", false);
    let pane = h.new_agent();
    let id = ask(&mut h, pane);
    for vals in [
        values(&[]),
        values(&[("other", "v")]),
        values(&[("api_key", "v"), ("more", "v")]),
        values(&[("api_key", "")]),
    ] {
        let reply = h.server.request(Request::SecretAnswer { id, values: vals });
        assert_eq!(reply["ok"], false, "{reply}");
    }
    let long = "x".repeat(MAX_VALUE + 1);
    let reply = answer(&mut h, id, &long);
    assert_eq!(reply["ok"], false);
    assert!(!reply.to_string().contains(&long[..64]));
    assert_eq!(status(&mut h, pane, id)["state"], "waiting");
    assert!(!h.server.secrets_root.join(id.to_string()).exists());
    // An unknown request.
    assert_eq!(answer(&mut h, 999, "v")["ok"], false);
}

#[test]
fn declining_tells_the_agent_and_writes_nothing() {
    let mut h = harness("secret-decline", false);
    let pane = h.new_agent();
    let id = ask(&mut h, pane);
    assert_eq!(
        h.server.request(Request::SecretDecline { id }),
        json!({"ok": true})
    );
    assert_eq!(status(&mut h, pane, id)["state"], "declined");
    assert!(!h.server.secrets_root.join(id.to_string()).exists());
    assert!(h.server.secret_decline(id).is_err());
    assert!(
        h.events(pane)
            .iter()
            .any(|e| e["text"] == "You declined the secret request.")
    );
    // A settled request can't be answered after all.
    let id = ask(&mut h, pane);
    h.server.secret_decline(id).unwrap();
    assert_eq!(answer(&mut h, id, "late")["ok"], false);
}

#[test]
fn an_unanswered_request_times_out_and_the_agent_is_told() {
    let mut h = harness("secret-timeout", false);
    let pane = h.new_agent();
    let reply = ask_with(&mut h, pane, vec![field("api_key", "Key")], Some(60));
    let id = reply["id"].as_u64().unwrap();
    h.server.clock = Some(T0 + 59_000);
    assert_eq!(status(&mut h, pane, id)["state"], "waiting");
    h.server.clock = Some(T0 + 60_000);
    h.server.secrets_prune();
    assert!(
        h.server.secret_metas().is_empty(),
        "no card after it expired"
    );
    assert_eq!(answer(&mut h, id, "late")["ok"], false);
    assert_eq!(status(&mut h, pane, id)["state"], "expired");
    assert!(
        h.events(pane)
            .iter()
            .any(|e| e["text"] == "The secret request timed out without an answer.")
    );
    // An outcome nobody asks for is forgotten after a while.
    let id = ask_with(&mut h, pane, vec![field("api_key", "Key")], Some(10))["id"]
        .as_u64()
        .unwrap();
    h.server.clock = Some(T0 + 60_000 + 10_000);
    h.server.secrets_prune();
    h.server.clock = Some(T0 + 60_000 + 10_000 + OUTCOME_KEEP_MS);
    h.server.secrets_prune();
    assert_eq!(status(&mut h, pane, id)["ok"], false);
}

#[test]
fn the_request_rings_by_label_and_the_ring_goes_when_it_is_settled() {
    let mut h = harness("secret-ring", false);
    let pane = h.new_agent();
    let id = ask(&mut h, pane);
    let ring = h.server.panes[&pane].ring.clone().unwrap();
    assert_eq!(ring.kind, RingKind::Attention);
    assert_eq!(ring.message, "Asks for a secret: Staging API key");
    assert_eq!(h.server.panes[&pane].state, AgentState::NeedsInput);
    answer(&mut h, id, CANARY);
    assert!(h.server.panes[&pane].ring.is_none());
    // A decline and a timeout clear it too.
    let id = ask(&mut h, pane);
    h.server.secret_decline(id).unwrap();
    assert!(h.server.panes[&pane].ring.is_none());
    ask_with(&mut h, pane, vec![field("k", "K")], Some(10));
    assert!(h.server.panes[&pane].ring.is_some());
    h.server.clock = Some(T0 + 10_000);
    h.server.secrets_prune();
    assert!(h.server.panes[&pane].ring.is_none());
}

#[test]
fn files_are_created_private_exclusive_and_never_through_a_link() {
    let mut h = harness("secret-files", false);
    let root = h.server.secrets_root.clone();
    let outside = h.dir.join("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("target"), "keep").unwrap();
    // A file in place already, or a link in its place, is refused.
    fs::create_dir_all(root.join("x")).unwrap();
    let dir = open_dir(rustix::fs::CWD, root.join("x").as_path()).unwrap();
    fs::write(root.join("x/there"), "old").unwrap();
    assert!(write_file(&dir, "there", b"new").is_err());
    assert_eq!(fs::read_to_string(root.join("x/there")).unwrap(), "old");
    symlink(outside.join("target"), root.join("x/link")).unwrap();
    assert!(write_file(&dir, "link", b"new").is_err());
    symlink(outside.join("missing"), root.join("x/dangling")).unwrap();
    assert!(write_file(&dir, "dangling", b"new").is_err());
    assert!(!outside.join("missing").exists());
    assert_eq!(fs::read_to_string(outside.join("target")).unwrap(), "keep");
    // A request folder that is already there, or a link, is refused.
    symlink(&outside, root.join("7")).unwrap();
    assert!(write_answer(&root, "7", &values(&[("k", "v")])).is_err());
    assert!(!outside.join("k").exists());
    fs::create_dir(root.join("8")).unwrap();
    assert!(write_answer(&root, "8", &values(&[("k", "v")])).is_err());
    // The root as a link is refused.
    let linked = h.dir.join("linked-state");
    fs::create_dir_all(&linked).unwrap();
    symlink(&outside, linked.join("env")).unwrap();
    assert!(write_answer(&linked.join("env"), "1", &values(&[("k", "v")])).is_err());
    assert!(!outside.join("1").exists());
    // A loose root is tightened to 0700, the file is 0600 whatever the umask.
    fs::set_permissions(&root, fs::Permissions::from_mode(0o755)).unwrap();
    let files = write_answer(&root, "9", &values(&[("k", "v")])).unwrap();
    assert_eq!(mode(&root), 0o700);
    assert_eq!(mode(&files["k"]), 0o600);
    // Through the daemon, a request whose folder is taken stays waiting.
    let pane = h.new_agent();
    let id = ask(&mut h, pane);
    symlink(&outside, root.join(id.to_string())).unwrap();
    let reply = answer(&mut h, id, CANARY);
    assert_eq!(reply["ok"], false);
    assert!(!reply.to_string().contains(CANARY), "{reply}");
    assert_eq!(status(&mut h, pane, id)["state"], "waiting");
    assert!(!outside.join("api_key").exists());
}

#[test]
fn files_go_after_their_time() {
    let mut h = harness("secret-ttl", false);
    let pane = h.new_agent();
    let id = ask(&mut h, pane);
    answer(&mut h, id, "v");
    let path = files_of(&status(&mut h, pane, id))["api_key"].clone();
    h.server.clock = Some(T0 + FILE_TTL_MS - 1);
    h.server.secrets_prune();
    assert!(path.exists());
    h.server.clock = Some(T0 + FILE_TTL_MS);
    h.server.secrets_prune();
    assert!(!path.exists());
    assert!(!path.parent().unwrap().exists());
    // Even when the agent never asked for the outcome.
    let id = ask(&mut h, pane);
    answer(&mut h, id, "v");
    let dir = h.server.secrets_root.join(id.to_string());
    assert!(dir.exists());
    h.server.clock = Some(T0 + 3 * FILE_TTL_MS);
    h.server.secrets_prune();
    assert!(!dir.exists());
}

#[test]
fn archiving_purging_or_closing_the_thread_removes_requests_and_files() {
    let mut h = harness("secret-archive", true);
    let (a, b, c, d) = (h.new_agent(), h.new_agent(), h.new_agent(), h.new_agent());
    let mut dirs = Vec::new();
    for pane in [a, b, c] {
        let id = ask(&mut h, pane);
        answer(&mut h, id, "v");
        dirs.push(h.server.secrets_root.join(id.to_string()));
    }
    ask(&mut h, d);
    let agent = agent_id(&h, a);
    h.server
        .thread_action(a, &agent, ThreadAction::Archive)
        .unwrap();
    assert!(!dirs[0].exists(), "archived");
    assert!(dirs[1].exists() && dirs[2].exists());
    h.server.agents_purge(Some(b)).unwrap();
    assert!(!dirs[1].exists(), "purged");
    h.server.close_pane(c);
    h.server.secrets_prune();
    assert!(!dirs[2].exists(), "closed");
    // Purging everything takes the waiting request too.
    assert_eq!(h.server.secret_metas().len(), 1);
    h.server.agents_purge(None).unwrap();
    assert!(h.server.secret_metas().is_empty());
}

#[test]
fn a_daemon_start_wipes_what_an_earlier_one_left() {
    let mut h = harness("secret-restart", true);
    let pane = h.new_agent();
    let id = ask(&mut h, pane);
    answer(&mut h, id, "v");
    let root = h.server.secrets_root.clone();
    // Something else left in the folder too.
    fs::write(root.join("stray"), "x").unwrap();
    assert!(root.join(id.to_string()).join("api_key").exists());
    let h = h.restart();
    assert!(!root.exists(), "nothing left after a start");
    assert!(h.server.secret_metas().is_empty());
    // Other daemons' folders are not touched.
    let other = root_for(&h.dir, "other");
    fs::create_dir_all(&other).unwrap();
    wipe(&root);
    assert!(other.exists());
    // A root that is a link is removed as a link, its target stays.
    let target = h.dir.join("target");
    fs::create_dir_all(&target).unwrap();
    fs::write(target.join("keep"), "x").unwrap();
    symlink(&target, &root).unwrap();
    wipe(&root);
    assert!(!root.exists() && target.join("keep").exists());
}

/// Every file under `dir` but those under `except`, read whole.
fn files_under(dir: &Path, except: &Path, out: &mut Vec<(PathBuf, Vec<u8>)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.starts_with(except) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            files_under(&path, except, out);
        } else if meta.is_file()
            && let Ok(bytes) = fs::read(&path)
        {
            out.push((path, bytes));
        }
    }
}

fn contains(haystack: &[u8], needle: &str) -> bool {
    haystack
        .windows(needle.len())
        .any(|w| w == needle.as_bytes())
}

#[test]
fn the_value_never_leaks_into_history_search_export_notifications_or_logs() {
    use super::super::push::Push;
    use super::super::push::tests::{open_push, recorder, subscribe, wait_for};

    let mut h = harness("secret-canary", true);
    // Phones and ntfy get rings.
    let (post, sent) = recorder(201);
    h.server.push = Push::open(&h.dir, "test").with_poster(post);
    let path = h.server.config_file.clone();
    h.server.cfg.clone().save_to(&path).unwrap();
    assert_eq!(
        h.server
            .request(subscribe("https://fcm.googleapis.com/canary"))["ok"],
        true
    );
    let reply = h.server.request(Request::NtfySet {
        url: Some("https://ntfy.sh/perch-canary".into()),
        token: None,
    });
    assert_eq!(reply["ok"], true, "{reply}");
    // A full device outside every pane watches.
    h.attach(1);
    h.server.watcher_subscribe(1);
    let pane = h.new_agent();
    let id = ask(&mut h, pane);
    wait_for("the rings went out", || sent.lock().unwrap().len() >= 2);

    // The answer, as the web client sends it, through the wire format.
    let wire = json!({"t": "request", "id": 5, "req": {"op": "secret_answer", "id": id, "values": {"api_key": CANARY}}});
    let ClientMsg::Request { req, .. } = serde_json::from_value::<ClientMsg>(wire.clone()).unwrap()
    else {
        panic!("not a request");
    };
    // What a log line or an error could print of it.
    let printed = [
        format!("{req:?}"),
        format!("{:?}", serde_json::from_value::<ClientMsg>(wire).unwrap()),
        serde_json::to_string(&req).unwrap(),
    ];
    for text in &printed {
        assert!(!text.contains(CANARY), "{text}");
    }
    // A malformed answer's parse error doesn't quote it either.
    for bad in [
        json!({"t": "request", "id": 5, "req": {"op": "secret_answer", "id": id, "values": {"api_key": [CANARY]}}}),
        json!({"t": "request", "id": 5, "req": {"op": "secret_answer", "id": id, "values": [CANARY]}}),
        json!({"t": "request", "id": 5, "req": {"op": "secret_answer", "values": {"api_key": CANARY}}}),
    ] {
        let error = serde_json::from_value::<ClientMsg>(bad)
            .unwrap_err()
            .to_string();
        assert!(!error.contains(CANARY), "{error}");
    }
    let reply = h.server.request(req);
    assert_eq!(reply, json!({"ok": true}));
    let status = status(&mut h, pane, id);
    let files = files_of(&status);
    assert_eq!(fs::read_to_string(&files["api_key"]).unwrap(), CANARY);
    assert!(!status.to_string().contains(CANARY));
    // The agent goes on and its turn is recorded.
    h.server
        .command(
            0,
            crate::proto::Command::AgentPrompt {
                pane,
                text: "deploy with the key".into(),
            },
        )
        .unwrap();
    h.pump("the turn", |s| {
        s.panes[&pane].agent.as_deref().is_some_and(|a| !a.busy)
    });

    // The thread's events, in memory and as clients get them.
    let events = serde_json::to_string(&h.events(pane)).unwrap();
    assert!(events.contains("Staging API key"), "the label is there");
    assert!(!events.contains(CANARY));
    let messages = h.messages(0);
    assert!(messages.iter().any(|m| m["t"] == "secrets"));
    assert!(messages.iter().any(|m| m["t"] == "ring"));
    for message in &messages {
        assert!(!message.to_string().contains(CANARY), "{message}");
    }
    // The ring: on the pane, to ntfy and to the phone.
    let ring = h.server.panes[&pane]
        .ring
        .as_ref()
        .map(|r| r.message.clone());
    assert!(!format!("{ring:?}").contains(CANARY));
    let outgoing = sent.lock().unwrap().clone();
    assert!(outgoing.len() >= 2);
    let mut ntfy = false;
    for out in &outgoing {
        let body = if out.host == "ntfy.sh" {
            ntfy = true;
            String::from_utf8_lossy(&out.body).to_string()
        } else {
            open_push(&out.body).to_string()
        };
        assert!(!body.contains(CANARY), "{body}");
        assert!(!format!("{:?}", out.headers).contains(CANARY));
    }
    assert!(ntfy, "ntfy got the ring");
    assert!(
        outgoing
            .iter()
            .any(|o| String::from_utf8_lossy(&o.body).contains("Staging API key")),
        "ntfy says what is asked for, by label"
    );
    // Search and the history export.
    let search: crate::proto::SearchReq = serde_json::from_value(json!({"query": CANARY})).unwrap();
    let found = h.server.search(search);
    assert_eq!(found["ok"], true, "{found}");
    assert!(!found.to_string().contains(CANARY));
    let label: crate::proto::SearchReq =
        serde_json::from_value(json!({"query": "deploy"})).unwrap();
    assert_ne!(h.server.search(label)["results"], json!([]), "search works");
    let export = super::super::history::page(
        h.server.store.as_ref().unwrap(),
        crate::proto::HistoryExportReq::default(),
    )
    .unwrap();
    assert!(export.to_string().contains("deploy with the key"));
    assert!(!export.to_string().contains(CANARY));
    // Nothing on disk but its own file has it: the store with its search
    // index and write-ahead log, config, push files, the agent's input log.
    drop(h.server.store.take());
    let mut on_disk = Vec::new();
    files_under(&h.dir, &h.server.secrets_root, &mut on_disk);
    let store = super::super::store::Store::path(&h.dir, "test");
    assert!(
        on_disk.iter().any(|(p, _)| p == &store),
        "the store was checked"
    );
    for (path, bytes) in &on_disk {
        assert!(
            !contains(bytes, CANARY),
            "{} holds the value",
            path.display()
        );
    }
    assert!(
        on_disk.iter().any(|(p, _)| p.ends_with("fake.log")),
        "the agent's input was checked"
    );
}

#[test]
fn secret_request_ids_never_repeat_across_restarts() {
    let mut h = harness("secret-restart", true);
    let pane = h.new_agent();
    let old = ask(&mut h, pane);
    assert!(old > 1, "seeded, not counted from 1");
    let mut h = h.restart();
    h.server.clock = Some(T0 + 1);
    let pane = *h.server.panes.keys().next().unwrap();
    let new = ask(&mut h, pane);
    assert!(new > old);
    // An answer meant for the old card finds nothing and writes nothing.
    assert_eq!(answer(&mut h, old, CANARY)["ok"], false);
    assert!(!h.server.secrets_root.join(old.to_string()).exists());
    assert_eq!(status(&mut h, pane, new)["state"], "waiting");
}
