//! Model and reasoning effort per thread (#77): both reach Claude's argv and
//! Codex's turns, a switch takes effect on the next turn, and only a client
//! outside every pane with full scope may switch.

use std::time::{Duration, Instant};

use serde_json::Value;

use super::agent_panes::tests::Harness;
use super::remote::access;
use crate::auth::Scope;
use crate::proto::{AgentDecision, AgentState, Area, ClientMsg, Command};

fn log(h: &Harness, key: &str) -> Vec<Value> {
    std::fs::read_to_string(h.dir.join("fake.log"))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|v| v.get(key).is_some())
        .collect()
}

fn argvs(h: &Harness) -> Vec<Vec<String>> {
    log(h, "argv")
        .into_iter()
        .map(|v| serde_json::from_value(v["argv"].clone()).unwrap())
        .collect()
}

fn wait_argvs(h: &Harness, n: usize) -> Vec<String> {
    let deadline = Instant::now() + Duration::from_secs(10);
    while argvs(h).len() < n {
        assert!(Instant::now() < deadline, "no start number {n}");
        std::thread::sleep(Duration::from_millis(20));
    }
    argvs(h).pop().unwrap()
}

fn flag(argv: &[String], flag: &str) -> Option<String> {
    let i = argv.iter().position(|a| a == flag)?;
    argv.get(i + 1).cloned()
}

fn set_model(pane: u32, model: Option<&str>, effort: Option<&str>) -> Command {
    Command::AgentSetModel {
        pane,
        model: model.map(String::from),
        effort: effort.map(String::from),
    }
}

fn new_claude(h: &Harness, model: Option<&str>, effort: Option<&str>) -> Command {
    Command::NewAgent {
        provider: None,
        preset: Some("fake-agent".into()),
        cwd: Some(h.dir.clone()),
        cwd_from: None,
        model: model.map(String::from),
        effort: effort.map(String::from),
        prompt: None,
        area: Area {
            width: 80,
            height: 24,
        },
        permission_mode: None,
        confirm_bypass: false,
        continue_from: None,
        chat: None,
        attachments: Vec::new(),
        model_route: None,
    }
}

fn session(h: &Harness, pane: u32) -> Option<String> {
    h.server.panes[&pane].agent.as_ref()?.session_id.clone()
}

#[test]
fn a_new_claude_agent_starts_with_the_picked_model_and_effort() {
    let mut h = Harness::new("model-new");
    h.attach(8);
    h.server
        .command(8, new_claude(&h, Some("opus"), Some("high")))
        .unwrap();
    let pane = *h.server.panes.keys().max().unwrap();
    h.pump("init", |s| {
        s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
    });
    let argv = wait_argvs(&h, 1);
    assert_eq!(flag(&argv, "--model").as_deref(), Some("opus"));
    assert_eq!(flag(&argv, "--effort").as_deref(), Some("high"));
    let meta = h.server.panes[&pane].agent.as_ref().unwrap().meta();
    assert_eq!(meta.effort.as_deref(), Some("high"));
    assert_eq!(meta.picked_model.as_deref(), Some("opus"));
}

#[test]
fn switching_an_idle_claude_agent_restarts_it_resuming_its_session() {
    let mut h = Harness::new("model-switch-idle");
    h.attach(8);
    let pane = h.new_agent();
    h.pump("init", |s| {
        s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
    });
    let first = wait_argvs(&h, 1);
    assert_eq!(flag(&first, "--effort"), None, "the default sends no flag");
    let session = session(&h, pane).unwrap();

    h.server
        .command(8, set_model(pane, Some("sonnet"), Some("max")))
        .unwrap();
    let argv = wait_argvs(&h, 2);
    assert_eq!(flag(&argv, "--model").as_deref(), Some("sonnet"));
    assert_eq!(flag(&argv, "--effort").as_deref(), Some("max"));
    assert!(argv.contains(&format!("--resume={session}")), "{argv:?}");
    let marks: Vec<Value> = h
        .events(pane)
        .into_iter()
        .filter(|e| e["kind"] == "model")
        .collect();
    assert_eq!(marks.len(), 1);
    assert_eq!(marks[0]["to"], "sonnet");
    assert_eq!(marks[0]["effort"], "max");

    // The same choice again changes nothing.
    h.server
        .command(8, set_model(pane, Some("sonnet"), Some("max")))
        .unwrap();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(argvs(&h).len(), 2);
}

#[test]
fn switching_a_busy_claude_agent_waits_for_the_turn_to_end() {
    let mut h = Harness::new("model-switch-busy");
    h.attach(8);
    let pane = h.new_agent();
    h.pump("init", |s| {
        s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
    });
    h.server.agent_prompt(pane, "touch mid.txt").unwrap();
    h.pump("permission", |s| {
        !s.panes[&pane].agent.as_ref().unwrap().pending.is_empty()
    });
    h.server
        .command(8, set_model(pane, Some("haiku"), Some("low")))
        .unwrap();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(argvs(&h).len(), 1, "the turn is not cut short");
    let agent = h.server.panes[&pane].agent.as_ref().unwrap();
    let request = agent.pending[0].meta.request_id.clone();
    let generation = agent.generation;
    h.server
        .agent_answer(pane, &request, None, AgentDecision::Allow, None, None)
        .unwrap();
    h.pump("restart after the turn", |s| {
        s.panes[&pane].agent.as_ref().unwrap().generation > generation
    });
    let argv = wait_argvs(&h, 2);
    assert_eq!(flag(&argv, "--model").as_deref(), Some("haiku"));
    assert_eq!(flag(&argv, "--effort").as_deref(), Some("low"));
}

/// The pid of the fake's detached `sleep`, once it is logged.
fn background_pid(h: &Harness) -> u32 {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(pid) = log(h, "background_pid").pop() {
            return pid["background_pid"].as_u64().unwrap() as u32;
        }
        assert!(Instant::now() < deadline, "no background command");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Whether `pid` still runs (an exited one waiting to be reaped does not).
fn alive(pid: u32) -> bool {
    super::reaper::proc_stat(pid).is_some_and(|(state, ..)| state != 'Z')
}

#[test]
fn switching_waits_for_the_agents_background_tasks() {
    let mut h = Harness::new("model-switch-background");
    h.attach(8);
    let pane = h.new_agent();
    h.pump("init", |s| {
        s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
    });
    h.server.agent_prompt(pane, "background 30").unwrap();
    h.pump("a background task", |s| {
        let agent = s.panes[&pane].agent.as_ref().unwrap();
        agent.background_tasks == 1 && !agent.busy
    });
    let sleep = background_pid(&h);
    let generation = h.server.panes[&pane].agent.as_ref().unwrap().generation;
    h.server
        .command(8, set_model(pane, Some("haiku"), Some("low")))
        .unwrap();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(argvs(&h).len(), 1, "the background task keeps its agent");
    assert!(alive(sleep), "the background command runs on");
    assert!(
        h.events(pane)
            .iter()
            .any(|e| e["kind"] == "notice" && e["text"].as_str().unwrap().contains("background")),
        "the wait is announced"
    );

    // Claude's turn on the task's notification ends with none left.
    h.server.agent_prompt(pane, "background done").unwrap();
    h.pump("restart after the background task", |s| {
        s.panes[&pane].agent.as_ref().unwrap().generation > generation
    });
    let argv = wait_argvs(&h, 2);
    assert_eq!(flag(&argv, "--model").as_deref(), Some("haiku"));
    assert_eq!(flag(&argv, "--effort").as_deref(), Some("low"));
    unsafe { libc::kill(sleep as libc::pid_t, libc::SIGKILL) };
}

#[test]
fn stopping_an_agent_stops_its_detached_background_commands() {
    let mut h = Harness::new("model-background-orphan");
    h.attach(8);
    let pane = h.new_agent();
    h.pump("init", |s| {
        s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
    });
    h.server.agent_prompt(pane, "background 30").unwrap();
    h.pump("a background task", |s| {
        s.panes[&pane].agent.as_ref().unwrap().background_tasks == 1
    });
    let sleep = background_pid(&h);
    assert!(alive(sleep));
    h.server
        .panes
        .get_mut(&pane)
        .unwrap()
        .agent
        .as_mut()
        .unwrap()
        .kill();
    let deadline = Instant::now() + Duration::from_secs(5);
    while alive(sleep) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    let orphaned = alive(sleep);
    if orphaned {
        unsafe { libc::kill(sleep as libc::pid_t, libc::SIGKILL) };
    }
    assert!(!orphaned, "the background command outlived its agent");
}

#[test]
fn model_and_effort_survive_a_daemon_restart() {
    let mut h = Harness::with_store("model-restart");
    h.attach(8);
    let pane = h.new_agent();
    h.pump("init", |s| {
        s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
    });
    h.server
        .command(8, set_model(pane, Some("haiku"), Some("low")))
        .unwrap();
    wait_argvs(&h, 2);

    let mut h = h.restart();
    let (&pane, p) = h.server.panes.iter().next().expect("agent pane restored");
    let meta = p.agent.as_ref().unwrap().meta();
    assert_eq!(meta.picked_model.as_deref(), Some("haiku"));
    assert_eq!(meta.effort.as_deref(), Some("low"));
    h.server.agent_prompt(pane, "hi").unwrap();
    let argv = wait_argvs(&h, 3);
    assert_eq!(flag(&argv, "--model").as_deref(), Some("haiku"));
    assert_eq!(flag(&argv, "--effort").as_deref(), Some("low"));
}

#[test]
fn codex_takes_the_model_and_effort_with_the_next_turn() {
    let mut h = Harness::new("model-codex");
    h.attach(8);
    let pane = h.new_codex(Some("hello"));
    h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
    h.server
        .command(8, set_model(pane, Some("gpt-5.5"), Some("xhigh")))
        .unwrap();
    h.server.agent_prompt(pane, "again").unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let turn = loop {
        let turns: Vec<Value> = log(&h, "request")
            .into_iter()
            .filter(|v| v["request"] == "turn/start")
            .collect();
        if turns.len() >= 2 {
            break turns[1].clone();
        }
        assert!(Instant::now() < deadline, "no second turn");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(turn["params"]["model"], "gpt-5.5");
    assert_eq!(turn["params"]["effort"], "xhigh");
    assert_eq!(argvs(&h).len(), 1, "Codex is not restarted");
    assert!(log(&h, "schema_error").is_empty());
}

#[test]
fn unknown_efforts_and_odd_models_are_refused() {
    let mut h = Harness::new("model-refused");
    h.attach(8);
    let pane = h.new_agent();
    h.pump("init", |s| {
        s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
    });
    for (model, effort) in [
        (None, Some("minimal")),
        (None, Some("high --dangerously-skip-permissions")),
        (Some("--settings=x"), None),
        (Some("a b"), None),
        (Some("--dangerously-skip-permissions"), None),
        (Some("-x"), None),
    ] {
        assert!(h.server.command(8, set_model(pane, model, effort)).is_err());
    }
    assert!(
        h.server
            .command(8, new_claude(&h, None, Some("turbo")))
            .is_err()
    );
    let codex = h.new_codex(None);
    assert!(
        h.server
            .command(8, set_model(codex, None, Some("max")))
            .is_err()
    );
    std::thread::sleep(Duration::from_millis(200));
    let meta = h.server.panes[&pane].agent.as_ref().unwrap().meta();
    assert_eq!(meta.effort, None);
    assert_eq!(
        argvs(&h)
            .iter()
            .filter(|a| a.contains(&"-p".to_string()))
            .count(),
        1
    );
}

#[test]
fn panes_and_view_devices_cannot_switch_models() {
    let mut h = Harness::new("model-in-pane");
    let pane = h.new_agent();
    h.pump("init", |s| {
        s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
    });
    h.attach_as(7, true);
    let refused = h
        .server
        .command(7, set_model(pane, Some("opus"), Some("max")))
        .unwrap_err();
    assert!(refused.contains("inside a perch pane"), "{refused}");
    assert_eq!(
        h.server.panes[&pane].agent.as_ref().unwrap().meta().effort,
        None
    );

    let message = ClientMsg::Cmd {
        id: 1,
        command: set_model(1, Some("opus"), None),
    };
    assert!(Scope::View.check(access(&message)).is_err());
    assert!(Scope::Full.check(access(&message)).is_ok());
}

fn catalog(h: &mut Harness, preset: &str) -> Value {
    let reply = h.server.request(crate::proto::Request::Presets);
    reply["presets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == preset)
        .unwrap_or_else(|| panic!("no preset {preset} in {reply}"))
        .clone()
}

#[test]
fn pickers_get_claudes_own_model_names_once_it_reported_them() {
    let mut h = Harness::new("model-names-claude");
    h.attach(8);
    // Nothing reported yet: the fallback table, marked as such.
    let before = catalog(&mut h, "fake-agent");
    assert_eq!(before["catalog"]["source"], "fallback");
    assert_eq!(before["catalog"]["models"][1]["name"], "Opus 5.5");
    h.server
        .command(8, new_claude(&h, Some("opus"), None))
        .unwrap();
    let pane = *h.server.panes.keys().max().unwrap();
    h.pump("models", |s| {
        s.panes[&pane]
            .agent
            .as_ref()
            .unwrap()
            .reported_models
            .is_some()
    });
    // The alias picked, named with the version Claude reported for it (the
    // fallback table would say only "Opus").
    let meta = h.server.panes[&pane].agent.as_ref().unwrap().meta();
    assert_eq!(meta.model_name.as_deref(), Some("Opus 5.5"));
    assert_eq!(meta.preset.as_deref(), Some("fake-agent"));
    // The report outlives the pane.
    h.server.command(8, Command::Close { pane }).unwrap();
    let after = catalog(&mut h, "fake-agent");
    assert_eq!(after["catalog"]["source"], "reported");
    let models = after["catalog"]["models"].as_array().unwrap();
    let ids: Vec<_> = models.iter().map(|m| m["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["opus", "sonnet", "haiku", "claude-opus-5"]);
    assert_eq!(models[0]["name"], "Opus 5.5");
    assert_eq!(models[0]["resolved"], "claude-opus-5-5");
    assert_eq!(models[0]["default"], true);
    assert_eq!(
        models[2]["efforts"],
        serde_json::json!(["low", "medium", "high"])
    );
    assert_eq!(models[3]["more"], true);
}

#[test]
fn pickers_learn_which_agent_clis_are_installed() {
    let h = Harness::new("model-names-installed");
    let missing = h.dir.join("no-such-cli").display().to_string();
    let mut h = h.restart_with(|cfg| {
        let codex = cfg
            .presets
            .iter_mut()
            .find(|p| p.name == "fake-codex")
            .unwrap();
        codex.command = vec![missing];
    });
    assert_eq!(catalog(&mut h, "fake-agent")["installed"], true);
    assert_eq!(catalog(&mut h, "fake-codex")["installed"], false);
}

#[test]
fn reported_models_survive_a_restart() {
    let mut h = Harness::with_store("model-names-restart");
    h.attach(8);
    h.server.command(8, new_claude(&h, None, None)).unwrap();
    let pane = *h.server.panes.keys().max().unwrap();
    h.pump("models", |s| {
        s.panes[&pane]
            .agent
            .as_ref()
            .unwrap()
            .reported_models
            .is_some()
    });
    let mut h = h.restart();
    h.attach(8);
    // A fresh daemon names the account's default before any agent runs.
    let entry = catalog(&mut h, "fake-agent");
    assert_eq!(entry["catalog"]["source"], "reported");
    assert_eq!(entry["catalog"]["models"][0]["name"], "Opus 5.5");
    assert_eq!(entry["catalog"]["models"][0]["default"], true);
}

#[test]
fn codex_lists_its_visible_models() {
    let mut h = Harness::new("model-names-codex");
    h.attach(8);
    let pane = h.new_codex(Some("hello"));
    h.pump("models", |s| {
        s.panes[&pane]
            .agent
            .as_ref()
            .unwrap()
            .reported_models
            .is_some()
    });
    let entry = catalog(&mut h, "fake-codex");
    let models = entry["catalog"]["models"].as_array().unwrap();
    assert_eq!(models.len(), 1);
    assert_eq!(models[0]["name"], "GPT-6.2-Sol");
    assert_eq!(models[0]["efforts"], serde_json::json!(["low", "high"]));
    let meta = h.server.panes[&pane].agent.as_ref().unwrap().meta();
    assert_eq!(meta.model_name, None, "the fake reports no running model");
}

#[test]
fn codex_models_arrive_before_any_codex_agent_has_run() {
    let mut h = Harness::new("model-probe-codex");
    h.attach(8);
    assert_eq!(
        catalog(&mut h, "fake-codex")["catalog"]["source"],
        "fallback"
    );
    // Asking for the presets starts the read; no agent pane is involved.
    h.server.request(crate::proto::Request::Presets);
    h.pump("codex models", |s| {
        s.model_reports.contains_key("fake-codex")
    });
    assert!(h.server.panes.values().all(|p| p.agent.is_none()));
    let entry = catalog(&mut h, "fake-codex");
    assert_eq!(entry["catalog"]["source"], "reported");
    assert_eq!(entry["catalog"]["models"][0]["name"], "GPT-6.2-Sol");
    assert_eq!(
        entry["catalog"]["models"][0]["efforts"],
        serde_json::json!(["low", "high"])
    );
}

#[test]
fn a_provider_colour_is_checked_and_reaches_the_picker() {
    let mut h = Harness::new("model-colour");
    let set = |h: &mut Harness, color: &str| {
        h.server.request(crate::proto::Request::ProviderSet {
            preset: "fake-agent".into(),
            change: crate::proto::ProviderChange {
                color: Some(color.into()),
                ..Default::default()
            },
        })
    };
    assert_eq!(set(&mut h, "#3b82f6")["ok"], true);
    assert_eq!(catalog(&mut h, "fake-agent")["color"], "#3b82f6");
    for bad in ["red", "#12345", "#1234567", "url(x)", "#zzzzzz"] {
        assert_eq!(set(&mut h, bad)["ok"], false, "{bad}");
    }
    assert_eq!(set(&mut h, "")["ok"], true);
    assert!(catalog(&mut h, "fake-agent")["color"].is_null());
}
