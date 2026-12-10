//! Scratch folders (#113) against the fake agents: the variable for every
//! agent kind, where ACP writes may go, and when the folder goes away.

use std::os::unix::fs::{MetadataExt, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde_json::Value;

use super::PaneId;
use super::agent_panes::tests::{Harness, scratch};
use crate::proto::{AgentState, ThreadAction};

fn log(dir: &Path) -> Vec<Value> {
    std::fs::read_to_string(dir.join("fake.log"))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}

/// `PERCH_SCRATCH` as each started process saw it.
fn seen(dir: &Path) -> Vec<String> {
    log(dir)
        .iter()
        .filter_map(|e| e["env"]["PERCH_SCRATCH"].as_str().map(String::from))
        .collect()
}

fn notes(dir: &Path) -> usize {
    log(dir)
        .iter()
        .filter(|e| e["scratch_note"] == true)
        .count()
}

fn folder(h: &Harness, pane: PaneId) -> PathBuf {
    let agent = h.server.panes[&pane].agent.as_deref().unwrap();
    h.server.scratch_root.join(&agent.id)
}

fn texts(h: &Harness, pane: PaneId) -> Vec<String> {
    h.events(pane)
        .into_iter()
        .filter(|e| e["kind"] == "text")
        .filter_map(|e| e["text"].as_str().map(String::from))
        .collect()
}

/// One ACP turn.
fn say(h: &mut Harness, pane: PaneId, prompt: &str) -> String {
    let before = texts(h, pane).len();
    h.server.agent_prompt(pane, prompt).unwrap();
    h.pump("the reply", |s| {
        let agent = s.panes[&pane].agent.as_deref().unwrap();
        !agent.busy && s.panes[&pane].state == AgentState::Done
    });
    texts(h, pane)[before..].join("\n")
}

fn acp(name: &str) -> (Harness, PaneId) {
    let mut h = Harness::new(name);
    let pane = h.new_acp(None);
    h.pump("the session", |s| {
        s.panes[&pane].agent.as_ref().unwrap().acp_ready()
    });
    (h, pane)
}

#[test]
fn every_agent_kind_finds_its_own_private_folder_in_the_environment() {
    let mut h = Harness::new("scratch-env");
    let panes = [h.new_agent(), h.new_codex(None), h.new_acp(None)];
    let dir = h.dir.clone();
    h.pump("the three starts", |_| seen(&dir).len() == 3);
    let mut want: Vec<String> = panes
        .iter()
        .map(|&p| folder(&h, p).display().to_string())
        .collect();
    let mut got = seen(&h.dir);
    want.sort();
    got.sort();
    assert_eq!(got, want);
    for path in &got {
        let meta = std::fs::metadata(path).unwrap();
        assert!(meta.is_dir());
        assert_eq!(meta.mode() & 0o777, 0o700, "{path}");
        // Under perch's folder for this environment, named by the thread.
        assert_eq!(
            Path::new(path).parent(),
            Some(h.server.scratch_root.as_path())
        );
        assert!(!Path::new(path).starts_with(&h.dir), "not in the project");
    }
    assert_eq!(
        std::fs::metadata(&h.server.scratch_root).unwrap().mode() & 0o777,
        0o700
    );
}

#[test]
fn a_preset_cannot_point_a_thread_at_another_folder() {
    let mut h = Harness::new("scratch-preset");
    h.server
        .cfg
        .presets
        .iter_mut()
        .find(|p| p.name == "fake-agent")
        .unwrap()
        .env
        .insert("PERCH_SCRATCH".into(), "/etc".into());
    let pane = h.new_agent();
    let dir = h.dir.clone();
    h.pump("the start", |_| !seen(&dir).is_empty());
    assert_eq!(seen(&h.dir), [folder(&h, pane).display().to_string()]);
}

#[test]
fn the_first_prompt_after_a_start_says_where_the_folder_is() {
    let mut h = Harness::new("scratch-note");
    let claude = h.new_agent();
    let codex = h.new_codex(None);
    let acp = h.new_acp(None);
    h.pump("the acp session", |s| {
        s.panes[&acp].agent.as_ref().unwrap().acp_ready()
    });
    for pane in [claude, codex, acp] {
        h.server.agent_prompt(pane, "hello").unwrap();
        h.pump("the turn", |s| {
            let a = s.panes[&pane].agent.as_deref().unwrap();
            !a.busy && s.panes[&pane].state == AgentState::Done
        });
    }
    assert_eq!(notes(&h.dir), 3);
    for pane in [claude, codex, acp] {
        h.server.agent_prompt(pane, "again").unwrap();
        h.pump("the turn", |s| {
            let a = s.panes[&pane].agent.as_deref().unwrap();
            !a.busy && s.panes[&pane].state == AgentState::Done
        });
    }
    assert_eq!(notes(&h.dir), 3, "once, not with every prompt");
    // The prompt itself is what the person wrote.
    let prompts: Vec<_> = log(&h.dir)
        .iter()
        .filter_map(|e| e["prompt"].as_str().map(String::from))
        .collect();
    assert!(
        prompts.iter().all(|p| p == "hello" || p == "again"),
        "{prompts:?}"
    );
}

#[test]
fn acp_writes_go_to_its_own_scratch_folder_and_nowhere_next_to_it() {
    let (mut h, pane) = acp("scratch-acp-write");
    h.server.agent_set_mode(pane, "acceptEdits", false).unwrap();
    let own = folder(&h, pane);
    let own_file = own.join("note.txt");

    // Accept edits takes an edit there without asking.
    say(&mut h, pane, &format!("write {}", own_file.display()));
    assert_eq!(std::fs::read_to_string(&own_file).unwrap(), "hi\n");
    assert!(
        h.events(pane).iter().all(|e| e["kind"] != "permission"),
        "no inbox item for an edit in the scratch folder"
    );
    // Reading it back works too.
    assert_eq!(
        say(&mut h, pane, &format!("read {}", own_file.display())),
        "read: hi"
    );

    // Next to it: the folder above, and another thread's folder.
    let root = h.server.scratch_root.clone();
    let sibling = root.join("othertask");
    std::fs::create_dir_all(&sibling).unwrap();
    std::fs::write(sibling.join("theirs.txt"), "secret").unwrap();
    for target in [
        root.join("next-to-it.txt"),
        sibling.join("new.txt"),
        sibling.join("theirs.txt"),
        // The thread's id with something after it is another folder.
        PathBuf::from(format!("{}x/f.txt", own.display())),
    ] {
        let reply = say(&mut h, pane, &format!("escape {}", target.display()));
        assert!(reply.starts_with("refused:"), "{target:?}: {reply}");
        assert!(
            !target.exists() || target.ends_with("theirs.txt"),
            "{target:?}"
        );
    }
    assert_eq!(
        std::fs::read_to_string(sibling.join("theirs.txt")).unwrap(),
        "secret"
    );
    let reply = say(
        &mut h,
        pane,
        &format!("read {}", sibling.join("theirs.txt").display()),
    );
    assert!(
        reply.starts_with("refused:") && !reply.contains("secret"),
        "{reply}"
    );
    // Not an auto-accepted edit either: it waits for the person.
    h.server
        .agent_prompt(
            pane,
            &format!("write {}", sibling.join("asks.txt").display()),
        )
        .unwrap();
    h.pump("the request", |s| {
        !s.panes[&pane].agent.as_ref().unwrap().pending.is_empty()
    });
    assert!(!sibling.join("asks.txt").exists());
}

#[test]
fn a_link_in_or_instead_of_the_scratch_folder_leads_nowhere() {
    let (mut h, pane) = acp("scratch-acp-links");
    h.server.agent_set_mode(pane, "acceptEdits", false).unwrap();
    let own = folder(&h, pane);
    let outside = scratch("scratch-outside");
    std::fs::write(outside.join("target.txt"), "TOPSECRET").unwrap();

    // A link inside it to a folder and to a file elsewhere.
    symlink(&outside, own.join("out")).unwrap();
    symlink(outside.join("target.txt"), own.join("file")).unwrap();
    for target in [own.join("out/new.txt"), own.join("file")] {
        let reply = say(&mut h, pane, &format!("escape {}", target.display()));
        assert!(
            reply.starts_with("refused:") && reply.contains("outside"),
            "{reply}"
        );
        assert_eq!(
            std::fs::read_to_string(outside.join("target.txt")).unwrap(),
            "TOPSECRET"
        );
        assert!(!outside.join("new.txt").exists());
    }
    let reply = say(
        &mut h,
        pane,
        &format!("read {}", own.join("file").display()),
    );
    assert!(
        reply.starts_with("refused:") && !reply.contains("TOPSECRET"),
        "{reply}"
    );

    // The folder itself swapped for a link.
    std::fs::remove_dir_all(&own).unwrap();
    symlink(&outside, &own).unwrap();
    let target = own.join("swapped.txt");
    let reply = say(&mut h, pane, &format!("escape {}", target.display()));
    assert!(
        reply.starts_with("refused:") && reply.contains("outside"),
        "{reply}"
    );
    assert!(!outside.join("swapped.txt").exists());
}

#[test]
fn a_full_scratch_area_refuses_writes_and_says_so() {
    let mut h = Harness::new("scratch-cap");
    h.server.cfg.scratch.max_mb = 1;
    let pane = h.new_acp(None);
    h.pump("the session", |s| {
        s.panes[&pane].agent.as_ref().unwrap().acp_ready()
    });
    h.server.agent_set_mode(pane, "acceptEdits", false).unwrap();
    let own = folder(&h, pane);
    // Another thread's files count: the cap is for all of them.
    let other = h.server.scratch_root.join("othertask");
    std::fs::create_dir_all(&other).unwrap();
    std::fs::write(other.join("big"), vec![0u8; 1 << 20]).unwrap();
    let file = own.join("a.txt");
    say(&mut h, pane, &format!("write {}", file.display()));
    assert!(!file.exists(), "a write past the cap went through");
    let said = h.events(pane);
    assert!(
        said.iter().any(|e| e["kind"] == "notice"
            && e["text"]
                .as_str()
                .unwrap()
                .contains("Scratch space is full")
            && e["text"].as_str().unwrap().contains("max_mb")),
        "{said:?}"
    );
    // Room again: it goes through.
    std::fs::remove_file(other.join("big")).unwrap();
    say(&mut h, pane, &format!("write {}", file.display()));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "hi\n");
}

#[test]
fn a_full_area_is_said_once_to_the_threads_that_use_it() {
    let mut h = Harness::new("scratch-full-notice");
    h.server.cfg.scratch.max_mb = 1;
    let pane = h.new_agent();
    let idle = h.new_agent();
    std::fs::write(folder(&h, pane).join("big"), vec![0u8; 1 << 20]).unwrap();
    let full = |h: &Harness, pane| {
        h.events(pane)
            .iter()
            .filter(|e| {
                e["text"]
                    .as_str()
                    .is_some_and(|t| t.contains("Scratch space is full"))
            })
            .count()
    };
    h.server.scratch_sweep_now(SystemTime::now());
    h.server.scratch_sweep_now(SystemTime::now());
    assert_eq!(full(&h, pane), 1);
    assert_eq!(
        full(&h, idle),
        0,
        "a thread with nothing in it is not nagged"
    );
    let listed = h.server.scratch_list(pane);
    assert_eq!(listed["full"], true);
    assert_eq!(listed["max_bytes"], 1 << 20);
    assert_eq!(listed["files"][0]["path"], "big");
    assert_eq!(listed["files"][0]["bytes"], 1 << 20);
}

#[test]
fn purging_a_thread_removes_its_scratch_files_and_only_its_own() {
    let mut h = Harness::new("scratch-purge");
    let (a, b) = (h.new_agent(), h.new_agent());
    for pane in [a, b] {
        std::fs::write(folder(&h, pane).join("f.txt"), "x").unwrap();
    }
    h.server.agents_purge(Some(a)).unwrap();
    let left = |h: &Harness, p| std::fs::read_dir(folder(h, p)).map(|d| d.count());
    assert_eq!(left(&h, a).unwrap(), 0, "its files are gone");
    assert!(folder(&h, a).is_dir(), "the thread still has its folder");
    assert_eq!(left(&h, b).unwrap(), 1, "another thread's stay");
    h.server.agents_purge(None).unwrap();
    assert_eq!(left(&h, b).unwrap(), 0);
}

#[test]
fn archiving_a_thread_removes_its_scratch_files() {
    let mut h = Harness::with_store("scratch-archive");
    let pane = h.new_agent();
    h.server.agent_prompt(pane, "hello").unwrap();
    h.pump("the turn", |s| {
        !s.panes[&pane].agent.as_deref().unwrap().busy
    });
    let own = folder(&h, pane);
    std::fs::write(own.join("f.txt"), "x").unwrap();
    let id = h.server.panes[&pane].agent.as_deref().unwrap().id.clone();
    h.server
        .thread_action(pane, &id, ThreadAction::Settle)
        .unwrap();
    assert!(own.join("f.txt").exists(), "settling keeps it");
    h.server
        .thread_action(pane, &id, ThreadAction::Archive)
        .unwrap();
    assert!(!own.exists());
    // Restored, the next prompt makes a new one.
    h.server
        .thread_action(pane, &id, ThreadAction::Restore)
        .unwrap();
    h.server.agent_prompt(pane, "again").unwrap();
    h.pump("the turn", |s| {
        !s.panes[&pane].agent.as_deref().unwrap().busy
    });
    assert!(own.is_dir());
}

#[test]
fn old_scratch_folders_go_by_age_and_not_while_the_thread_works() {
    let mut h = Harness::new("scratch-age");
    h.server.cfg.scratch.keep_days = 30;
    let (old, working) = (h.new_agent(), h.new_agent());
    for pane in [old, working] {
        std::fs::write(folder(&h, pane).join("f.txt"), "x").unwrap();
    }
    h.server
        .panes
        .get_mut(&working)
        .unwrap()
        .agent
        .as_deref_mut()
        .unwrap()
        .busy = true;
    let later = SystemTime::now() + Duration::from_secs(31 * 86_400);
    h.server
        .scratch_sweep_now(SystemTime::now() + Duration::from_secs(29 * 86_400));
    assert!(folder(&h, old).exists(), "29 days is not 30");
    h.server.scratch_sweep_now(later);
    assert!(!folder(&h, old).exists());
    assert!(folder(&h, working).exists());
    h.server
        .panes
        .get_mut(&working)
        .unwrap()
        .agent
        .as_deref_mut()
        .unwrap()
        .busy = false;
    h.server.cfg.scratch.keep_days = 0;
    h.server.scratch_sweep_now(later);
    assert!(folder(&h, working).exists(), "0 days keeps everything");
}

#[test]
fn scratch_list_names_the_files_of_one_thread() {
    let mut h = Harness::new("scratch-list");
    let (a, b) = (h.new_agent(), h.new_agent());
    std::fs::create_dir(folder(&h, a).join("sub")).unwrap();
    std::fs::write(folder(&h, a).join("sub/x.png"), "12345").unwrap();
    std::fs::write(folder(&h, b).join("other.txt"), "x").unwrap();
    let listed = h.server.scratch_list(a);
    assert_eq!(listed["ok"], true);
    let files: Vec<_> = listed["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].as_str().unwrap())
        .collect();
    assert_eq!(files, ["sub/x.png"]);
    assert_eq!(listed["keep_days"], 30);
    assert_eq!(h.server.scratch_list(9999)["ok"], false);
}

fn deleted(h: &Harness, pane: PaneId, path: &str) -> Value {
    h.server.scratch_delete(pane, path)
}

#[test]
fn scratch_delete_removes_one_plain_file_of_its_own_thread() {
    let mut h = Harness::new("scratch-delete");
    let (a, b) = (h.new_agent(), h.new_agent());
    let (own, other) = (folder(&h, a), folder(&h, b));
    std::fs::create_dir(own.join("sub")).unwrap();
    std::fs::write(own.join("sub/x.png"), "12345").unwrap();
    std::fs::write(own.join("keep.txt"), "k").unwrap();
    std::fs::write(other.join("theirs.txt"), "t").unwrap();

    let reply = deleted(&h, a, "sub/x.png");
    assert_eq!(reply["ok"], true, "{reply}");
    assert_eq!(reply["used_bytes"], 2, "{reply}");
    assert!(!own.join("sub/x.png").exists());
    assert!(own.join("keep.txt").exists() && other.join("theirs.txt").exists());
    // Gone is gone.
    assert_eq!(deleted(&h, a, "sub/x.png")["ok"], false);
    // Not an agent pane, or a pane nobody has.
    assert_eq!(deleted(&h, 9999, "keep.txt")["ok"], false);
    assert!(own.join("keep.txt").exists());
}

#[test]
fn scratch_delete_refuses_everything_outside_the_folder_and_what_is_not_a_file() {
    let mut h = Harness::new("scratch-delete-escape");
    let (a, b) = (h.new_agent(), h.new_agent());
    let (own, other) = (folder(&h, a), folder(&h, b));
    let outside = scratch("scratch-delete-outside");
    std::fs::write(outside.join("precious"), "p").unwrap();
    std::fs::write(other.join("theirs.txt"), "t").unwrap();
    std::fs::create_dir(own.join("dir")).unwrap();
    std::fs::write(own.join("dir/inner"), "i").unwrap();
    std::fs::write(own.join("real.txt"), "r").unwrap();
    // Links to a file and a folder elsewhere, to a sibling thread, and to a
    // file of its own (a link is never deleted or followed).
    symlink(outside.join("precious"), own.join("to-file")).unwrap();
    symlink(&outside, own.join("to-dir")).unwrap();
    symlink(&other, own.join("to-sibling")).unwrap();
    symlink(own.join("real.txt"), own.join("to-own")).unwrap();

    let precious = outside.join("precious");
    let theirs = other.join("theirs.txt");
    for path in [
        "../precious",
        &format!(
            "../{}/theirs.txt",
            other.file_name().unwrap().to_string_lossy()
        ),
        "/etc/hostname",
        precious.to_str().unwrap(),
        "",
        ".",
        "..",
        "dir/../real.txt",
        "a//b",
        "nul\0byte",
        "to-file",
        "to-dir/precious",
        "to-sibling/theirs.txt",
        "to-own",
        "dir",
        "to-dir",
        "missing",
    ] {
        let reply = deleted(&h, a, path);
        assert_eq!(reply["ok"], false, "{path:?}: {reply}");
    }
    assert!(precious.exists() && theirs.exists());
    assert!(own.join("dir/inner").exists() && own.join("real.txt").exists());
    assert!(std::fs::symlink_metadata(own.join("to-own")).is_ok());
    assert!(std::fs::symlink_metadata(own.join("to-file")).is_ok());
}

#[test]
fn scratch_delete_needs_a_full_device() {
    use crate::auth::Scope;
    use crate::proto::{ClientMsg, Request};
    let message = ClientMsg::Request {
        id: 1,
        req: Request::ScratchDelete {
            pane: 1,
            path: "a.txt".into(),
        },
    };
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
    assert!(
        Request::ScratchDelete {
            pane: 1,
            path: "a".into()
        }
        .refused_in_pane(),
        "a process in a pane may not delete scratch files"
    );
}

#[test]
fn a_thread_that_was_never_armed_still_lists_and_deletes_its_files() {
    let mut h = Harness::new("scratch-unarmed");
    let (a, b) = (h.new_agent(), h.new_agent());
    let (own, other) = (folder(&h, a), folder(&h, b));
    std::fs::write(own.join("x.txt"), "12345").unwrap();
    std::fs::write(other.join("theirs.txt"), "t").unwrap();
    // As after a restart: the pane is restored but nothing started it again.
    for pane in [a, b] {
        h.server.agent_mut(pane).unwrap().scratch = None;
    }
    let listed = h.server.scratch_list(a);
    let files: Vec<_> = listed["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].as_str().unwrap())
        .collect();
    assert_eq!(files, ["x.txt"], "{listed}");
    assert_eq!(
        h.server.agent_folder(a).unwrap().scratch,
        Some(own.canonicalize().unwrap())
    );
    // Delete stays confined to its own folder.
    assert_eq!(deleted(&h, a, "../theirs.txt")["ok"], false);
    assert!(other.join("theirs.txt").exists());
    assert_eq!(deleted(&h, a, "x.txt")["ok"], true);
    assert!(!own.join("x.txt").exists());
}
