//! Repository suggestions and checks for the watcher form (#74).
//!
//! A person typing `owner/name` is offered the GitHub repositories of the
//! folders the daemon has open (their git remotes) and, when `gh` is signed
//! in on this machine, the repositories of that account. After typing, a
//! check says whether `gh` can read the repository, before the watcher is
//! saved.
//!
//! Who may ask is who may create a watcher: a full-scope client outside every
//! pane. The lookups run off the daemon's loop, with their own slots, a
//! per-client rate limit and time limits. Nothing is run through a shell and
//! the repository is checked against the same `owner/name` pattern a watcher
//! needs before it reaches `gh` or git. Clients get repository names, whether
//! each is private, and a fixed sentence for a failure: never `gh` output, a
//! token or a remote's URL.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::state::Server;
use super::watchers::publish::gh_get_within;
use super::watchers::source::valid_repo;
use super::worktree::{Refused, Reply, git_for};
use crate::proto::Request;

/// Longest text a client may ask suggestions for.
pub const MAX_QUERY: usize = 100;
/// Most repositories one answer names.
pub const MAX_SUGGESTIONS: usize = 20;
/// Folders whose remotes are read.
const MAX_FOLDERS: usize = 30;
/// Longest `gh` or git call of a lookup.
const GH_LIMIT: Duration = Duration::from_secs(8);
const GIT_LIMIT: Duration = Duration::from_secs(3);
/// The whole lookup, whatever its parts do.
pub(super) const REPLY_TIMEOUT: Duration = Duration::from_secs(12);
/// How long the account's repository list is kept, and a failure.
const CACHE_OK: Duration = Duration::from_secs(60);
const CACHE_FAILED: Duration = Duration::from_secs(15);
/// Lookups one client may start per window.
pub const RATE_MAX: usize = 30;
pub const RATE_WINDOW: Duration = Duration::from_secs(60);
/// Most lookups running at once.
const MAX_RUNNING: usize = 2;

/// A lookup slot, given back when dropped.
pub(super) struct Slot(Arc<AtomicUsize>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Lookups per client over a sliding window.
#[derive(Default)]
pub struct Limiter {
    calls: HashMap<u64, VecDeque<Instant>>,
    /// Lookups running at once, over all clients.
    running: Arc<AtomicUsize>,
}

impl Limiter {
    /// A lookup slot, if fewer than `MAX_RUNNING` lookups run.
    fn slot(&self) -> Option<Slot> {
        self.running
            .try_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n < MAX_RUNNING).then_some(n + 1)
            })
            .ok()
            .map(|_| Slot(Arc::clone(&self.running)))
    }

    /// Whether `who` may start a lookup at `now`; counts it when so.
    pub fn allow(&mut self, who: u64, now: Instant) -> bool {
        // Clients that went quiet leave nothing behind.
        self.calls.retain(|_, times| {
            times.retain(|t| now.saturating_duration_since(*t) < RATE_WINDOW);
            !times.is_empty()
        });
        let times = self.calls.entry(who).or_default();
        if times.len() >= RATE_MAX {
            return false;
        }
        times.push_back(now);
        true
    }
}

/// `owner/name` as the watcher form needs it, or why not.
pub fn clean_repo(text: &str) -> Result<String, String> {
    let repo = text.trim();
    if valid_repo(repo) {
        Ok(repo.to_string())
    } else {
        Err("use the form owner/name".into())
    }
}

/// What may be typed to find a repository: part of `owner/name`.
pub fn clean_query(text: &str) -> Result<String, String> {
    let query = text.trim();
    if query.len() > MAX_QUERY
        || !query
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c))
    {
        return Err("a repository name has letters, digits and - _ . / only".into());
    }
    Ok(query.to_lowercase())
}

/// The GitHub repository a git remote URL names, in any of the usual
/// spellings; None for another host. The URL's credentials are dropped.
pub fn github_repo(url: &str) -> Option<String> {
    let url = url.trim();
    let (authority, path) = match url.split_once("://") {
        Some((_, rest)) => rest.split_once('/')?,
        None => url.split_once(':')?,
    };
    let host = authority.rsplit('@').next()?;
    let host = match url.contains("://") {
        true => host.split(':').next()?,
        false => host,
    };
    if !host.eq_ignore_ascii_case("github.com") {
        return None;
    }
    let path = path.trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    valid_repo(path).then(|| path.to_string())
}

/// Why the account's repositories are not there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Down {
    /// No `gh` to run.
    Missing,
    /// `gh` is not signed in.
    SignedOut,
    /// GitHub did not answer.
    Unavailable,
}

impl Down {
    fn of(error: &str) -> Self {
        let error = error.to_lowercase();
        if error.contains("cannot run") {
            Down::Missing
        } else if ["auth", "log in", "login", "401", "token", "credentials"]
            .iter()
            .any(|word| error.contains(word))
        {
            Down::SignedOut
        } else {
            Down::Unavailable
        }
    }

    fn name(self) -> &'static str {
        match self {
            Down::Missing => "missing",
            Down::SignedOut => "signed_out",
            Down::Unavailable => "unavailable",
        }
    }

    fn reason(self) -> &'static str {
        match self {
            Down::Missing => {
                "gh is not installed on the server, so the repository cannot be checked"
            }
            Down::SignedOut => {
                "gh is not signed in on the server, so the repository cannot be checked"
            }
            Down::Unavailable => "GitHub did not answer, so the repository cannot be checked",
        }
    }
}

/// A repository name and whether it is private.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Named {
    repo: String,
    private: bool,
}

type Listed = Result<Vec<Named>, Down>;
static ACCOUNT: LazyLock<Mutex<HashMap<String, (Instant, Listed)>>> =
    LazyLock::new(Default::default);

/// The signed-in account's repositories, kept for a minute.
fn account_repos(gh: &str) -> Listed {
    if let Some((at, listed)) = ACCOUNT.lock().ok().and_then(|c| c.get(gh).cloned()) {
        let keep = if listed.is_ok() {
            CACHE_OK
        } else {
            CACHE_FAILED
        };
        if at.elapsed() < keep {
            return listed;
        }
    }
    let fields = ["per_page=100".to_string(), "sort=pushed".to_string()];
    let listed = match gh_get_within(gh, "user/repos", &fields, GH_LIMIT) {
        Ok(Value::Array(items)) => Ok(items
            .iter()
            .filter_map(|item| {
                let repo = item.get("full_name")?.as_str()?;
                valid_repo(repo).then(|| Named {
                    repo: repo.to_string(),
                    private: item.get("private").and_then(Value::as_bool) == Some(true),
                })
            })
            .collect()),
        Ok(_) => Err(Down::Unavailable),
        Err(error) => Err(Down::of(&error)),
    };
    if let Ok(mut cache) = ACCOUNT.lock() {
        cache.insert(gh.to_string(), (Instant::now(), listed.clone()));
    }
    listed
}

/// The GitHub repositories the git remotes of `folders` name. Git runs
/// offline in each folder; one that is not a repository adds nothing.
fn remote_repos(folders: &[PathBuf], until: Instant) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for dir in folders.iter().take(MAX_FOLDERS) {
        if Instant::now() >= until {
            break;
        }
        let Ok(out) = git_for(
            dir,
            false,
            ["config", "--get-regexp", r"^remote\..*\.url$"],
            GIT_LIMIT,
        ) else {
            continue;
        };
        for line in out.lines() {
            if let Some(repo) = line.split_whitespace().nth(1).and_then(github_repo)
                && !found.contains(&repo)
            {
                found.push(repo);
            }
        }
    }
    found
}

/// Repositories matching `query`: the folders' remotes first, then the
/// account's. `gh` says why the account's list is missing, if it is.
fn suggest(gh: &str, folders: &[PathBuf], query: &str) -> Value {
    let until = Instant::now() + REPLY_TIMEOUT;
    let account = account_repos(gh);
    let mut named: Vec<(String, &str, Option<bool>)> = Vec::new();
    let private = |repo: &str| {
        account
            .as_ref()
            .ok()
            .and_then(|list| list.iter().find(|n| n.repo.eq_ignore_ascii_case(repo)))
            .map(|n| n.private)
    };
    for repo in remote_repos(folders, until) {
        let p = private(&repo);
        named.push((repo, "remote", p));
    }
    for n in account.iter().flatten() {
        if !named.iter().any(|(r, ..)| r.eq_ignore_ascii_case(&n.repo)) {
            named.push((n.repo.clone(), "github", Some(n.private)));
        }
    }
    let repos: Vec<Value> = named
        .into_iter()
        .filter(|(repo, ..)| repo.to_lowercase().contains(query))
        .take(MAX_SUGGESTIONS)
        .map(
            |(repo, source, private)| json!({ "repo": repo, "source": source, "private": private }),
        )
        .collect();
    json!({
        "ok": true,
        "repos": repos,
        "gh": account.as_ref().map_or_else(|d| d.name(), |_| "ok"),
    })
}

/// Whether `gh` can read `repo`. `checked` is false when that could not be
/// found out (no sign-in, no network): the repository may still be right.
fn check(gh: &str, repo: &str) -> Value {
    match gh_get_within(gh, &format!("repos/{repo}"), &[], GH_LIMIT) {
        Ok(body) => {
            let name = body
                .get("full_name")
                .and_then(Value::as_str)
                .filter(|n| valid_repo(n))
                .unwrap_or(repo);
            let pull = body.pointer("/permissions/pull").and_then(Value::as_bool);
            if pull == Some(false) {
                return json!({ "ok": true, "repo": name, "checked": true, "found": true, "readable": false,
                    "reason": "the server's GitHub sign-in cannot read this repository" });
            }
            json!({ "ok": true, "repo": name, "checked": true, "found": true, "readable": true,
                "private": body.get("private").and_then(Value::as_bool) == Some(true) })
        }
        Err(error) => {
            let lower = error.to_lowercase();
            if lower.contains("not found") || lower.contains("404") {
                json!({ "ok": true, "repo": repo, "checked": true, "found": false, "readable": false,
                    "reason": "not found, or private and not visible to the server's GitHub sign-in" })
            } else if lower.contains("403") || lower.contains("forbidden") {
                json!({ "ok": true, "repo": repo, "checked": true, "found": true, "readable": false,
                    "reason": "the server's GitHub sign-in is not allowed to read this repository" })
            } else {
                let down = Down::of(&error);
                json!({ "ok": true, "repo": repo, "checked": false, "found": false, "readable": false,
                    "reason": down.reason(), "gh": down.name() })
            }
        }
    }
}

/// Run `work` on its own thread, keeping the slot until it exits even when
/// the client has already got its timeout.
fn with_deadline(
    slot: Slot,
    work: impl FnOnce() -> Value + Send + 'static,
) -> Result<Value, String> {
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let value = work();
        drop(slot);
        let _ = tx.send(value);
    });
    rx.recv_timeout(REPLY_TIMEOUT)
        .map_err(|_| "the lookup took too long".to_string())
}

impl Server {
    /// `repo_suggest` and `repo_check`: validated, rate limited and answered
    /// by a worker. The gate (full scope, outside panes) is applied before.
    pub(super) fn repo_lookup(&mut self, req: Request, reply: Reply) {
        let checked = match &req {
            Request::RepoSuggest { query } => clean_query(query).map(|_| ()),
            Request::RepoCheck { repo } => clean_repo(repo).map(|_| ()),
            _ => Err("not a repository lookup".into()),
        };
        if let Err(error) = checked {
            return self.deliver(reply, Err(Refused::other(error)));
        }
        if !self.repo_limiter.allow(reply.client_key(), Instant::now()) {
            return self.deliver(
                reply,
                Err(Refused::other("too many repository lookups, wait a moment")),
            );
        }
        let Some(slot) = self.repo_limiter.slot() else {
            return self.deliver(reply, Err(Refused::other("too many lookups running")));
        };
        let gh = self.cfg.watchers.gh.clone();
        match req {
            Request::RepoSuggest { query } => {
                let folders = self.pane_folders();
                let query = query.trim().to_lowercase();
                self.request_worker(reply, move || {
                    with_deadline(slot, move || suggest(&gh, &folders, &query))
                });
            }
            Request::RepoCheck { repo } => {
                let repo = repo.trim().to_string();
                self.request_worker(reply, move || {
                    with_deadline(slot, move || check(&gh, &repo))
                });
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests;
