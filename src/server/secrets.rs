//! Secrets an agent asks the person for (#184): a sign-in, a 2FA code, an API
//! key, in the middle of a task, without the value ever being a message.
//!
//! - An agent's `request_secret` tool names 1-4 fields and a reason. It is
//!   always for the calling thread: the pane is the authenticated caller's
//!   (`verify_caller`), the request has no field for another thread.
//! - The request rings like a question and shows as a card in the thread and
//!   the inbox (only to full devices outside every pane, like proposals).
//! - Only a person on a full device outside every pane can answer or decline
//!   (`Request::refused_in_pane`, `Access::Command`). The values travel in
//!   that one request and are written to private files at once:
//!   `<state>/secrets/<env>/<request id>/<field name>`, folders 0700, files
//!   0600, created with `O_EXCL` and without following a link.
//! - The agent's tool call gets the file paths, never a value, and uses them
//!   as `"$(cat <path>)"` inside its command.
//! - The files go `FILE_TTL_MS` after the answer, with the thread when it is
//!   archived, purged or closed, and on every daemon start.
//! - A value is held in a `SecretValue` (no `Display`, a redacted `Debug` and
//!   `Serialize`, zeroed on drop) only while it is written. Nothing here logs,
//!   and the thread's events, the ring and every error name only labels.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, Write};
use std::os::fd::{AsFd, OwnedFd};
use std::path::{Path, PathBuf};

use rustix::fs::{CWD, Mode, OFlags, mkdirat, openat};
use serde_json::{Value, json};

use super::ClientId;
use super::state::Server;
use crate::layout::PaneId;
use crate::proto::{AgentState, RingKind, SecretField, SecretRequestMeta, SecretValue, ServerMsg};

/// Fields one request may ask for.
pub const MAX_FIELDS: usize = 4;
const MAX_NAME: usize = 32;
const MAX_LABEL: usize = 80;
const MAX_REASON: usize = 300;
/// The longest value a person may give (a private key fits).
pub const MAX_VALUE: usize = 16 * 1024;
pub const DEFAULT_TIMEOUT_SECS: u64 = 10 * 60;
pub const MAX_TIMEOUT_SECS: u64 = 30 * 60;
const MIN_TIMEOUT_SECS: u64 = 10;
/// An answer's files are deleted this long after it.
pub const FILE_TTL_MS: u64 = 10 * 60 * 1000;
/// A settled request whose agent never asked for the outcome is forgotten
/// after this long (its files keep their own time).
const OUTCOME_KEEP_MS: u64 = 5 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq)]
enum Outcome {
    Waiting,
    /// The file of each field.
    Answered(BTreeMap<String, PathBuf>),
    Declined,
    Expired,
}

struct Entry {
    meta: SecretRequestMeta,
    outcome: Outcome,
    /// When it was answered, declined or expired.
    settled_ms: u64,
    /// The ring it set on the pane, to clear only that one.
    ring: String,
}

/// The folder of one answer, until it is deleted.
struct Files {
    agent: String,
    dir: PathBuf,
    delete_ms: u64,
}

#[derive(Default)]
pub struct Secrets {
    list: Vec<Entry>,
    files: Vec<Files>,
    next_id: u64,
}

/// `<state>/secrets/<env>`: this daemon's folder for answers.
pub fn root_for(state_dir: &Path, env: &str) -> PathBuf {
    state_dir
        .join("secrets")
        .join(super::scratch::env_component(env))
}

/// Delete `root` and whatever is in it; a link is removed, not followed.
/// Nothing is created.
pub fn wipe(root: &Path) {
    match fs::symlink_metadata(root) {
        Ok(meta) if meta.is_dir() => {
            let _ = fs::remove_dir_all(root);
        }
        Ok(_) => {
            let _ = fs::remove_file(root);
        }
        Err(_) => {}
    }
}

fn plain(text: &str, max: usize) -> String {
    text.trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect::<String>()
        .trim()
        .to_string()
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME
        && name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

/// The fields as asked, checked: 1-4, unique `[a-z0-9_]` names, a label each.
fn checked_fields(fields: Vec<SecretField>) -> Result<Vec<SecretField>, String> {
    if fields.is_empty() || fields.len() > MAX_FIELDS {
        return Err(format!("ask for 1 to {MAX_FIELDS} fields"));
    }
    let mut out: Vec<SecretField> = Vec::with_capacity(fields.len());
    for field in fields {
        if !valid_name(&field.name) {
            return Err(format!(
                "a field name is 1 to {MAX_NAME} characters of a-z, 0-9 and _"
            ));
        }
        if out.iter().any(|f| f.name == field.name) {
            return Err(format!("the field name {} is used twice", field.name));
        }
        let label = plain(&field.label, MAX_LABEL);
        if label.is_empty() {
            return Err(format!("the field {} needs a label", field.name));
        }
        out.push(SecretField {
            name: field.name,
            label,
        });
    }
    Ok(out)
}

fn open_dir(at: impl AsFd, name: impl rustix::path::Arg) -> io::Result<OwnedFd> {
    Ok(openat(
        at,
        name,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    )?)
}

/// Create `name` in `dir` for this user only (0600) and write `bytes`. It
/// must not exist yet, and a link in its place is refused, not followed.
pub(super) fn write_file(dir: &OwnedFd, name: &str, bytes: &[u8]) -> io::Result<()> {
    let fd = openat(
        dir,
        name,
        OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )?;
    // The umask could only take bits away; make it exactly 0600.
    rustix::fs::fchmod(&fd, Mode::RUSR | Mode::WUSR)?;
    let mut file = File::from(fd);
    file.write_all(bytes)?;
    file.flush()
}

/// Make `root` (and its parent) private, then a new folder `request` in it
/// with one file per value. A folder that is already there, or a link, is
/// refused. On a failure nothing of the request is left.
pub(super) fn write_answer(
    root: &Path,
    request: &str,
    values: &BTreeMap<String, SecretValue>,
) -> io::Result<BTreeMap<String, PathBuf>> {
    let parent = root
        .parent()
        .ok_or_else(|| io::Error::other("no secrets folder"))?;
    let mut builder = fs::DirBuilder::new();
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.recursive(true).create(root)?;
    super::scratch::private(parent)?;
    super::scratch::private(root)?;
    let root_fd = open_dir(CWD, root)?;
    mkdirat(&root_fd, request, Mode::RWXU)?;
    let dir = root.join(request);
    let written = (|| {
        let dir_fd = open_dir(&root_fd, request)?;
        rustix::fs::fchmod(&dir_fd, Mode::RWXU)?;
        let mut files = BTreeMap::new();
        for (name, value) in values {
            write_file(&dir_fd, name, value.expose())?;
            files.insert(name.clone(), dir.join(name));
        }
        Ok(files)
    })();
    if written.is_err() {
        let _ = fs::remove_dir_all(&dir);
    }
    written
}

impl Server {
    /// The requests waiting for a person, oldest first.
    fn secret_metas(&self) -> Vec<SecretRequestMeta> {
        self.secrets
            .list
            .iter()
            .filter(|e| e.outcome == Outcome::Waiting)
            .map(|e| {
                let mut meta = e.meta.clone();
                meta.pane = self.pane_of(&meta.agent);
                meta
            })
            .collect()
    }

    pub(super) fn send_secrets_to(&mut self, client: ClientId) {
        let secrets = self.secret_metas();
        self.send_to(client, ServerMsg::Secrets { secrets });
    }

    fn publish_secrets(&mut self) {
        let clients: Vec<ClientId> = self.watchers.subscribers.iter().copied().collect();
        for client in clients {
            if self.has_client(client) {
                self.send_secrets_to(client);
            }
        }
    }

    fn secret_notice(&mut self, pane: PaneId, level: &str, text: String) {
        self.agent_emit(
            pane,
            vec![json!({"kind": "notice", "level": level, "text": text})],
        );
    }

    /// The request's ring goes once it is settled, if it is still the one it
    /// set and no permission request waits behind it.
    fn secret_unring(&mut self, agent: &str, ring: &str) {
        let Some(pane) = self.pane_of(agent) else {
            return;
        };
        let Some(p) = self.panes.get_mut(&pane) else {
            return;
        };
        let (busy, pending) = p
            .agent
            .as_deref()
            .map_or((false, false), |a| (a.busy, !a.pending.is_empty()));
        if pending
            || !p
                .ring
                .as_ref()
                .is_some_and(|r| r.kind == RingKind::Attention && r.message == ring)
        {
            return;
        }
        p.ring = None;
        if busy {
            p.state = AgentState::Working;
            p.working = true;
        }
        self.publish_state();
    }

    fn labels(fields: &[SecretField]) -> String {
        fields
            .iter()
            .map(|f| f.label.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    }

    /// `secret_ask`: the thread of pane `from` asks the person for
    /// values. Creates a card and a ring, nothing else.
    pub fn secret_request(
        &mut self,
        from: Option<PaneId>,
        fields: Vec<SecretField>,
        reason: String,
        timeout_secs: Option<u64>,
    ) -> Result<Value, String> {
        const ONLY: &str = "only an agent thread can ask for a secret, for itself";
        let pane = from.ok_or(ONLY)?;
        let agent = self
            .panes
            .get(&pane)
            .and_then(|p| p.agent.as_deref())
            .ok_or(ONLY)?;
        if agent.profile.is_some() {
            return Err("a profile session cannot ask for secrets".into());
        }
        let agent = agent.id.clone();
        if self.archived(pane) {
            return Err("this thread is archived".into());
        }
        let fields = checked_fields(fields)?;
        let reason = plain(&reason, MAX_REASON);
        if reason.is_empty() {
            return Err("say in one sentence why you need it (reason)".into());
        }
        if self
            .secrets
            .list
            .iter()
            .any(|e| e.meta.agent == agent && e.outcome == Outcome::Waiting)
        {
            return Err(
                "this thread already has a secret request waiting for the person; \
                 wait for its answer before asking again"
                    .into(),
            );
        }
        let timeout = timeout_secs
            .unwrap_or(DEFAULT_TIMEOUT_SECS)
            .clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS);
        let now = self.wall_ms();
        let id = super::proposals::next_request_id(&mut self.secrets.next_id, now);
        let labels = Self::labels(&fields);
        let ring = format!("Asks for a secret: {labels}");
        self.secrets.list.push(Entry {
            meta: SecretRequestMeta {
                id,
                agent,
                pane: Some(pane),
                fields,
                reason,
                created_ms: now,
                expires_ms: now + timeout * 1000,
            },
            outcome: Outcome::Waiting,
            settled_ms: 0,
            ring: ring.clone(),
        });
        self.secret_notice(
            pane,
            "info",
            format!(
                "Asked you for a secret ({labels}). Answer it in the card: the value goes to a \
                 private file, not into this thread."
            ),
        );
        if let Some(p) = self.panes.get_mut(&pane) {
            p.set_ring(RingKind::Attention, ring);
        }
        self.publish_state();
        self.fire(pane);
        self.publish_secrets();
        Ok(json!({ "ok": true, "id": id, "timeout_secs": timeout }))
    }

    fn secret_index(&self, id: u64) -> Option<usize> {
        self.secrets.list.iter().position(|e| e.meta.id == id)
    }

    /// `secret_status`: where request `id` of pane `from` stands. A settled
    /// outcome is told once.
    pub fn secret_status(&mut self, from: Option<PaneId>, id: u64) -> Result<Value, String> {
        let missing = || format!("no secret request {id} for this thread");
        let pane = from.ok_or_else(missing)?;
        let agent = self
            .panes
            .get(&pane)
            .and_then(|p| p.agent.as_deref())
            .map(|a| a.id.clone())
            .ok_or_else(missing)?;
        self.secrets_prune();
        let at = self
            .secret_index(id)
            .filter(|&at| self.secrets.list[at].meta.agent == agent)
            .ok_or_else(missing)?;
        let entry = &self.secrets.list[at];
        let reply = match &entry.outcome {
            Outcome::Waiting => {
                return Ok(json!({
                    "ok": true, "state": "waiting", "expires_ms": entry.meta.expires_ms,
                }));
            }
            Outcome::Answered(files) => json!({
                "ok": true, "state": "answered", "files": files,
                "deleted_in_secs": FILE_TTL_MS.saturating_sub(self.wall_ms().saturating_sub(entry.settled_ms)) / 1000,
            }),
            Outcome::Declined => json!({ "ok": true, "state": "declined" }),
            Outcome::Expired => json!({ "ok": true, "state": "expired" }),
        };
        self.secrets.list.remove(at);
        Ok(reply)
    }

    /// A person answers request `id`: every field gets its value, written to
    /// its file now. The values are dropped (and zeroed) when this returns.
    pub fn secret_answer(
        &mut self,
        id: u64,
        values: BTreeMap<String, SecretValue>,
    ) -> Result<Value, String> {
        self.secrets_prune();
        let at = self
            .secret_index(id)
            .filter(|&at| self.secrets.list[at].outcome == Outcome::Waiting)
            .ok_or_else(|| {
                format!("no secret request {id} waiting (answered, declined or expired)")
            })?;
        let entry = &self.secrets.list[at];
        let agent = entry.meta.agent.clone();
        let fields = entry.meta.fields.clone();
        if values.len() != fields.len() || fields.iter().any(|f| !values.contains_key(&f.name)) {
            return Err("the answer does not match the fields asked for".into());
        }
        for field in &fields {
            let value = values[&field.name].expose();
            if value.is_empty() {
                return Err(format!("{} is empty", field.label));
            }
            if value.len() > MAX_VALUE {
                return Err(format!(
                    "{} is longer than {} KiB",
                    field.label,
                    MAX_VALUE / 1024
                ));
            }
        }
        let files = write_answer(&self.secrets_root, &id.to_string(), &values).map_err(|e| {
            // An io error names the path and the cause, never what was written.
            format!("could not write the secret files: {e}")
        })?;
        drop(values);
        let now = self.wall_ms();
        let dir = self.secrets_root.join(id.to_string());
        let entry = &mut self.secrets.list[at];
        entry.outcome = Outcome::Answered(files);
        entry.settled_ms = now;
        let ring = entry.ring.clone();
        self.secrets.files.push(Files {
            agent: agent.clone(),
            dir,
            delete_ms: now + FILE_TTL_MS,
        });
        if let Some(pane) = self.pane_of(&agent) {
            self.secret_notice(
                pane,
                "info",
                format!(
                    "You gave {} in a private file; it is deleted in {} minutes.",
                    Self::labels(&fields),
                    FILE_TTL_MS / 60_000
                ),
            );
        }
        self.secret_unring(&agent, &ring);
        self.publish_secrets();
        Ok(json!({ "ok": true }))
    }

    /// A person declines request `id`; the agent's tool call is told.
    pub fn secret_decline(&mut self, id: u64) -> Result<(), String> {
        let at = self
            .secret_index(id)
            .filter(|&at| self.secrets.list[at].outcome == Outcome::Waiting)
            .ok_or_else(|| {
                format!("no secret request {id} waiting (answered, declined or expired)")
            })?;
        let now = self.wall_ms();
        let entry = &mut self.secrets.list[at];
        entry.outcome = Outcome::Declined;
        entry.settled_ms = now;
        let (agent, ring) = (entry.meta.agent.clone(), entry.ring.clone());
        if let Some(pane) = self.pane_of(&agent) {
            self.secret_notice(pane, "info", "You declined the secret request.".into());
        }
        self.secret_unring(&agent, &ring);
        self.publish_secrets();
        Ok(())
    }

    /// Expire unanswered requests, forget old outcomes, and delete files
    /// past their time or of a thread that is gone or archived.
    pub(super) fn secrets_prune(&mut self) {
        if self.secrets.list.is_empty() && self.secrets.files.is_empty() {
            return;
        }
        let now = self.wall_ms();
        let live = |s: &Server, agent: &str| s.pane_of(agent).is_some_and(|p| !s.archived(p));
        let mut changed = false;
        let expired: Vec<usize> = (self.secrets.list.iter().enumerate())
            .filter(|(_, e)| e.outcome == Outcome::Waiting && now >= e.meta.expires_ms)
            .map(|(at, _)| at)
            .collect();
        for at in expired {
            let entry = &mut self.secrets.list[at];
            entry.outcome = Outcome::Expired;
            entry.settled_ms = now;
            let (agent, ring) = (entry.meta.agent.clone(), entry.ring.clone());
            if let Some(pane) = self.pane_of(&agent) {
                self.secret_notice(
                    pane,
                    "warn",
                    "The secret request timed out without an answer.".into(),
                );
            }
            self.secret_unring(&agent, &ring);
            changed = true;
        }
        let keep: Vec<bool> = self
            .secrets
            .list
            .iter()
            .map(|e| {
                live(self, &e.meta.agent)
                    && (e.outcome == Outcome::Waiting
                        || now.saturating_sub(e.settled_ms) < OUTCOME_KEEP_MS)
            })
            .collect();
        let before = self.secrets.list.len();
        let mut keep = keep.into_iter();
        self.secrets.list.retain(|_| keep.next().unwrap_or(false));
        changed |= self.secrets.list.len() != before;
        let gone: Vec<bool> = self
            .secrets
            .files
            .iter()
            .map(|f| now >= f.delete_ms || !live(self, &f.agent))
            .collect();
        let mut gone = gone.into_iter();
        self.secrets.files.retain(|f| {
            let delete = gone.next().unwrap_or(true);
            if delete {
                wipe(&f.dir);
            }
            !delete
        });
        if changed {
            self.publish_secrets();
        }
    }

    /// The threads `agents` were archived or purged: their requests and
    /// files go now.
    pub(super) fn secrets_forget(&mut self, agents: &[String]) {
        let before = self.secrets.list.len();
        self.secrets
            .list
            .retain(|e| !agents.contains(&e.meta.agent));
        self.secrets.files.retain(|f| {
            let delete = agents.contains(&f.agent);
            if delete {
                wipe(&f.dir);
            }
            !delete
        });
        if self.secrets.list.len() != before {
            self.publish_secrets();
        }
    }

    /// Purged history: those threads' requests and files (`None`: all).
    pub(super) fn secrets_forget_all(&mut self, agents: Option<&[String]>) {
        match agents {
            Some(agents) => self.secrets_forget(agents),
            None => {
                let mut all: Vec<String> = self
                    .secrets
                    .list
                    .iter()
                    .map(|e| e.meta.agent.clone())
                    .chain(self.secrets.files.iter().map(|f| f.agent.clone()))
                    .collect();
                all.sort_unstable();
                all.dedup();
                self.secrets_forget(&all);
            }
        }
    }
}

#[cfg(test)]
#[path = "secrets_tests.rs"]
mod tests;
