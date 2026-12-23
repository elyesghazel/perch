//! A daemon restart keeps a thread on its own checkout: the worktree link
//! comes back from the store, and diff, commit and push never fall back to the
//! main checkout.

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::ServerEvent;
use super::agent_panes::tests::Harness;
use super::worktree::Reply;
use super::worktree::tests::{repo, sh_git};
use crate::layout::{PaneId, Split};
use crate::proto::{
    Area, Command, DelegateOptions, Request, SpawnReq, ThreadAction, WorkspaceId, WorktreeMeta,
    WorktreeSpec,
};

const AREA: Area = Area {
    width: 120,
    height: 40,
};

/// A daemon with a store and a trusted repository that can be committed to.
fn setup(name: &str) -> (Harness, PathBuf, PathBuf) {
    let mut h = Harness::with_store(name);
    let (dir, repo) = repo(&format!("{name}-repo"));
    sh_git(&repo, &["config", "user.name", "perch"]);
    sh_git(&repo, &["config", "user.email", "perch@example.invalid"]);
    h.server.trust.trust(&repo).unwrap();
    h.attach(1);
    (h, dir, repo)
}

/// A control-socket request and its answer; `Err` holds the refusal's text.
/// The diff slots are shared by every test, so a busy one is asked again.
fn request(h: &mut Harness, req: Request) -> Result<Value, String> {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let (tx, rx) = mpsc::channel();
        h.server.answer(req.clone(), Reply::Socket(tx));
        let value = loop {
            if let Ok(value) = rx.try_recv() {
                break value;
            }
            assert!(Instant::now() < deadline, "no answer");
            pump_once(h);
        };
        if value["ok"] == true {
            return Ok(value);
        }
        let error = value["error"].as_str().unwrap_or_default().to_string();
        if !error.contains("try again") {
            return Err(error);
        }
        assert!(Instant::now() < deadline, "{error}");
        pump_once(h);
    }
}

/// Feed one worker result or agent line to the server.
fn pump_once(h: &mut Harness) {
    match h.rx.recv_timeout(Duration::from_millis(20)) {
        Ok(ServerEvent::Worktree(job)) => h.server.worktree_done(*job),
        Ok(ServerEvent::AgentLine(pane, generation, line)) => {
            h.server.agent_line(pane, generation, line)
        }
        _ => {}
    }
}

fn idle(h: &mut Harness, pane: PaneId) {
    h.pump("the turn", |s| {
        let a = s.panes[&pane].agent.as_deref().unwrap();
        !a.busy && a.session_id.is_some()
    });
}

fn turn(h: &mut Harness, pane: PaneId) {
    h.server.agent_prompt(pane, "hello").unwrap();
    idle(h, pane);
}

fn ws_of(h: &Harness, pane: PaneId) -> WorkspaceId {
    h.server.workspaces[h.server.ws_of(pane).expect("in a workspace")].id
}

fn meta_of(h: &Harness, pane: PaneId) -> Option<WorktreeMeta> {
    h.server.workspaces[h.server.ws_of(pane)?].worktree.clone()
}

fn agent_id(h: &Harness, pane: PaneId) -> String {
    h.server.panes[&pane].agent.as_deref().unwrap().id.clone()
}

fn pane_of(h: &Harness, agent: &str) -> PaneId {
    h.server.pane_of(agent).expect("restored")
}

/// A thread in a worktree perch creates for it.
fn worktree_thread(h: &mut Harness, repo: &Path, branch: &str) -> (PaneId, WorktreeMeta) {
    let command = Command::NewWorkspace {
        preset: "fake-agent".into(),
        cwd_from: None,
        area: AREA,
        if_empty: false,
        cwd: Some(repo.to_path_buf()),
        argv: None,
        worktree: Some(WorktreeSpec {
            branch: branch.into(),
            base: None,
            path: None,
        }),
    };
    let (tx, rx) = mpsc::channel();
    assert!(h.server.worktree_cmd(1, command, Reply::Test(tx)).is_none());
    let deadline = Instant::now() + Duration::from_secs(30);
    let reply = loop {
        if let Ok(reply) = rx.try_recv() {
            break reply.map_err(|r| r.error);
        }
        assert!(Instant::now() < deadline, "no worktree");
        pump_once(h);
    };
    let pane = reply.unwrap()["pane"].as_u64().unwrap() as PaneId;
    turn(h, pane);
    (pane, meta_of(h, pane).expect("a worktree workspace"))
}

/// A plain agent thread started in `dir`.
fn thread_in(h: &mut Harness, dir: &Path) -> PaneId {
    let before: Vec<PaneId> = h.server.panes.keys().copied().collect();
    h.server
        .command(
            1,
            Command::NewAgent {
                provider: None,
                preset: Some("fake-agent".into()),
                cwd: Some(dir.to_path_buf()),
                cwd_from: None,
                model: None,
                effort: None,
                prompt: None,
                area: AREA,
                permission_mode: None,
                confirm_bypass: false,
                continue_from: None,
                chat: None,
                attachments: Vec::new(),
                model_route: None,
            },
        )
        .unwrap();
    let pane = *h.server.panes.keys().find(|p| !before.contains(p)).unwrap();
    turn(h, pane);
    pane
}

fn commit(h: &mut Harness, pane: PaneId) -> Result<Value, String> {
    let ws = ws_of(h, pane);
    request(
        h,
        Request::WorkspaceCommit {
            ws,
            message: "from the thread".into(),
            all: true,
        },
    )
}

fn head(dir: &Path) -> String {
    sh_git(dir, &["rev-parse", "HEAD"])
}

/// Commit a file made in `dir` through `pane`'s workspace and check that it
/// lands there, not in the main checkout.
fn commits_in(h: &mut Harness, pane: PaneId, dir: &Path, repo: &Path) {
    std::fs::write(dir.join("work.txt"), "work\n").unwrap();
    // Something to commit in the main checkout too: it must stay there.
    std::fs::write(repo.join("main-only.txt"), "main\n").unwrap();
    let main = head(repo);
    let ws = ws_of(h, pane);
    let diff = request(h, Request::WorkspaceDiff { ws }).unwrap();
    assert_eq!(diff["dir"], json!(dir), "{diff}");
    let made = commit(h, pane).unwrap();
    assert_eq!(head(repo), main, "the main checkout was committed to");
    assert_eq!(made["hash"], head(dir), "{made}");
}

/// Restart; the daemon under test keeps its trusted folders on disk, the
/// harness only in memory.
fn restart(h: Harness, repo: &Path) -> Harness {
    let trusted: Vec<PathBuf> = h
        .server
        .panes
        .values()
        .filter_map(|p| p.agent.as_deref()?.spec.cwd.clone())
        .filter(|dir| h.server.trust.contains(dir))
        .chain([repo.to_path_buf()])
        .collect();
    let mut h = h.restart();
    for dir in trusted {
        let _ = h.server.trust.trust(&dir);
    }
    h.attach(1);
    // As the daemon's once-a-second refresh leaves the panes.
    h.server.panes.values_mut().for_each(|p| p.refresh_info());
    h
}

#[test]
fn a_new_worktree_thread_keeps_its_worktree_across_restarts() {
    let (mut h, dir, repo) = setup("restart-wt");
    let (pane, wt) = worktree_thread(&mut h, &repo, "feat/repro");
    let id = agent_id(&h, pane);
    let h = restart(h, &repo);
    let mut h = restart(h, &repo);
    let pane = pane_of(&h, &id);
    assert_eq!(meta_of(&h, pane), Some(wt.clone()));
    commits_in(&mut h, pane, &wt.path, &repo);
    // And Push sends the worktree's branch, not the main checkout's.
    let bare = dir.join("remote.git");
    sh_git(&dir, &["init", "-q", "--bare", "remote.git"]);
    sh_git(&repo, &["remote", "add", "origin", bare.to_str().unwrap()]);
    let ws = ws_of(&h, pane);
    let push = Request::WorkspacePush {
        ws,
        lease: None,
        dropping: None,
    };
    request(&mut h, push).unwrap();
    assert_eq!(
        sh_git(
            &bare,
            &["for-each-ref", "--format=%(refname) %(objectname)"]
        ),
        format!("refs/heads/feat/repro {}", head(&wt.path))
    );
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_delegate_worktree_is_kept_across_a_restart() {
    let (mut h, dir, repo) = setup("restart-delegate");
    let parent = thread_in(&mut h, &repo);
    let req = SpawnReq {
        from: Some(parent),
        token: Some(h.server.panes[&parent].token.clone()),
        task: Some("hello".into()),
        preset: Some("fake-agent".into()),
        delegate: Some(DelegateOptions {
            worktree: true,
            ..Default::default()
        }),
        ..Default::default()
    };
    let reply = request(&mut h, Request::Spawn(req)).unwrap();
    let helper = reply["pane"]["id"].as_u64().unwrap() as PaneId;
    idle(&mut h, helper);
    let wt = meta_of(&h, helper).unwrap();
    // A helper's worktree is not trusted by itself: the person does that.
    h.server.trust.trust(&wt.path).unwrap();
    let id = agent_id(&h, helper);
    let mut h = restart(h, &repo);
    let helper = pane_of(&h, &id);
    assert_eq!(meta_of(&h, helper), Some(wt.clone()));
    commits_in(&mut h, helper, &wt.path, &repo);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_thread_archived_at_the_restart_gets_its_worktree_back() {
    let (mut h, dir, repo) = setup("restart-archived");
    let (pane, wt) = worktree_thread(&mut h, &repo, "feat/archived");
    let id = agent_id(&h, pane);
    h.server
        .thread_action(pane, &id, ThreadAction::Archive)
        .unwrap();
    // Archived through two restarts, then brought back.
    let h = restart(h, &repo);
    let mut h = restart(h, &repo);
    let pane = pane_of(&h, &id);
    h.server
        .thread_action(pane, &id, ThreadAction::Restore)
        .unwrap();
    assert_eq!(meta_of(&h, pane), Some(wt.clone()));
    commits_in(&mut h, pane, &wt.path, &repo);
    let _ = std::fs::remove_dir_all(dir);
}

/// What the old version stored: a thread whose folder is a worktree, and
/// nothing that says so.
#[test]
fn a_thread_without_stored_worktree_acts_on_its_own_checkout() {
    let (mut h, dir, repo) = setup("restart-old");
    let tree = dir.join("old-tree");
    sh_git(
        &repo,
        &["worktree", "add", "-q", "-b", "old", tree.to_str().unwrap()],
    );
    h.server.trust.trust(&tree).unwrap();
    let pane = thread_in(&mut h, &tree);
    let id = agent_id(&h, pane);
    let mut h = restart(h, &repo);
    let pane = pane_of(&h, &id);
    commits_in(&mut h, pane, &tree, &repo);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_linked_worktree_perch_does_not_trust_is_not_committed_to() {
    let (mut h, dir, repo) = setup("restart-untrusted");
    let tree = dir.join("untrusted-tree");
    sh_git(
        &repo,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "other",
            tree.to_str().unwrap(),
        ],
    );
    let pane = thread_in(&mut h, &tree);
    std::fs::write(tree.join("work.txt"), "work\n").unwrap();
    let before = (head(&repo), head(&tree));
    let refused = commit(&mut h, pane).unwrap_err();
    assert!(refused.contains("trust"), "{refused}");
    assert_eq!((head(&repo), head(&tree)), before);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_thread_whose_worktree_is_gone_is_restored_and_refuses() {
    let (mut h, dir, repo) = setup("restart-gone");
    let (pane, wt) = worktree_thread(&mut h, &repo, "feat/gone");
    // One the old version left behind, inside the main checkout.
    let inside = repo.join(".trees/inside");
    sh_git(
        &repo,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "inside",
            inside.to_str().unwrap(),
        ],
    );
    h.server.trust.trust(&inside).unwrap();
    let old = thread_in(&mut h, &inside);
    let ids = [agent_id(&h, pane), agent_id(&h, old)];
    std::fs::remove_dir_all(&wt.path).unwrap();
    std::fs::remove_dir_all(&inside).unwrap();
    let mut h = restart(h, &repo);
    std::fs::write(repo.join("main-only.txt"), "main\n").unwrap();
    let main = head(&repo);
    for id in &ids {
        let pane = pane_of(&h, id);
        let refused = commit(&mut h, pane).unwrap_err();
        assert!(
            refused.contains("gone") || refused.contains("missing"),
            "{refused}"
        );
        let ws = ws_of(&h, pane);
        assert!(request(&mut h, Request::WorkspaceDiff { ws }).is_err());
        let ws = ws_of(&h, pane);
        assert!(
            request(
                &mut h,
                Request::WorkspacePush {
                    ws,
                    lease: None,
                    dropping: None
                }
            )
            .is_err()
        );
    }
    assert_eq!(head(&repo), main);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn removing_a_worktree_never_deletes_it_under_another_restored_thread() {
    let (mut h, dir, repo) = setup("restart-shared");
    let (first, wt) = worktree_thread(&mut h, &repo, "feat/shared");
    let before: Vec<PaneId> = h.server.panes.keys().copied().collect();
    h.server
        .command(
            1,
            Command::Split {
                pane: first,
                preset: "fake-agent".into(),
                split: Split::Horizontal,
                rows: 20,
                cols: 60,
            },
        )
        .unwrap();
    let second = *h.server.panes.keys().find(|p| !before.contains(p)).unwrap();
    turn(&mut h, second);
    let ids = [agent_id(&h, first), agent_id(&h, second)];
    let mut h = restart(h, &repo);
    let [first, second] = [pane_of(&h, &ids[0]), pane_of(&h, &ids[1])];
    assert_eq!(meta_of(&h, first), Some(wt.clone()));
    assert_eq!(meta_of(&h, second), Some(wt.clone()));

    let close = |ws, force| Request::CloseWorkspace {
        ws,
        remove_worktree: true,
        force,
    };
    // Two workspaces of one worktree are not in conflict with each other.
    std::fs::write(wt.path.join("work.txt"), "work\n").unwrap();
    let scan = request(&mut h, Request::WorktreeConflicts).unwrap();
    let reports = scan["workspaces"].as_array().unwrap();
    assert!(reports.iter().all(|r| r["shared_paths"] == 0), "{scan}");
    std::fs::remove_file(wt.path.join("work.txt")).unwrap();

    for force in [false, true] {
        let ws = ws_of(&h, first);
        let refused = request(&mut h, close(ws, force)).unwrap_err();
        assert!(refused.contains("another thread"), "{refused}");
        assert!(wt.path.join("README").is_file());
        assert!(h.server.panes.contains_key(&first));
    }
    // The last one left may remove it.
    let ws = ws_of(&h, second);
    request(
        &mut h,
        Request::CloseWorkspace {
            ws,
            remove_worktree: false,
            force: false,
        },
    )
    .unwrap();
    let ws = ws_of(&h, first);
    let done = request(&mut h, close(ws, false)).unwrap();
    assert_eq!(done["removed"], json!(true), "{done}");
    assert!(!wt.path.exists());
    let _ = std::fs::remove_dir_all(dir);
}
