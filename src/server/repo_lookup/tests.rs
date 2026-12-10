use std::path::Path;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::*;
use crate::auth::Scope;
use crate::proto::ClientMsg;
use crate::server::ServerEvent;
use crate::server::agent_panes::tests::Harness;
use crate::server::remote::access;
use crate::server::worktree::{self, Reply};

const FAKE_GH: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/src/server/testdata/fake-gh.py"
);
const SECRET: &str = "ghp_SECRETTOKEN1234567890";

fn harness(name: &str, api: Value) -> Harness {
    let mut h = Harness::new(name);
    std::os::unix::fs::symlink(FAKE_GH, h.dir.join("gh")).unwrap();
    h.server.cfg.watchers.gh = h.dir.join("gh").display().to_string();
    std::fs::write(h.dir.join("api.json"), api.to_string()).unwrap();
    h
}

fn answer(h: &mut Harness, req: Request) -> Value {
    let (tx, rx) = mpsc::channel();
    h.server.answer(req, Reply::Test(tx));
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Ok(outcome) = rx.try_recv() {
            return outcome.unwrap_or_else(|r| json!({"ok": false, "error": r.error}));
        }
        assert!(Instant::now() < deadline, "no answer");
        if let Ok(ServerEvent::Worktree(job)) = h.rx.recv_timeout(Duration::from_millis(20)) {
            h.server.worktree_done(*job);
        }
    }
}

fn gh_calls(dir: &Path) -> usize {
    std::fs::read_to_string(dir.join("gh.log"))
        .map(|log| log.lines().count())
        .unwrap_or(0)
}

fn account() -> Value {
    // Extra fields a real reply has, including a token-looking one.
    json!({
        "user/repos": [
            {"full_name": "octo/demo", "private": false, "token": SECRET, "owner": {"login": "octo"}},
            {"full_name": "octo/secret-plans", "private": true, "clone_url": format!("https://x:{SECRET}@github.com/octo/secret-plans.git")},
            {"full_name": "bad name/x", "private": false},
        ],
        "repos/octo/demo": {"full_name": "octo/demo", "private": false,
            "permissions": {"pull": true}, "token": SECRET},
        "repos/octo/secret-plans": {"full_name": "octo/secret-plans", "private": true,
            "permissions": {"pull": false}},
    })
}

#[test]
fn repository_arguments_are_checked_strictly() {
    for good in ["octo/demo", " octo/demo ", "a-b/c_d.e"] {
        assert!(clean_repo(good).is_ok(), "{good}");
    }
    for bad in [
        "",
        "octo",
        "octo/",
        "/demo",
        "octo/demo/extra",
        "-rf/x",
        "octo/--flag",
        "../etc/passwd",
        "octo/.hidden",
        "octo/de mo",
        "octo/demo;rm -rf /",
        "octo/$(id)",
        "octo/`id`",
        "octo/demo\nx",
        "octo/de\u{0}mo",
        "https://github.com/octo/demo",
        &format!("octo/{}", "a".repeat(101)),
    ] {
        assert!(clean_repo(bad).is_err(), "{bad:?}");
    }
    assert_eq!(clean_query("Octo/De").unwrap(), "octo/de");
    assert_eq!(clean_query("").unwrap(), "");
    assert!(clean_query("a b").is_err());
    assert!(clean_query("a;b").is_err());
    assert!(clean_query(&"a".repeat(MAX_QUERY + 1)).is_err());
}

#[test]
fn remote_urls_name_a_github_repository_or_nothing() {
    for (url, want) in [
        ("https://github.com/octo/demo.git", Some("octo/demo")),
        ("https://github.com/octo/demo", Some("octo/demo")),
        (
            "https://user:pw@github.com/octo/demo.git",
            Some("octo/demo"),
        ),
        ("git@github.com:octo/demo.git", Some("octo/demo")),
        ("ssh://git@github.com/octo/demo.git", Some("octo/demo")),
        ("ssh://git@github.com:22/octo/demo", Some("octo/demo")),
        ("https://gitlab.com/octo/demo.git", None),
        ("https://github.com.evil.example/octo/demo", None),
        ("https://evil.example/github.com/octo/demo", None),
        ("git@evil.example:github.com/octo/demo", None),
        ("/srv/git/demo.git", None),
        ("https://github.com/octo", None),
        ("https://github.com/octo/demo/extra", None),
    ] {
        assert_eq!(github_repo(url).as_deref(), want, "{url}");
    }
}

#[test]
fn the_rate_limit_counts_per_client_and_forgets_old_calls() {
    let mut limiter = Limiter::default();
    let t0 = Instant::now();
    for _ in 0..RATE_MAX {
        assert!(limiter.allow(1, t0));
    }
    assert!(!limiter.allow(1, t0), "one client is held to the limit");
    assert!(limiter.allow(2, t0), "another client is not");
    assert!(!limiter.allow(1, t0 + RATE_WINDOW - Duration::from_secs(1)));
    assert!(limiter.allow(1, t0 + RATE_WINDOW + Duration::from_secs(1)));
}

#[test]
fn a_client_that_asks_too_often_is_refused() {
    let mut h = harness("repo-rate", account());
    let check = || Request::RepoCheck {
        repo: "octo/demo".into(),
    };
    for _ in 0..RATE_MAX {
        let v = answer(&mut h, check());
        assert_eq!(v["ok"], true, "{v}");
    }
    let v = answer(&mut h, check());
    assert_eq!(v["ok"], false, "{v}");
    assert!(v["error"].as_str().unwrap().contains("too many"), "{v}");
}

#[test]
fn a_bad_argument_never_reaches_gh_or_the_rate_limit() {
    let mut h = harness("repo-args", account());
    for repo in ["octo", "-x/y", "octo/demo;id", "../x/y"] {
        let v = answer(&mut h, Request::RepoCheck { repo: repo.into() });
        assert_eq!(v["ok"], false, "{repo}: {v}");
    }
    let v = answer(
        &mut h,
        Request::RepoSuggest {
            query: "a b".into(),
        },
    );
    assert_eq!(v["ok"], false, "{v}");
    assert_eq!(gh_calls(&h.dir), 0);
    // None of that used the allowance.
    for _ in 0..RATE_MAX {
        let v = answer(
            &mut h,
            Request::RepoCheck {
                repo: "octo/demo".into(),
            },
        );
        assert_eq!(v["ok"], true, "{v}");
    }
}

#[test]
fn a_check_says_found_readable_or_the_reason() {
    let mut h = harness("repo-check", account());
    let v = answer(
        &mut h,
        Request::RepoCheck {
            repo: "octo/demo".into(),
        },
    );
    assert_eq!(v["found"], true, "{v}");
    assert_eq!(v["readable"], true);
    assert_eq!(v["checked"], true);
    assert_eq!(v["private"], false);

    let v = answer(
        &mut h,
        Request::RepoCheck {
            repo: "octo/typo".into(),
        },
    );
    assert_eq!(v["found"], false, "{v}");
    assert_eq!(v["checked"], true);
    assert!(v["reason"].as_str().unwrap().contains("not found"));

    let v = answer(
        &mut h,
        Request::RepoCheck {
            repo: "octo/secret-plans".into(),
        },
    );
    assert_eq!(v["found"], true, "{v}");
    assert_eq!(v["readable"], false);
    assert!(v["reason"].as_str().unwrap().contains("cannot read"));
}

#[test]
fn without_a_working_gh_the_check_says_it_could_not_look() {
    let mut h = harness("repo-nogh", account());
    h.server.cfg.watchers.gh = h.dir.join("no-such-gh").display().to_string();
    let v = answer(
        &mut h,
        Request::RepoCheck {
            repo: "octo/demo".into(),
        },
    );
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(v["checked"], false);
    assert_eq!(v["gh"], "missing");
    assert!(v["reason"].as_str().unwrap().contains("not installed"));
    // The path the daemon tried is not repeated to the client.
    assert!(!v.to_string().contains("no-such-gh"));
}

#[test]
fn suggestions_come_from_remotes_and_the_account_and_are_cached() {
    let mut h = harness("repo-suggest", account());
    let repo = h.dir.join("work");
    std::fs::create_dir(&repo).unwrap();
    crate::server::worktree::tests::sh_git(&repo, &["init", "-q"]);
    crate::server::worktree::tests::sh_git(
        &repo,
        &["remote", "add", "origin", "git@github.com:acme/widgets.git"],
    );
    crate::server::worktree::tests::sh_git(
        &repo,
        &[
            "remote",
            "add",
            "other",
            "https://gitlab.com/acme/elsewhere.git",
        ],
    );
    h.server.cfg.watchers.gh = h.dir.join("gh").display().to_string();
    // The harness's folders are what panes run in.
    let id = h.new_agent();
    h.server.panes.get_mut(&id).unwrap().cwd = Some(repo.clone());

    let v = answer(
        &mut h,
        Request::RepoSuggest {
            query: String::new(),
        },
    );
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(v["gh"], "ok");
    let repos = v["repos"].as_array().unwrap();
    let names: Vec<_> = repos.iter().map(|r| r["repo"].as_str().unwrap()).collect();
    assert_eq!(names, ["acme/widgets", "octo/demo", "octo/secret-plans"]);
    assert_eq!(repos[0]["source"], "remote");
    assert_eq!(repos[2]["private"], true);

    let v = answer(
        &mut h,
        Request::RepoSuggest {
            query: "SECRET".into(),
        },
    );
    let names: Vec<_> = v["repos"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["repo"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names, ["octo/secret-plans"]);
    // One list call served both: the account's list is cached.
    assert_eq!(gh_calls(&h.dir), 1);
}

#[test]
fn a_signed_out_gh_still_suggests_remotes() {
    let mut h = harness("repo-signedout", json!({}));
    let v = answer(
        &mut h,
        Request::RepoSuggest {
            query: String::new(),
        },
    );
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(v["repos"], json!([]));
    assert_ne!(v["gh"], "ok");
}

#[test]
fn replies_hold_names_and_flags_never_a_token_or_gh_output() {
    let mut h = harness("repo-secret", account());
    let id = h.new_agent();
    h.server.panes.get_mut(&id).unwrap().cwd = Some(h.dir.clone());
    let mut seen = Vec::new();
    seen.push(answer(
        &mut h,
        Request::RepoSuggest {
            query: String::new(),
        },
    ));
    for repo in ["octo/demo", "octo/secret-plans", "octo/typo"] {
        seen.push(answer(&mut h, Request::RepoCheck { repo: repo.into() }));
    }
    for v in &seen {
        let text = v.to_string();
        assert!(!text.contains(SECRET), "{text}");
        assert!(
            !text.contains("clone_url") && !text.contains("token"),
            "{text}"
        );
        assert!(
            !text.contains("gh failed") && !text.contains("gh: "),
            "{text}"
        );
    }
    // Only these keys leave the daemon.
    for r in seen[0]["repos"].as_array().unwrap() {
        let mut keys: Vec<_> = r.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["private", "repo", "source"]);
    }
}

#[test]
fn view_devices_and_panes_cannot_look_repositories_up() {
    for req in [
        Request::RepoSuggest { query: "oc".into() },
        Request::RepoCheck {
            repo: "octo/demo".into(),
        },
    ] {
        assert!(req.refused_in_pane(), "{req:?}");
        assert!(worktree::in_pane_error(&req).contains("pane"));
        let message = ClientMsg::Request { id: 1, req };
        assert!(Scope::View.check(access(&message)).is_err());
        assert!(Scope::Full.check(access(&message)).is_ok());
    }
}

#[test]
fn watchers_need_the_same_gate() {
    let save = Request::WatcherDraft {
        text: "x".into(),
        cwd: None,
    };
    let lookup = Request::RepoCheck {
        repo: "octo/demo".into(),
    };
    for req in [save, lookup] {
        let message = ClientMsg::Request { id: 1, req };
        assert!(Scope::View.check(access(&message)).is_err());
    }
}
