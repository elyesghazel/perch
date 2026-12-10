//! Token history with its API-equivalent cost (#220).
//!
//! A thread reads the Claude Code transcripts and Codex rollouts of every
//! provider account perch knows into a ledger in the agent store (see
//! `scan`), once shortly after start and then every few minutes; a client
//! with full scope may ask for a scan sooner. `usage_history` answers from
//! the ledger, off the daemon's loop.

mod ledger;
mod prices;
mod scan;
#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};

use super::state::{IN_PANE, Server};
use super::worktree::Reply;
use crate::proto::{Request, ServerMsg};
use ledger::ScanState;
use scan::{Account, Provider};

/// The first scan waits for the daemon to settle.
const FIRST_SCAN: Duration = Duration::from_secs(30);
/// Then new lines are read this often.
const SCAN_EVERY: Duration = Duration::from_secs(10 * 60);
/// A requested scan right after another one has nothing new to read.
const SCAN_AGAIN_AFTER: Duration = Duration::from_secs(30);
/// History queries running at once.
const MAX_QUERIES: usize = 2;

#[derive(Default)]
pub(super) struct History {
    state: Arc<Mutex<ScanState>>,
    /// When the next automatic scan is due; set at the first tick.
    next_scan: Option<Instant>,
    /// When the last scan finished, for the rate limit of asked-for scans.
    finished: Arc<Mutex<Option<Instant>>>,
    queries: Arc<AtomicUsize>,
}

/// Lower the scan thread's priority, so agents and the UI go first.
fn lower_priority() {
    #[cfg(target_os = "linux")]
    // SAFETY: setpriority only reads its arguments; on Linux, who = 0 with
    // PRIO_PROCESS names the calling thread.
    unsafe {
        libc::setpriority(libc::PRIO_PROCESS, 0, 10);
    }
}

fn now_ms() -> u64 {
    super::agent_panes::now_ms()
}

/// The provider config folders whose logs are read: each preset's, and the
/// default ones, the same folders the agents themselves use.
pub(super) fn accounts(cfg: &crate::config::Config) -> Vec<Account> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let folder = |provider: Provider, preset_dir: Option<&String>| -> Option<PathBuf> {
        let (var, default) = match provider {
            Provider::Claude => ("CLAUDE_CONFIG_DIR", ".claude"),
            Provider::Codex => ("CODEX_HOME", ".codex"),
        };
        preset_dir
            .map(PathBuf::from)
            .or_else(|| std::env::var_os(var).map(PathBuf::from))
            .or_else(|| home.as_ref().map(|h| h.join(default)))
            .and_then(|dir| dir.canonicalize().ok())
    };
    let mut found: Vec<(Provider, PathBuf, Vec<String>)> = Vec::new();
    let mut add = |provider: Provider, dir: PathBuf, label: Option<&str>| {
        let at = match found
            .iter()
            .position(|(p, d, _)| *p == provider && *d == dir)
        {
            Some(at) => at,
            None => {
                found.push((provider, dir, Vec::new()));
                found.len() - 1
            }
        };
        if let Some(label) = label
            && !found[at].2.iter().any(|l| l == label)
        {
            found[at].2.push(label.to_string());
        }
    };
    for preset in cfg.presets.iter().filter(|p| !p.disabled) {
        let provider = match preset.agent.as_deref() {
            Some("claude") => Provider::Claude,
            Some("codex") => Provider::Codex,
            _ => continue,
        };
        let var = match provider {
            Provider::Claude => "CLAUDE_CONFIG_DIR",
            Provider::Codex => "CODEX_HOME",
        };
        if let Some(dir) = folder(provider, preset.env.get(var)) {
            add(provider, dir, Some(&preset.name));
        }
    }
    for provider in [Provider::Claude, Provider::Codex] {
        if let Some(dir) = folder(provider, None) {
            add(provider, dir, None);
        }
    }
    found
        .into_iter()
        .map(|(provider, dir, labels)| {
            let label = match labels.is_empty() {
                true => provider.name().to_string(),
                false => labels.join(", "),
            };
            Account::new(provider, dir, label)
        })
        .collect()
}

/// The scan thread's own connection to the store; it never creates one.
fn open(path: &Path) -> Result<Connection, String> {
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("opening the store: {e}"))?;
    db.busy_timeout(Duration::from_secs(5))
        .and_then(|()| db.pragma_update(None, "synchronous", "NORMAL"))
        .map_err(|e| format!("opening the store: {e}"))?;
    Ok(db)
}

/// One scan of `accounts` into the store at `path`.
pub(crate) fn run_scan(path: &Path, accounts: &[Account]) -> Result<scan::Stats, String> {
    let mut db = open(path)?;
    scan::scan(&mut db, accounts, now_ms() as i64)
}

impl Server {
    /// Start an automatic scan when one is due.
    pub(super) fn usage_history_due(&mut self) {
        // Tests never read the logs of the machine they run on.
        if self.store.is_none() || cfg!(test) {
            return;
        }
        let now = Instant::now();
        let due = *self.usage_history.next_scan.get_or_insert(now + FIRST_SCAN);
        if now < due {
            return;
        }
        self.usage_history.next_scan = Some(now + SCAN_EVERY);
        self.start_usage_scan();
    }

    /// Start a scan on its own thread unless one is running.
    fn start_usage_scan(&mut self) -> bool {
        let Some(path) = self.store.as_ref().map(|s| s.path.clone()) else {
            return false;
        };
        let state = self.usage_history.state.clone();
        {
            let Ok(mut s) = state.lock() else {
                return false;
            };
            if s.running {
                return false;
            }
            s.running = true;
            s.started_ms = Some(now_ms());
        }
        let accounts = accounts(&self.cfg);
        let finished = self.usage_history.finished.clone();
        let spawned = std::thread::Builder::new()
            .name("usage-scan".into())
            .spawn(move || {
                lower_priority();
                let outcome = std::panic::catch_unwind(|| run_scan(&path, &accounts))
                    .unwrap_or_else(|_| Err("the scan stopped unexpectedly".into()));
                if let Err(e) = &outcome {
                    eprintln!("perch: usage history: {e}");
                }
                if let Ok(mut s) = state.lock() {
                    s.running = false;
                    s.finished_ms = Some(now_ms());
                    s.error = outcome.err();
                    s.done_once = true;
                }
                if let Ok(mut f) = finished.lock() {
                    *f = Some(Instant::now());
                }
            });
        if spawned.is_err() {
            if let Ok(mut s) = self.usage_history.state.lock() {
                s.running = false;
            }
            return false;
        }
        true
    }

    fn usage_scan_state(&self) -> ScanState {
        self.usage_history
            .state
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default()
    }

    /// `usage_history` and `usage_scan` from an attached client.
    pub(super) fn usage_history_request(&mut self, client: super::ClientId, id: u64, req: Request) {
        match req {
            Request::UsageScan => {
                let result = self.usage_scan_request(client);
                self.send_to(
                    client,
                    ServerMsg::Reply {
                        id,
                        result: Ok(result),
                    },
                );
            }
            Request::UsageHistory {
                offsets,
                since,
                sessions,
            } => {
                let Some(path) = self.store.as_ref().map(|s| s.path.clone()) else {
                    let result =
                        json!({"ok": false, "error": "the usage history needs the agent store"});
                    return self.send_to(
                        client,
                        ServerMsg::Reply {
                            id,
                            result: Ok(result),
                        },
                    );
                };
                let queries = self.usage_history.queries.clone();
                if queries.fetch_add(1, Ordering::SeqCst) >= MAX_QUERIES {
                    queries.fetch_sub(1, Ordering::SeqCst);
                    let result =
                        json!({"ok": false, "error": "too many usage history reads running"});
                    return self.send_to(
                        client,
                        ServerMsg::Reply {
                            id,
                            result: Ok(result),
                        },
                    );
                }
                let configured: Vec<String> =
                    accounts(&self.cfg).into_iter().map(|a| a.id).collect();
                let scan = self.usage_scan_state();
                self.request_worker(Reply::Req(client, id), move || {
                    let result =
                        ledger::query(&path, &offsets, since, sessions, &configured, &scan);
                    queries.fetch_sub(1, Ordering::SeqCst);
                    result
                });
            }
            _ => {}
        }
    }

    /// A scan asked for by a client: never from inside a pane, and not
    /// again right after one.
    fn usage_scan_request(&mut self, client: super::ClientId) -> Value {
        if self.client_in_pane(client) {
            return json!({"ok": false, "error": IN_PANE});
        }
        if self.store.is_none() {
            return json!({"ok": false, "error": "the usage history needs the agent store"});
        }
        if self.usage_scan_state().running {
            return json!({"ok": true, "started": false, "running": true});
        }
        let recent = self
            .usage_history
            .finished
            .lock()
            .ok()
            .and_then(|f| *f)
            .is_some_and(|at| at.elapsed() < SCAN_AGAIN_AFTER);
        if recent {
            return json!({"ok": true, "started": false, "running": false});
        }
        let started = self.start_usage_scan();
        json!({"ok": true, "started": started, "running": started})
    }
}
