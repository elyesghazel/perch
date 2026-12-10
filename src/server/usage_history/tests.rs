//! The token history against hand counts (#220). Every log line here is
//! made up for the test.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::{Value, json};

use super::ledger::{self, ScanState};
use super::prices::{self, cost, known};
use super::scan::{self, Account, Counts, Provider, Tier, claude_entries};
use super::*;
use crate::auth::{Access, Scope};
use crate::proto::{ClientMsg, Request, UtcOffset};
use crate::server::agent_panes::tests::{Harness, scratch};
use crate::server::store::Store;

/// A scratch folder removed when the test ends, passing or not.
struct Dir(PathBuf);

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn dir(name: &str) -> Dir {
    Dir(scratch(&format!("usage-history-{name}")))
}

fn write(path: &Path, lines: &[String]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut text = lines.join("\n");
    text.push('\n');
    std::fs::write(path, text).unwrap();
}

fn append(path: &Path, text: &str) {
    let mut file = std::fs::OpenOptions::new().append(true).open(path).unwrap();
    file.write_all(text.as_bytes()).unwrap();
}

fn usage(input: u64, output: u64, w5: u64, w1: u64, read: u64) -> Value {
    json!({
        "input_tokens": input,
        "output_tokens": output,
        "cache_creation_input_tokens": w5 + w1,
        "cache_read_input_tokens": read,
        "cache_creation": {
            "ephemeral_5m_input_tokens": w5,
            "ephemeral_1h_input_tokens": w1,
        },
        "service_tier": "standard",
        "speed": "standard",
        "inference_geo": "global",
    })
}

fn claude(id: &str, request: &str, at: &str, model: &str, usage: Value) -> String {
    json!({
        "type": "assistant",
        "timestamp": at,
        "requestId": request,
        "sessionId": "s",
        "message": {
            "id": id,
            "model": model,
            "role": "assistant",
            "content": [{"type": "text", "text": "made up"}],
            "usage": usage,
        },
    })
    .to_string()
}

fn codex_turn(turn: &str, model: &str) -> String {
    json!({
        "timestamp": "2026-12-01T10:00:00.000Z",
        "type": "turn_context",
        "payload": {"turn_id": turn, "model": model, "cwd": "/made/up"},
    })
    .to_string()
}

fn tokens(input: u64, cached: u64, output: u64) -> Value {
    json!({
        "input_tokens": input,
        "cached_input_tokens": cached,
        "cache_write_input_tokens": 0,
        "output_tokens": output,
        "reasoning_output_tokens": output / 2,
        "total_tokens": input + output,
    })
}

fn codex_record(turn: &str, response: &str, usage: Value) -> String {
    json!({
        "timestamp": "2026-12-01T10:00:01.000Z",
        "type": "token_usage_record",
        "payload": {"thread_id": "t", "turn_id": turn, "response_id": response, "usage": usage},
    })
    .to_string()
}

fn codex_total(at: &str, total: u64, last: Value) -> String {
    json!({
        "timestamp": at,
        "type": "event_msg",
        "payload": {
            "type": "token_count",
            "info": {
                "total_token_usage": {"total_tokens": total},
                "last_token_usage": last,
                "model_context_window": 1000,
            },
        },
    })
    .to_string()
}

fn store(dir: &Path) -> PathBuf {
    let path = dir.join("store.sqlite");
    Store::open(&path).unwrap();
    path
}

fn totals(path: &Path) -> BTreeMap<(String, String), Counts> {
    let db = Connection::open(path).unwrap();
    let mut stmt = db
        .prepare(
            "SELECT model, tier, SUM(input), SUM(output), SUM(write_5m), SUM(write_1h),
                 SUM(write_other), SUM(cache_read), SUM(web_searches)
             FROM usage_ledger GROUP BY model, tier",
        )
        .unwrap();
    stmt.query_map([], |r| {
        let n = |i| r.get::<_, i64>(i).map(|v| v as u64);
        Ok((
            (r.get(0)?, r.get(1)?),
            Counts {
                input: n(2)?,
                output: n(3)?,
                write_5m: n(4)?,
                write_1h: n(5)?,
                write_other: n(6)?,
                read: n(7)?,
                web_searches: n(8)?,
            },
        ))
    })
    .unwrap()
    .map(Result::unwrap)
    .collect()
}

fn key(model: &str, tier: &str) -> (String, String) {
    (model.into(), tier.into())
}

fn counts(input: u64, output: u64, w5: u64, w1: u64, read: u64) -> Counts {
    Counts {
        input,
        output,
        write_5m: w5,
        write_1h: w1,
        read,
        ..Counts::default()
    }
}

const AT: &str = "2026-12-01T10:00:00.000Z";

/// A Claude config folder: a session, its resumed copy and a subagent's.
fn claude_logs(root: &Path) -> (PathBuf, PathBuf) {
    let a = root.join("projects/p1/a.jsonl");
    let b = root.join("projects/p2/b.jsonl");
    let first = claude(
        "m1",
        "r1",
        AT,
        "claude-opus-5-5",
        usage(10, 5, 100, 0, 1000),
    );
    write(
        &a,
        &[
            first.clone(),
            // Written twice.
            first.clone(),
            // Streamed: the first copy counts fewer output tokens.
            claude("m2", "r2", AT, "claude-opus-5-5", usage(3, 2, 0, 0, 500)),
            claude("m2", "r2", AT, "claude-opus-5-5", usage(3, 40, 0, 0, 500)),
            json!({"type": "user", "message": {"role": "user", "content": "usage"},
                   "toolUseResult": {"usage": {"input_tokens": 999}}})
            .to_string(),
            claude("m3", "r3", AT, "<synthetic>", usage(7, 7, 0, 0, 0)),
        ],
    );
    // A resumed session starts with a copy of the old one.
    write(
        &b,
        &[
            first,
            claude("m4", "r4", AT, "claude-opus-5-5", usage(1, 1, 20, 30, 0)),
        ],
    );
    write(
        &root.join("projects/p1/a/subagents/agent-x.jsonl"),
        &[claude(
            "m5",
            "r5",
            AT,
            "claude-sonnet-5-5",
            usage(2, 3, 0, 0, 10),
        )],
    );
    (a, b)
}

fn claude_account(root: &Path) -> Account {
    Account::new(Provider::Claude, root.to_path_buf(), "claude".into())
}

#[test]
fn duplicate_and_copied_claude_lines_count_once() {
    let d = dir("claude");
    let root = d.0.join("claude");
    claude_logs(&root);
    let path = store(&d.0);
    let accounts = [claude_account(&root)];
    run_scan(&path, &accounts).unwrap();
    let expected = BTreeMap::from([
        (
            key("claude-opus-5-5", "standard"),
            counts(14, 46, 120, 30, 1500),
        ),
        (key("claude-sonnet-5-5", "standard"), counts(2, 3, 0, 0, 10)),
    ]);
    assert_eq!(totals(&path), expected);
    // Reading everything again changes nothing.
    let db = Connection::open(&path).unwrap();
    db.execute("DELETE FROM usage_files", []).unwrap();
    drop(db);
    let stats = run_scan(&path, &accounts).unwrap();
    assert_eq!(stats.added, 0);
    assert_eq!(totals(&path), expected);
}

#[test]
fn advisor_iterations_count_at_their_own_model() {
    let mut u = usage(10, 20, 0, 0, 0);
    u["speed"] = json!("fast");
    u["server_tool_use"] = json!({"web_search_requests": 2});
    u["iterations"] = json!([
        {"type": "message", "input_tokens": 10, "output_tokens": 20},
        {"type": "advisor_message", "model": "claude-fable-5-2",
         "input_tokens": 300, "output_tokens": 40, "cache_read_input_tokens": 5},
    ]);
    let line = claude("m6", "r6", AT, "claude-opus-5-5", u);
    let entries = claude_entries(line.as_bytes());
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].model, "claude-opus-5-5");
    assert_eq!(entries[0].tier.name(), "fast");
    assert_eq!(
        entries[0].counts,
        Counts {
            web_searches: 2,
            ..counts(10, 20, 0, 0, 0)
        }
    );
    // Fast mode is the answering model's; the advisor runs at its own rates.
    assert_eq!(entries[1].model, "claude-fable-5-2");
    assert_eq!(entries[1].tier.name(), "standard");
    assert_eq!(entries[1].counts, counts(300, 40, 0, 0, 5));
    assert_ne!(entries[0].key, entries[1].key);
}

#[test]
fn a_long_prompt_and_us_inference_are_tiers() {
    let mut u = usage(90_000, 1, 10_000, 0, 1);
    u["inference_geo"] = json!("us");
    let entries = claude_entries(claude("m", "r", AT, "claude-haiku-5-5", u).as_bytes());
    assert_eq!(entries[0].tier.name(), "long+us");
    assert_eq!(Tier::parse("long+us"), entries[0].tier);
    assert_eq!(Tier::parse("standard"), Tier::default());
}

fn codex_logs(root: &Path) {
    let lines = vec![
        json!({"timestamp": AT, "type": "session_meta", "payload": {"id": "s"}}).to_string(),
        codex_turn("t1", "gpt-6.2-sol"),
        codex_record("t1", "resp1", tokens(1000, 600, 50)),
        codex_total("2026-12-01T10:00:02.000Z", 1050, tokens(1000, 600, 50)),
        codex_turn("t2", "gpt-6-luna"),
        codex_record("t2", "resp2", tokens(2000, 0, 100)),
        codex_total("2026-12-01T10:00:03.000Z", 3150, tokens(2000, 0, 100)),
        // The same total again, and one without numbers.
        codex_total("2026-12-01T10:00:04.000Z", 3150, tokens(2000, 0, 100)),
        json!({"timestamp": AT, "type": "event_msg",
               "payload": {"type": "token_count", "info": null}})
        .to_string(),
    ];
    write(&root.join("sessions/2026/12/01/rollout-a.jsonl"), &lines);
    // Archived copy of the same session.
    write(&root.join("archived_sessions/rollout-a.jsonl"), &lines);
    // An older rollout with running totals only.
    write(
        &root.join("sessions/2026/11/30/rollout-b.jsonl"),
        &[
            codex_turn("t9", "gpt-6.1-terra"),
            codex_total("2026-11-30T09:00:00.000Z", 100, tokens(80, 30, 20)),
            codex_total("2026-11-30T09:00:01.000Z", 100, tokens(80, 30, 20)),
            codex_total("2026-11-30T09:00:02.000Z", 250, tokens(120, 0, 30)),
        ],
    );
}

#[test]
fn codex_counts_each_response_once_and_running_totals_by_their_last_turn() {
    let d = dir("codex");
    let root = d.0.join("codex");
    codex_logs(&root);
    let path = store(&d.0);
    let accounts = [Account::new(Provider::Codex, root, "codex".into())];
    run_scan(&path, &accounts).unwrap();
    let expected = BTreeMap::from([
        (key("gpt-6.2-sol", "standard"), counts(400, 50, 0, 0, 600)),
        (key("gpt-6-luna", "standard"), counts(2000, 100, 0, 0, 0)),
        (key("gpt-6.1-terra", "standard"), counts(170, 50, 0, 0, 30)),
    ]);
    assert_eq!(totals(&path), expected);
}

#[test]
fn deleted_logs_restarts_and_appends_never_change_what_was_counted() {
    let d = dir("deleted");
    let root = d.0.join("claude");
    let (a, b) = claude_logs(&root);
    let path = store(&d.0);
    let accounts = [claude_account(&root)];
    run_scan(&path, &accounts).unwrap();
    let before = totals(&path);
    // The CLI deletes an old log; the daemon restarts on the same store.
    std::fs::remove_file(&b).unwrap();
    Store::open(&path).unwrap();
    let stats = run_scan(&path, &accounts).unwrap();
    assert_eq!(stats.added, 0);
    assert_eq!(totals(&path), before);
    let db = Connection::open(&path).unwrap();
    let files: i64 = db
        .query_row("SELECT COUNT(*) FROM usage_files", [], |r| r.get(0))
        .unwrap();
    assert_eq!(files, 2, "the deleted file's read position is gone");
    drop(db);
    // Nothing new: every file is skipped unread.
    let stats = run_scan(&path, &accounts).unwrap();
    assert_eq!((stats.unchanged, stats.bytes), (2, 0));
    // New lines are read from where reading stopped, a half-written one
    // once it is whole.
    let line = claude("m7", "r7", AT, "claude-opus-5-5", usage(100, 0, 0, 0, 0));
    let (head, tail) = line.split_at(40);
    append(&a, &format!("{line}\n{head}"));
    let stats = run_scan(&path, &accounts).unwrap();
    assert_eq!(stats.added, 1);
    assert_eq!(stats.bytes, line.len() as u64 + 1);
    let mut after = before.clone();
    after
        .get_mut(&key("claude-opus-5-5", "standard"))
        .unwrap()
        .input += 100;
    assert_eq!(totals(&path), after);
    append(&a, &format!("{tail}\n"));
    run_scan(&path, &accounts).unwrap();
    assert_eq!(
        totals(&path),
        after,
        "the completed line is the same request"
    );
    // A log rewritten as a new file is read again without counting twice.
    let copy = a.with_extension("tmp");
    std::fs::copy(&a, &copy).unwrap();
    std::fs::rename(&copy, &a).unwrap();
    let stats = run_scan(&path, &accounts).unwrap();
    assert!(stats.bytes > 0);
    assert_eq!(stats.added, 0);
    assert_eq!(totals(&path), after);
}

#[test]
fn a_half_written_last_line_counts_once_whole() {
    let d = dir("partial");
    let root = d.0.join("claude");
    let a = root.join("projects/p/a.jsonl");
    let line = claude("m1", "r1", AT, "claude-opus-5-5", usage(5, 5, 0, 0, 0));
    let (head, tail) = line.split_at(line.len() / 2);
    std::fs::create_dir_all(a.parent().unwrap()).unwrap();
    std::fs::write(&a, head).unwrap();
    let path = store(&d.0);
    let accounts = [claude_account(&root)];
    run_scan(&path, &accounts).unwrap();
    assert!(totals(&path).is_empty());
    // Whole but without its newline yet: counted, position kept before it.
    append(&a, tail);
    run_scan(&path, &accounts).unwrap();
    let one = BTreeMap::from([(key("claude-opus-5-5", "standard"), counts(5, 5, 0, 0, 0))]);
    assert_eq!(totals(&path), one);
    append(&a, "\n");
    let stats = run_scan(&path, &accounts).unwrap();
    assert_eq!(stats.added, 0);
    assert_eq!(totals(&path), one);
}

#[test]
fn a_version_15_store_gains_the_history_tables() {
    let d = dir("migrate");
    let path = store(&d.0);
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "DROP TABLE usage_ledger; DROP TABLE usage_seen; DROP TABLE usage_files;
         DROP TABLE usage_accounts; PRAGMA user_version = 15;",
    )
    .unwrap();
    drop(db);
    Store::open(&path).unwrap();
    let db = Connection::open(&path).unwrap();
    let version: i64 = db
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, 16);
    drop(db);
    let root = d.0.join("claude");
    claude_logs(&root);
    run_scan(&path, &[claude_account(&root)]).unwrap();
    assert_eq!(totals(&path).len(), 2);
}

#[test]
fn days_are_the_viewers_days() {
    let late = "2026-12-01T23:30:00.000Z";
    let d = dir("days");
    let root = d.0.join("claude");
    write(
        &root.join("projects/p/a.jsonl"),
        &[
            claude("m1", "r1", late, "claude-opus-5-5", usage(1, 1, 0, 0, 0)),
            claude("m2", "r2", AT, "claude-nova-9", usage(1, 0, 0, 0, 0)),
        ],
    );
    let path = store(&d.0);
    let account = claude_account(&root);
    run_scan(&path, std::slice::from_ref(&account)).unwrap();
    let ask = |offsets: &[UtcOffset], since: Option<i64>| {
        ledger::query(
            &path,
            offsets,
            since,
            false,
            std::slice::from_ref(&account.id),
            &ScanState::default(),
        )
        .unwrap()
    };
    let utc = ask(&[], None);
    let days: Vec<&str> = utc["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["day"].as_str().unwrap())
        .collect();
    assert_eq!(days, ["2026-12-01", "2026-12-01"]);
    assert_eq!(utc["since"], "2026-12-01");
    assert_eq!(utc["accounts"][0]["configured"], true);
    assert_eq!(utc["accounts"][0]["label"], "claude");
    assert_eq!(utc["unpriced_models"], json!(["claude-nova-9"]));
    assert_eq!(utc["prices"]["checked"], prices::CHECKED);
    let nova = utc["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["model"] == "claude-nova-9")
        .unwrap();
    assert_eq!(
        nova["cost_usd"],
        Value::Null,
        "an unknown price is never guessed"
    );
    assert_eq!(nova["input"], 1);
    // One hour east, 23:30 UTC is the next day.
    let east = ask(
        &[UtcOffset {
            from_ms: 0,
            minutes: 60,
        }],
        None,
    );
    let opus = |v: &Value| {
        v["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["model"] == "claude-opus-5-5")
            .unwrap()["day"]
            .clone()
    };
    assert_eq!(opus(&east), "2026-12-02");
    // The offset in effect at the time counts, not today's.
    let dec1 = 1_796_083_200_000; // 2026-12-01T00:00Z
    let moved = ask(
        &[
            UtcOffset {
                from_ms: 0,
                minutes: 60,
            },
            UtcOffset {
                from_ms: dec1,
                minutes: -300,
            },
        ],
        None,
    );
    assert_eq!(opus(&moved), "2026-12-01");
    // Days before `since` are left out.
    let later = ask(&[], Some(dec1 + 12 * 3_600_000));
    assert_eq!(later["rows"].as_array().unwrap().len(), 1);
    assert_eq!(
        later["since"], "2026-12-01",
        "since is where the history starts"
    );
}

fn close(a: Option<f64>, b: f64) -> bool {
    a.is_some_and(|a| (a - b).abs() < 1e-9)
}

#[test]
fn costs_come_from_the_table_and_unknown_ones_stay_unknown() {
    let m = |input, output, w5, w1, read| counts(input, output, w5, w1, read);
    let all = m(1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000);
    let std = Tier::default();
    let c = Provider::Claude;
    // $4 + $20 + $5 + $8 + $0.20
    assert!(close(cost(c, "claude-opus-5-5", std, &all), 37.2));
    // Fast: $8 / $40, writes 1.25x and 2x of $8, reads 0.05x of $8.
    let fast = Tier::parse("fast");
    assert!(close(cost(c, "claude-opus-5-5", fast, &all), 74.4));
    assert!(close(
        cost(c, "claude-opus-5-5", Tier::parse("us"), &all),
        37.2 * 1.1
    ));
    assert_eq!(
        cost(c, "claude-opus-4-8", fast, &all),
        None,
        "no fast price listed"
    );
    // Haiku 5.5 over 100K prompt tokens: $0.50 + $2.50 + $0.625 + $1 + $0.05.
    assert!(close(
        cost(c, "claude-haiku-5-5", Tier::parse("long"), &all),
        4.675
    ));
    // A dated id is the same model.
    assert!(close(
        cost(c, "claude-sonnet-4-5-20250929", std, &all),
        28.05
    ));
    assert_eq!(
        cost(c, "claude-sonnet-4-5", Tier::parse("long"), &all),
        None
    );
    let searches = Counts {
        web_searches: 3,
        ..m(0, 0, 0, 0, 0)
    };
    assert!(close(cost(c, "claude-sonnet-5-5", std, &searches), 0.03));
    assert_eq!(cost(c, "claude-nova-9", std, &all), None);
    assert!(!known(c, "claude-nova-9"));
    assert!(known(c, "claude-opus-4-1-20250805"));
    let x = Provider::Codex;
    let codex = m(1_000_000, 1_000_000, 0, 0, 1_000_000);
    assert!(close(cost(x, "gpt-6.2-sol", std, &codex), 12.1));
    assert!(close(
        cost(x, "gpt-6.2-sol", Tier::parse("long"), &codex),
        19.2
    ));
    let write = Counts {
        write_other: 1,
        ..codex
    };
    assert_eq!(
        cost(x, "gpt-6.2-sol", std, &write),
        None,
        "a write of unknown duration"
    );
    assert_eq!(cost(x, "gpt-6.2-sol", fast, &codex), None);
    assert_eq!(cost(x, "unknown", std, &codex), None);
}

#[test]
fn reading_is_for_every_client_and_scanning_for_full_scope_outside_panes() {
    let history = Request::UsageHistory {
        offsets: Vec::new(),
        since: None,
        sessions: false,
    };
    let message = |req| ClientMsg::Request { id: 1, req };
    let read = crate::server::remote::access(&message(history.clone()));
    let scan = crate::server::remote::access(&message(Request::UsageScan));
    assert!(Scope::View.check(read).is_ok());
    assert_eq!(scan, Access::Command);
    assert!(Scope::View.check(scan).is_err());
    assert!(!history.refused_in_pane());
    assert!(Request::UsageScan.refused_in_pane());
    // The wire names the web client sends.
    let parsed: Request = serde_json::from_value(
        json!({"op": "usage_history", "offsets": [{"from_ms": 0, "minutes": 60}]}),
    )
    .unwrap();
    assert!(
        matches!(parsed, Request::UsageHistory { offsets, since: None, sessions: false } if offsets.len() == 1)
    );
    let parsed: Request = serde_json::from_value(json!({"op": "usage_scan"})).unwrap();
    assert!(matches!(parsed, Request::UsageScan));
}

#[test]
fn a_process_in_a_pane_may_read_but_not_scan() {
    let mut h = Harness::with_store("usage-history-pane");
    h.attach_as(7, true);
    h.server.usage_history_request(7, 1, Request::UsageScan);
    let replies = h.messages(0);
    let text = serde_json::to_string(&replies).unwrap();
    assert!(text.contains("refused inside a perch pane"), "{text}");
    assert!(!h.server.usage_scan_state().running);
    h.server.usage_history_request(
        7,
        2,
        Request::UsageHistory {
            offsets: Vec::new(),
            since: None,
            sessions: false,
        },
    );
    assert!(
        !h.server.usage_scan_state().running,
        "a read starts no scan"
    );
    // The control socket's agents get no history.
    let socket = h.server.request(Request::UsageScan);
    assert_eq!(socket["ok"], false);
    assert!(!h.server.usage_scan_state().running);
    let dir = h.dir.clone();
    drop(h);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn only_counts_models_and_times_are_stored() {
    let d = dir("private");
    let root = d.0.join("claude");
    claude_logs(&root);
    let path = store(&d.0);
    run_scan(&path, &[claude_account(&root)]).unwrap();
    let bytes = std::fs::read(&path).unwrap();
    let wal = std::fs::read(path.with_extension("sqlite-wal")).unwrap_or_default();
    for data in [bytes, wal] {
        let text = String::from_utf8_lossy(&data);
        assert!(!text.contains("made up"), "message text is never stored");
        assert!(!text.contains("p1"), "paths are never stored");
        assert!(!text.contains(root.to_str().unwrap()));
    }
}

#[test]
fn accounts_follow_the_presets_and_default_folders() {
    let d = dir("accounts");
    let one = d.0.join("one");
    std::fs::create_dir_all(&one).unwrap();
    let mut cfg = crate::config::Config::default();
    for (name, dir) in [("work", &one), ("work-fast", &one)] {
        cfg.presets.push(crate::config::Preset {
            name: name.into(),
            agent: Some("claude".into()),
            env: [("CLAUDE_CONFIG_DIR".to_string(), dir.display().to_string())].into(),
            ..Default::default()
        });
    }
    let found = accounts(&cfg);
    let work: Vec<&Account> = found
        .iter()
        .filter(|a| a.dir == one.canonicalize().unwrap())
        .collect();
    assert_eq!(work.len(), 1, "one account per folder");
    assert_eq!(work[0].label, "work, work-fast");
    assert_eq!(work[0].provider, Provider::Claude);
    assert_eq!(work[0].id.len(), 16);
    let _ = scan::Stats::default();
}

/// Read real logs, read-only, into a throwaway store and print the totals
/// per model: `PERCH_USAGE_STORE=<new file> PERCH_USAGE_CLAUDE=<dir>
/// PERCH_USAGE_CODEX=<dir> cargo test --release real_logs -- --ignored
/// --nocapture`. Run it twice on the same store to time a second scan.
#[test]
#[ignore]
fn real_logs() {
    let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let path = var("PERCH_USAGE_STORE").expect("PERCH_USAGE_STORE");
    Store::open(&path).unwrap();
    let mut accounts = Vec::new();
    if let Some(dir) = var("PERCH_USAGE_CLAUDE") {
        accounts.push(Account::new(Provider::Claude, dir, "claude".into()));
    }
    if let Some(dir) = var("PERCH_USAGE_CODEX") {
        accounts.push(Account::new(Provider::Codex, dir, "codex".into()));
    }
    let started = std::time::Instant::now();
    let stats = run_scan(&path, &accounts).unwrap();
    eprintln!("scan: {:?} in {:.2?}", stats, started.elapsed());
    for ((model, tier), c) in totals(&path) {
        eprintln!(
            "{model} {tier} input={} output={} write_5m={} write_1h={} write_other={} read={} web_searches={}",
            c.input, c.output, c.write_5m, c.write_1h, c.write_other, c.read, c.web_searches
        );
    }
    let reply = ledger::query(&path, &[], None, false, &[], &ScanState::default()).unwrap();
    let total: f64 = reply["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|r| r["cost_usd"].as_f64())
        .sum();
    let unknown = reply["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["cost_usd"].is_null())
        .count();
    eprintln!(
        "rows={} since={} cost_usd={total:.2} rows_without_cost={unknown} unpriced={}",
        reply["rows"].as_array().unwrap().len(),
        reply["since"],
        reply["unpriced_models"]
    );
}

const SESSION: &str = "5b7e0c1e-3f1a-4d52-9a0e-2b6c1d7f8a90";

/// One session's log as two environments hold it: the same file name.
fn session_log(root: &Path, extra: bool) {
    let mut lines = vec![claude(
        "m1",
        "r1",
        AT,
        "claude-opus-5-5",
        usage(10, 5, 100, 0, 1000),
    )];
    if extra {
        lines.push(claude(
            "m2",
            "r2",
            AT,
            "claude-opus-5-5",
            usage(1, 1, 0, 0, 0),
        ));
    }
    write(&root.join(format!("projects/p/{SESSION}.jsonl")), &lines);
}

fn session_reply(path: &Path, account: &Account) -> Value {
    ledger::query(
        path,
        &[],
        None,
        true,
        std::slice::from_ref(&account.id),
        &ScanState::default(),
    )
    .unwrap()
}

#[test]
fn a_session_has_the_same_id_in_every_environment() {
    let (a, b) = (dir("sess-a"), dir("sess-b"));
    let (ra, rb) = (a.0.join("claude"), b.0.join("elsewhere/.claude"));
    session_log(&ra, false);
    session_log(&rb, true);
    let (pa, pb) = (store(&a.0), store(&b.0));
    let (aa, ab) = (claude_account(&ra), claude_account(&rb));
    run_scan(&pa, std::slice::from_ref(&aa)).unwrap();
    run_scan(&pb, std::slice::from_ref(&ab)).unwrap();
    let (ra, rb) = (session_reply(&pa, &aa), session_reply(&pb, &ab));
    assert_eq!(ra["sessions_known"], true);
    // Another folder and another account id, one session id.
    assert_ne!(aa.id, ab.id);
    assert_eq!(ra["sessions"][0]["session"], rb["sessions"][0]["session"]);
    assert_eq!(ra["sessions"][0]["session"].as_str().unwrap().len(), 16);
    // The session rows hold what the ledger rows hold.
    assert_eq!(ra["sessions"][0]["input"], ra["rows"][0]["input"]);
    assert_eq!(rb["sessions"][0]["input"], rb["rows"][0]["input"]);
    assert_eq!(rb["sessions"][0]["input"], 11);
    // Not asked for: no split.
    let plain = ledger::query(&pa, &[], None, false, &[], &ScanState::default()).unwrap();
    assert_eq!(plain["sessions"], json!([]));
    assert_eq!(plain["sessions_known"], false);
    // No path or file name is in the reply.
    let text = ra.to_string();
    assert!(
        !text.contains(SESSION) && !text.contains("projects"),
        "{text}"
    );
}

#[test]
fn session_ids_come_from_file_names_only() {
    let id = |p: Provider, path: &str| scan::session_of(p, Path::new(path));
    let claude = |path: &str| id(Provider::Claude, path);
    assert_eq!(
        claude(&format!("/r/projects/x/{SESSION}.jsonl")),
        claude(&format!("/other/p/{SESSION}.jsonl"))
    );
    assert_eq!(
        claude(&format!("/r/projects/x/{SESSION}/subagents/agent-1.jsonl")),
        claude(&format!("/r/projects/x/{SESSION}.jsonl"))
    );
    assert_ne!(claude("/r/p/a.jsonl"), claude("/r/p/b.jsonl"));
    let codex = |path: &str| id(Provider::Codex, path);
    assert_eq!(
        codex(&format!(
            "/c/sessions/2026/12/01/rollout-2026-12-01T10-00-00-{SESSION}.jsonl"
        )),
        codex(&format!(
            "/c/archived_sessions/rollout-2026-12-02T08-00-00-{SESSION}.jsonl"
        )),
    );
    // The provider is part of the id.
    assert_ne!(
        claude(&format!("/r/p/{SESSION}.jsonl")),
        codex(&format!("/c/rollout-x-{SESSION}.jsonl"))
    );
}

#[test]
fn tokens_counted_before_sessions_were_kept_are_attributed_by_a_second_read() {
    let d = dir("sess-backfill");
    let root = d.0.join("claude");
    session_log(&root, true);
    let path = store(&d.0);
    let account = claude_account(&root);
    run_scan(&path, std::slice::from_ref(&account)).unwrap();
    let before = totals(&path);
    // The store as an earlier perch left it: counted, with no session.
    let db = Connection::open(&path).unwrap();
    db.execute_batch("DROP TABLE usage_sessions; ALTER TABLE usage_seen DROP COLUMN sess;")
        .unwrap();
    drop(db);
    Store::open(&path).unwrap();
    let reply = session_reply(&path, &account);
    assert_eq!(reply["sessions"], json!([]));
    let stats = run_scan(&path, std::slice::from_ref(&account)).unwrap();
    assert_eq!(stats.added, 0, "nothing is counted twice");
    assert_eq!(totals(&path), before);
    let reply = session_reply(&path, &account);
    assert_eq!(reply["sessions"][0]["input"], 11);
    // And a further read changes neither.
    let db = Connection::open(&path).unwrap();
    db.execute("DELETE FROM usage_files", []).unwrap();
    drop(db);
    run_scan(&path, std::slice::from_ref(&account)).unwrap();
    assert_eq!(totals(&path), before);
    assert_eq!(session_reply(&path, &account)["sessions"][0]["input"], 11);
}
