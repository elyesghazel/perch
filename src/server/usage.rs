//! The plan usage of every account, and spending a free limit reset (#65).
//!
//! The numbers come from the agent processes (`agent/usage.rs`). Agents with
//! the same provider, program and environment are one account (another
//! `CODEX_HOME` is another one); the newest report of an account wins.
//! Spending a reset can't be undone and costs the account something, so only a
//! full-scope client outside every pane may ask, naming the account and the
//! count it saw; there is no legacy, CLI or MCP path, and perch never spends
//! one by itself. One attempt runs per account at a time, and an attempt that
//! got no definite answer is repeated with the same idempotency key to that
//! account only, so a lost reply can't spend a second reset.
//!
//! Every enabled agent preset is an account with a row from the start, and the
//! last known numbers survive a restart (#135). The Usage popup asks for a
//! read (`usage_refresh`): an account without a running agent is read by a
//! short-lived provider process (`usage_probe.rs`), at most once every
//! `PROBE_EVERY_MS` and one at a time per account, and shows the age of what
//! it knows. Only windows and their age are kept on disk, under a hash of the
//! account's identity, never its environment.
//!
//! Which sign-in each Claude and Codex account uses (`usage_probe::identity`)
//! is read as soon as the account appears, so every report carries it from
//! the daemon's start, and again with the popup's reads, at most once every
//! `IDENTIFY_EVERY_MS` and one at a time per account, agent or not. Only its
//! hash is kept, in memory only, and sent to clients, which show one login
//! once across environments with it. It is never written to disk: a hash of
//! an email can be matched against a guess.

use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

use super::agent::AgentSpec;
use super::agent::usage::UsageReport;
use super::handoff::provider_name;
use super::state::Server;
use super::{ServerEvent, usage_probe};
use crate::layout::PaneId;
use crate::proto::{ProviderUsage, ResetAttempt, ResetState, UsageWindow};

/// The only provider whose protocol lets a client spend a reset.
const RESETS: &str = "codex";
/// An answer later than this is reported as missing.
const ANSWER_MS: u64 = 60_000;
/// The shortest time between two reads of one account without an agent.
const PROBE_EVERY_MS: u64 = 300_000;
/// Most provider processes reading usage at once.
const MAX_PROBES: usize = 2;
/// The shortest time between two reads of an account's sign-in: as for its
/// usage, so a new sign-in shows at the next read.
const IDENTIFY_EVERY_MS: u64 = PROBE_EVERY_MS;
/// Most provider processes reading a sign-in at once.
const MAX_IDENTIFY: usize = 2;
/// The largest usage file that is read.
const MAX_FILE: u64 = 1 << 20;

/// The agent process a report came from: only it can spend that account's
/// resets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Source {
    pane: PaneId,
    generation: u64,
}

/// What makes two agents the same account.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Account {
    provider: String,
    program: Vec<String>,
    env: Vec<(String, String)>,
}

impl Account {
    fn of(spec: &AgentSpec) -> Self {
        Self {
            provider: spec.provider.clone(),
            program: spec.program.clone(),
            env: spec.env.clone(),
        }
    }

    fn is(&self, spec: &AgentSpec) -> bool {
        self.provider == spec.provider && self.program == spec.program && self.env == spec.env
    }
}

struct Entry {
    account: Account,
    usage: ProviderUsage,
    source: Option<Source>,
    /// The attempt sent and not definitely answered: who it went to and when
    /// it is given up on (None once given up).
    attempt: Option<(Source, Option<u64>)>,
    /// The idempotency key to repeat until an attempt is definitely answered.
    key: Option<String>,
    /// What the file keeps this account under.
    stable: String,
    /// Created for an agent preset (not just by an agent's report): it goes
    /// when its preset does and no agent uses the account any more.
    listed: bool,
}

/// What the file keeps of one account.
#[derive(Clone, Serialize, Deserialize)]
struct Stored {
    key: String,
    windows: Vec<UsageWindow>,
    updated_at: u64,
}

#[derive(Default, Serialize, Deserialize)]
struct File {
    #[serde(default)]
    accounts: Vec<Stored>,
}

/// One entry per enabled agent preset account and per account that reported,
/// in the order they first appeared. Accounts come from presets, so there are
/// only a few.
#[derive(Default)]
pub(super) struct UsageBook {
    accounts: Vec<Entry>,
    /// The file the last known numbers live in; none in tests that don't ask
    /// for one.
    path: Option<PathBuf>,
    /// Read from the file and not yet matched to an account.
    stored: Vec<Stored>,
    /// The accounts of the presets as last looked at.
    synced: Vec<String>,
    /// The presets were looked at once: later changes are news to clients.
    seeded: bool,
    /// When a read without an agent last started, per account (ms). Kept by
    /// the account's file key, not by its row, so a row that goes and comes
    /// back with a preset edit keeps its five minutes.
    asked: HashMap<String, u64>,
    /// The reads out right now and when each started (ms): one provider
    /// process per account, whether or not its row still exists.
    reading: HashMap<String, u64>,
    /// When a sign-in read last started, per account file key (ms).
    identify_asked: HashMap<String, u64>,
    /// The sign-in reads out right now, per account file key, with the number
    /// of each: an answer with another number is stale and dropped.
    identifying: HashMap<String, u64>,
    /// The last sign-in hash read per account file key, for a row that goes
    /// and comes back with a preset edit.
    identities: HashMap<String, String>,
    /// Sign-in reads started so far, to number them.
    identity_reads: u64,
    /// Sign-in terminals (`SetupSignIn`) still open.
    pub(super) sign_ins: std::collections::HashSet<PaneId>,
}

/// The name an account is kept under on disk: a hash, so that the
/// environment's values (which can be keys) are never written.
fn fingerprint(account: &Account) -> String {
    let mut hash = Sha256::new();
    for part in std::iter::once(&account.provider).chain(&account.program) {
        hash.update(part.as_bytes());
        hash.update([0]);
    }
    for (name, value) in &account.env {
        hash.update(name.as_bytes());
        hash.update([1]);
        hash.update(value.as_bytes());
        hash.update([0]);
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

impl UsageBook {
    /// The book kept in `path`; a missing or invalid file is an empty book.
    pub(super) fn open(path: PathBuf) -> Self {
        let stored = std::fs::File::open(&path)
            .and_then(|file| {
                use std::io::Read;
                let mut text = String::new();
                file.take(MAX_FILE).read_to_string(&mut text)?;
                Ok(text)
            })
            .ok()
            .and_then(|text| serde_json::from_str::<File>(&text).ok())
            .map(|file| file.accounts)
            .unwrap_or_default();
        Self {
            path: Some(path),
            stored,
            ..Self::default()
        }
    }

    /// A new entry for `account` with what the file knows of it.
    fn add(&mut self, account: Account, id: String, label: String) -> usize {
        let stable = fingerprint(&account);
        let mut usage = ProviderUsage {
            provider: account.provider.clone(),
            account: id,
            label,
            identity: self.identities.get(&stable).cloned(),
            ..ProviderUsage::default()
        };
        if let Some(at) = self.stored.iter().position(|s| s.key == stable) {
            let stored = self.stored.swap_remove(at);
            usage.windows = stored.windows;
            usage.updated_at = stored.updated_at;
        }
        self.accounts.push(Entry {
            usage,
            account,
            source: None,
            attempt: None,
            key: None,
            stable,
            listed: false,
        });
        self.accounts.len() - 1
    }

    /// Write what is known, 0600. Best effort: the numbers are only a cache.
    fn save(&self) {
        let Some(path) = &self.path else { return };
        let accounts = self
            .accounts
            .iter()
            .filter(|e| e.usage.updated_at > 0)
            .map(|e| Stored {
                key: e.stable.clone(),
                windows: e.usage.windows.clone(),
                updated_at: e.usage.updated_at,
            })
            .collect();
        let saved = serde_json::to_string_pretty(&File { accounts })
            .map_err(anyhow::Error::from)
            .and_then(|text| super::remote_access::write_private(path, &text));
        if let Err(error) = saved {
            eprintln!("perch: could not save the usage numbers: {error:#}");
        }
    }
}

impl Entry {
    fn finish(&mut self, state: ResetState, message: &str) {
        self.usage.reset = Some(ResetAttempt {
            state,
            message: message.into(),
        });
    }
}

fn new_id() -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| format!("no random bytes: {e}"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn new_key() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|e| format!("no random bytes: {e}"))?;
    // A version 4 UUID, which is what Codex recommends.
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

impl Server {
    /// An exhausted account stays unavailable until its known reset time.
    pub(super) fn delegation_limited(&self, spec: &AgentSpec) -> Option<bool> {
        let now = self.wall_ms() / 1000;
        let account = Account::of(spec);
        let parked = self.panes.values().any(|pane| {
            pane.agent.as_ref().is_some_and(|agent| {
                account.is(&agent.spec)
                    && agent
                        .limit
                        .as_ref()
                        .is_some_and(|limit| limit.resets_at.is_none_or(|reset| reset > now))
            })
        });
        if parked {
            return Some(true);
        }
        let entry = self
            .usage
            .accounts
            .iter()
            .find(|entry| entry.account.is(spec))?;
        Some(
            entry.usage.windows.iter().any(|window| {
                window.used >= 100 && window.resets_at.is_none_or(|reset| reset > now)
            }),
        )
    }

    /// The accounts and their agents, for the state message.
    pub(super) fn usage_list(&self) -> Vec<ProviderUsage> {
        self.usage
            .accounts
            .iter()
            .map(|entry| {
                let mut agents: Vec<PaneId> = self
                    .panes
                    .iter()
                    .filter(|(_, p)| {
                        p.agent
                            .as_deref()
                            .is_some_and(|a| entry.account.is(&a.spec))
                    })
                    .map(|(&id, _)| id)
                    .collect();
                agents.sort_unstable();
                ProviderUsage {
                    agents,
                    ..entry.usage.clone()
                }
            })
            .collect()
    }

    /// Take what the agent in `pane` last reported about its plan. New numbers
    /// go out with the next refresh, so a flood of usage lines costs no state
    /// broadcast per line; only the answer to a reset is published at once.
    pub(super) fn usage_take(&mut self, pane: PaneId) {
        let Ok(agent) = self.agent_mut(pane) else {
            return;
        };
        let report = agent.usage_report.take();
        let answer = agent.reset_answer.take();
        if report.is_none() && answer.is_none() {
            return;
        }
        let account = Account::of(&agent.spec);
        let label = agent.preset.clone();
        let source = Source {
            pane,
            generation: agent.generation,
        };
        let answered = answer.is_some_and(|answer| self.reset_answered(source, answer));
        if let Some(report) = report {
            self.usage_report(account, label, source, report);
        }
        if answered {
            self.publish_state();
        }
    }

    fn usage_report(
        &mut self,
        account: Account,
        label: String,
        source: Source,
        report: UsageReport,
    ) {
        let now = self.wall_ms() / 1000;
        let at = match self
            .usage
            .accounts
            .iter()
            .position(|e| e.account == account)
        {
            Some(at) => at,
            None => {
                // Without random bytes there is no id to name it by.
                let Ok(id) = new_id() else {
                    return;
                };
                self.usage.add(account, id, String::new())
            }
        };
        let entry = &mut self.usage.accounts[at];
        let before = entry.usage.clone();
        entry.usage.label = label;
        if report.whole {
            entry.usage.windows = report.windows;
            entry.usage.resets = report.resets;
            entry.source = Some(source);
        } else {
            for new in report.windows {
                match entry.usage.windows.iter_mut().find(|w| w.kind == new.kind) {
                    Some(old) => *old = new,
                    None => entry.usage.windows.push(new),
                }
            }
        }
        if entry.usage.windows != before.windows || entry.usage.resets != before.resets {
            entry.usage.updated_at = now;
            entry.usage.note = None;
            self.usage.save();
        }
    }

    /// Spend one free limit reset of `provider`'s `account`. `expect` is the
    /// count the person saw when confirming. The caller made sure the client
    /// is full scope and outside every pane.
    pub fn usage_reset(
        &mut self,
        provider: &str,
        account: &str,
        expect: u32,
    ) -> Result<(), String> {
        let name = provider_name(provider);
        if provider != RESETS {
            return Err(format!("{name} doesn't let perch spend limit resets"));
        }
        let now = self.wall_ms();
        let at = self
            .usage
            .accounts
            .iter()
            .position(|e| e.account.provider == provider && e.usage.account == account)
            .ok_or_else(|| format!("that {name} account is no longer known: look again"))?;
        let entry = &self.usage.accounts[at];
        if matches!(entry.attempt, Some((_, Some(_)))) {
            return Err("a reset is already being used".into());
        }
        let count = entry.usage.resets.unwrap_or(0);
        if count == 0 {
            return Err(format!("{name} has no free reset to use"));
        }
        if count != expect {
            return Err(format!(
                "the number of free resets is now {count}: look again before using one"
            ));
        }
        let source = entry
            .source
            .filter(|s| {
                self.panes
                    .get(&s.pane)
                    .and_then(|p| p.agent.as_deref())
                    .is_some_and(|a| a.generation == s.generation && entry.account.is(&a.spec))
            })
            .ok_or_else(|| {
                format!("the {name} agent that reported the resets is gone: prompt one first")
            })?;
        let key = match entry.key.clone() {
            Some(key) => key,
            None => new_key()?,
        };
        self.agent_mut(source.pane)?.codex_reset_limits(&key)?;
        let entry = &mut self.usage.accounts[at];
        entry.key = Some(key);
        entry.attempt = Some((source, Some(now + ANSWER_MS)));
        entry.finish(ResetState::Pending, "Using a free reset…");
        self.agent_emit(
            source.pane,
            vec![json!({"kind": "notice", "level": "info",
                "text": "Using one free usage limit reset."})],
        );
        self.publish_state();
        Ok(())
    }

    fn reset_answered(&mut self, source: Source, answer: Result<String, String>) -> bool {
        let Some(entry) = self
            .usage
            .accounts
            .iter_mut()
            .find(|e| e.attempt.is_some_and(|(to, _)| to == source))
        else {
            return false;
        };
        let account = entry.account.clone();
        entry.attempt = None;
        let (state, message, resume) = match answer.as_deref() {
            Ok("reset" | "alreadyRedeemed") => {
                entry.key = None;
                entry.usage.resets = entry.usage.resets.map(|n| n.saturating_sub(1));
                (ResetState::Done, "Limit reset used.".to_string(), true)
            }
            Ok("nothingToReset") => {
                entry.key = None;
                (
                    ResetState::Failed,
                    "Nothing to reset right now: no reset was used.".into(),
                    false,
                )
            }
            Ok("noCredit") => {
                entry.key = None;
                entry.usage.resets = Some(0);
                (
                    ResetState::Failed,
                    "There is no free reset left.".into(),
                    false,
                )
            }
            // No definite answer: the key stays, so trying again repeats
            // this attempt.
            Ok(other) => (
                ResetState::Failed,
                format!("Codex answered '{other}'. Trying again repeats the same attempt."),
                false,
            ),
            Err(error) => (
                ResetState::Failed,
                format!("Codex could not use a reset: {error}"),
                false,
            ),
        };
        entry.finish(state, &message);
        let level = if resume { "info" } else { "warn" };
        self.agent_emit(
            source.pane,
            vec![json!({"kind": "notice", "level": level, "text": message})],
        );
        if resume {
            self.resume_after_reset(&account);
        }
        true
    }

    /// Resume the agents parked on the account whose limit was just reset.
    /// Codex has no mode perch refuses to resume.
    fn resume_after_reset(&mut self, account: &Account) {
        let parked: Vec<PaneId> = self
            .panes
            .iter()
            .filter(|(_, p)| {
                p.agent.as_deref().is_some_and(|a| {
                    account.is(&a.spec)
                        && a.limit
                            .as_ref()
                            .is_some_and(|l| l.provider == account.provider)
                })
            })
            .map(|(&id, _)| id)
            .collect();
        for pane in parked {
            if let Err(error) = self.agent_resume(pane, false) {
                self.agent_emit(
                    pane,
                    vec![json!({"kind": "notice", "level": "error",
                        "text": format!("could not resume after the reset: {error}")})],
                );
            }
        }
    }

    /// Give every enabled agent preset an account of its own, and drop the
    /// accounts of presets that are gone once no agent uses them. An account
    /// only an agent reported (started outside any preset) is never dropped:
    /// it keeps its numbers until the daemon restarts. True when the list
    /// changed.
    fn usage_sync(&mut self) -> bool {
        let mut wanted: Vec<(Account, String)> = Vec::new();
        for preset in self.cfg.presets.iter().filter(|p| !p.disabled) {
            let Some(provider) = preset
                .agent
                .clone()
                .filter(|p| matches!(p.as_str(), "claude" | "codex" | "acp"))
            else {
                continue;
            };
            let account = Account::of(&self.agent_spec(preset, provider, None, None));
            if !wanted.iter().any(|(known, _)| *known == account) {
                wanted.push((account, preset.name.clone()));
            }
        }
        let keys: Vec<String> = wanted.iter().map(|(a, _)| fingerprint(a)).collect();
        if keys == self.usage.synced {
            return false;
        }
        self.usage.synced = keys;
        let mut changed = false;
        for (account, label) in &wanted {
            if let Some(entry) = self
                .usage
                .accounts
                .iter_mut()
                .find(|e| e.account == *account)
            {
                entry.listed = true;
                continue;
            }
            // Without random bytes there is no id to name it by.
            let Ok(id) = new_id() else { continue };
            let at = self.usage.add(account.clone(), id, label.clone());
            self.usage.accounts[at].listed = true;
            changed = true;
            if account.provider == "acp" {
                self.usage.accounts[at].usage.note =
                    Some("This provider doesn't report usage.".into());
            }
        }
        let in_use = |account: &Account, server: &Server| {
            server
                .panes
                .values()
                .any(|p| p.agent.as_deref().is_some_and(|a| account.is(&a.spec)))
        };
        let gone: Vec<bool> = self
            .usage
            .accounts
            .iter()
            .map(|e| {
                e.listed
                    && !wanted.iter().any(|(a, _)| *a == e.account)
                    && !in_use(&e.account, self)
            })
            .collect();
        changed |= gone.contains(&true);
        let mut gone = gone.into_iter();
        self.usage
            .accounts
            .retain(|_| !gone.next().unwrap_or(false));
        changed
    }

    /// An agent process of `account` is running: its own numbers are used.
    fn usage_agent_running(&self, account: &Account) -> bool {
        self.panes.values().any(|p| {
            p.agent
                .as_deref()
                .is_some_and(|a| account.is(&a.spec) && a.running())
        })
    }

    /// The Usage popup opened: read every account without a running agent that
    /// wasn't read in the last `PROBE_EVERY_MS`. A read is a short-lived
    /// provider process on its own thread; its answer comes back as
    /// `ServerEvent::UsageProbe`.
    pub(super) fn usage_refresh(&mut self) {
        let changed = self.usage_sync();
        let now = self.wall_ms();
        self.usage_identify(now, true);
        for at in 0..self.usage.accounts.len() {
            let entry = &self.usage.accounts[at];
            let due = !self.usage.reading.contains_key(&entry.stable)
                && self
                    .usage
                    .asked
                    .get(&entry.stable)
                    .is_none_or(|t| now >= t + PROBE_EVERY_MS);
            if !due
                || self.usage.reading.len() >= MAX_PROBES
                || !matches!(entry.account.provider.as_str(), "claude" | "codex")
                || self.usage_agent_running(&entry.account)
            {
                continue;
            }
            let Some(program) = entry.account.program.first().cloned() else {
                continue;
            };
            let provider = entry.account.provider.clone();
            let env = entry.account.env.clone();
            let key = entry.stable.clone();
            let events = self.events.clone();
            let answer_to = key.clone();
            let spawned = std::thread::Builder::new()
                .name("usage-probe".into())
                .spawn(move || {
                    // Whatever happens, the answer comes back: it is what
                    // ends the read.
                    let result = catch_unwind(AssertUnwindSafe(|| {
                        usage_probe::read(&provider, &program, &env, usage_probe::TIMEOUT)
                    }))
                    .unwrap_or_else(|_| Err("the read stopped unexpectedly".into()));
                    let _ = events.send(ServerEvent::UsageProbe(answer_to, result));
                });
            if spawned.is_ok() {
                self.usage.reading.insert(key.clone(), now);
                self.usage.asked.insert(key, now);
            }
        }
        if changed {
            self.publish_state();
        }
    }

    /// Ask which sign-in every Claude and Codex account uses, where that is
    /// due: for an account never asked, and with `again` for one last asked
    /// `IDENTIFY_EVERY_MS` ago. Running agents don't matter: they never say.
    fn usage_identify(&mut self, now: u64, again: bool) {
        for at in 0..self.usage.accounts.len() {
            let entry = &self.usage.accounts[at];
            let due = !self.usage.identifying.contains_key(&entry.stable)
                && self
                    .usage
                    .identify_asked
                    .get(&entry.stable)
                    .is_none_or(|t| again && now >= t + IDENTIFY_EVERY_MS);
            if !due
                || self.usage.identifying.len() >= MAX_IDENTIFY
                || !matches!(entry.account.provider.as_str(), "claude" | "codex")
            {
                continue;
            }
            let Some(program) = entry.account.program.first().cloned() else {
                continue;
            };
            let provider = entry.account.provider.clone();
            let env = entry.account.env.clone();
            let key = entry.stable.clone();
            let events = self.events.clone();
            let answer_to = key.clone();
            self.usage.identity_reads += 1;
            let read = self.usage.identity_reads;
            let spawned = std::thread::Builder::new()
                .name("usage-identity".into())
                .spawn(move || {
                    let result = catch_unwind(AssertUnwindSafe(|| {
                        usage_probe::identity(&provider, &program, &env, usage_probe::TIMEOUT)
                    }))
                    .unwrap_or_else(|_| Err("the read stopped unexpectedly".into()));
                    let _ = events.send(ServerEvent::UsageIdentity(answer_to, read, result));
                });
            if spawned.is_ok() {
                self.usage.identifying.insert(key.clone(), read);
                self.usage.identify_asked.insert(key, now);
            }
        }
    }

    /// A sign-in read finished. Without an answer the account has no
    /// identity, and is shown once per environment.
    pub(super) fn usage_identified(
        &mut self,
        key: &str,
        read: u64,
        result: Result<Option<String>, String>,
    ) {
        if self.usage.identifying.get(key) != Some(&read) {
            return;
        }
        self.usage.identifying.remove(key);
        let identity = result.ok().flatten();
        match &identity {
            Some(hash) => self.usage.identities.insert(key.to_string(), hash.clone()),
            None => self.usage.identities.remove(key),
        };
        let mut changed = false;
        for entry in self.usage.accounts.iter_mut().filter(|e| e.stable == key) {
            changed |= entry.usage.identity != identity;
            entry.usage.identity = identity.clone();
        }
        if changed {
            self.publish_state();
        }
    }

    /// Forget the sign-in of the account `key`, or of all of them: a sign-in
    /// may have changed. It is read again right away, and its reads
    /// out now are dropped. Other accounts keep theirs.
    pub(super) fn usage_forget_sign_ins(&mut self, key: Option<&str>) {
        let book = &mut self.usage;
        match key {
            Some(key) => {
                book.identities.remove(key);
                book.identify_asked.remove(key);
                book.identifying.remove(key);
            }
            None => {
                book.identities.clear();
                book.identify_asked.clear();
                book.identifying.clear();
            }
        }
        let mut changed = false;
        for entry in book
            .accounts
            .iter_mut()
            .filter(|e| key.is_none_or(|k| e.stable == k))
        {
            changed |= entry.usage.identity.take().is_some();
        }
        if changed {
            self.publish_state();
        }
    }

    /// A sign-in terminal ended: whoever is signed in now is read again.
    pub(super) fn usage_sign_in_ended(&mut self, pane: PaneId) {
        if self.usage.sign_ins.remove(&pane) {
            self.usage_forget_sign_ins(None);
        }
    }

    /// A read without an agent finished. `key` names the account in the file,
    /// so the answer still counts as finished when its row is gone.
    pub(super) fn usage_probed(&mut self, key: &str, result: Result<UsageReport, String>) {
        let started = self.usage.reading.remove(key);
        // A failed read may be a sign-out or an expired sign-in.
        if result.is_err() {
            self.usage_forget_sign_ins(Some(key));
        }
        let running = self
            .usage
            .accounts
            .iter()
            .any(|e| e.stable == key && self.usage_agent_running(&e.account));
        let now = self.wall_ms();
        let Some(entry) = self.usage.accounts.iter_mut().find(|e| e.stable == key) else {
            return;
        };
        // A running agent reports its own, fresher numbers, and so may one that
        // ran while this read was out: the read is stale, not the numbers.
        let newer = started.is_some_and(|at| {
            entry.usage.updated_at > 0 && (entry.usage.updated_at + 1) * 1000 > at
        });
        if running || newer {
            return;
        }
        match result {
            Ok(report) if !report.windows.is_empty() => {
                // Free resets are not taken over: only a running agent can
                // spend one, so a count without one would offer a dead button.
                entry.usage.windows = report.windows;
                entry.usage.updated_at = now / 1000;
                entry.usage.note = None;
            }
            Ok(_) => entry.usage.note = Some("The provider reported no usage windows.".into()),
            Err(error) => entry.usage.note = Some(format!("Couldn't read usage: {error}.")),
        }
        self.usage.save();
        self.publish_state();
    }

    /// Read the sign-in of accounts that are new, give up on attempts without
    /// an answer, and forget the resets of agents that are gone.
    pub(super) fn usage_due(&mut self) {
        let now = self.wall_ms();
        // The first look is not news: a client gets the whole state when it
        // attaches.
        let synced = self.usage_sync();
        let mut changed = synced && std::mem::replace(&mut self.usage.seeded, true);
        self.usage.seeded = true;
        self.usage_identify(now, false);
        for entry in &mut self.usage.accounts {
            let alive = |s: Source| {
                self.panes
                    .get(&s.pane)
                    .and_then(|p| p.agent.as_deref())
                    .is_some_and(|a| a.generation == s.generation && a.running())
            };
            if let Some((to, Some(deadline))) = entry.attempt
                && (now >= deadline || !alive(to))
            {
                entry.attempt = Some((to, None));
                entry.finish(
                    ResetState::Failed,
                    "No answer from Codex. Trying again repeats the same attempt.",
                );
                changed = true;
            }
            if entry.source.is_some_and(|s| !alive(s)) {
                entry.source = None;
                changed |= entry.usage.resets.take().is_some();
            }
        }
        if changed {
            self.publish_state();
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::super::agent::Line;
    use super::super::agent_panes::tests::Harness;
    use super::*;
    use crate::proto::{Area, Command, ServerMsg, UsageWindow};

    /// Reset time the fake Codex reports (Unix seconds).
    const RESETS: u64 = 1_767_225_600;

    /// A harness whose fake Codex holds `resets` credits and answers a
    /// consume with `outcome`.
    fn harness(name: &str, resets: &str, outcome: &str) -> Harness {
        let mut h = Harness::new(name);
        h.server.clock = Some((RESETS - 3600) * 1000);
        for preset in &mut h.server.cfg.presets {
            if preset.name == "fake-codex" {
                preset.env.insert("FAKE_RESETS".into(), resets.into());
                preset
                    .env
                    .insert("FAKE_RESET_OUTCOME".into(), outcome.into());
            }
        }
        h
    }

    fn usage(server: &Server, provider: &str) -> Option<ProviderUsage> {
        let ServerMsg::State { usage, .. } = server.state_message() else {
            unreachable!()
        };
        usage.into_iter().find(|u| u.provider == provider)
    }

    /// Spend a reset of the provider's first account.
    fn reset(server: &mut Server, provider: &str, expect: u32) -> Result<(), String> {
        let account = usage(server, provider).map_or_else(String::new, |u| u.account);
        server.usage_reset(provider, &account, expect)
    }

    fn log(h: &Harness, key: &str) -> Vec<Value> {
        std::fs::read_to_string(h.dir.join("fake.log"))
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .filter_map(|v| v.get(key).cloned())
            .collect()
    }

    fn keys(h: &Harness) -> Vec<String> {
        log(h, "consume")
            .iter()
            .map(|c| c["idempotencyKey"].as_str().unwrap().to_string())
            .collect()
    }

    /// A Codex agent parked at its limit, with `resets` credits reported.
    fn parked(h: &mut Harness, resets: u32) -> PaneId {
        let pane = h.new_codex(Some("limit"));
        h.pump("a parked agent with resets", |s| {
            s.panes[&pane].agent.as_deref().unwrap().limit.is_some()
                && usage(s, "codex").is_some_and(|u| u.resets == Some(resets))
        });
        pane
    }

    fn state(server: &Server) -> Option<ResetState> {
        usage(server, "codex")?.reset.map(|r| r.state)
    }

    #[test]
    fn claude_reports_its_windows_and_no_resets() {
        let mut h = Harness::new("usage-claude");
        h.new_agent();
        h.pump("claude usage", |s| usage(s, "claude").is_some());
        let u = usage(&h.server, "claude").unwrap();
        assert_eq!(
            u.windows,
            [
                UsageWindow {
                    kind: "five_hour".into(),
                    used: 42,
                    resets_at: Some(1_767_283_200)
                },
                UsageWindow {
                    kind: "weekly".into(),
                    used: 61,
                    resets_at: Some(1_767_636_000)
                },
            ]
        );
        assert_eq!(u.resets, None);
        let asked = &log(&h, "usage_request")[0];
        assert_eq!(asked["skip_behaviors"], true);
        let refused = reset(&mut h.server, "claude", 1).unwrap_err();
        assert!(refused.contains("doesn't let perch"), "{refused}");
    }

    #[test]
    fn using_a_reset_spends_one_and_resumes_the_parked_agent() {
        let mut h = harness("usage-reset", "2", "reset");
        let pane = parked(&mut h, 2);
        let u = usage(&h.server, "codex").unwrap();
        assert_eq!((u.windows[0].used, u.windows[1].used), (100, 78));
        assert!(reset(&mut h.server, "codex", 1).is_err(), "a stale count");
        assert!(keys(&h).is_empty());
        reset(&mut h.server, "codex", 2).unwrap();
        assert_eq!(state(&h.server), Some(ResetState::Pending));
        let busy = reset(&mut h.server, "codex", 2).unwrap_err();
        assert!(busy.contains("already being used"), "{busy}");
        h.pump("the reset and the resumed turn", |s| {
            state(s) == Some(ResetState::Done)
                && s.panes[&pane].agent.as_deref().unwrap().limit.is_none()
                && usage(s, "codex").is_some_and(|u| u.windows[0].used < 100)
        });
        h.pump("the resumed reply", |s| {
            s.panes[&pane]
                .agent
                .as_deref()
                .unwrap()
                .in_memory(0, 10_000)
                .unwrap()
                .iter()
                .any(|(_, j)| j.contains("echo: The usage limit has reset"))
        });
        assert_eq!(usage(&h.server, "codex").unwrap().resets, Some(1));
        assert_eq!(keys(&h).len(), 1);
        assert_eq!(keys(&h)[0].len(), 36);
    }

    #[test]
    fn an_attempt_without_a_definite_answer_is_repeated_with_its_key() {
        for outcome in ["silent", "error"] {
            let mut h = harness(&format!("usage-{outcome}"), "1", outcome);
            parked(&mut h, 1);
            reset(&mut h.server, "codex", 1).unwrap();
            if outcome == "silent" {
                h.pump("the request", |_| true);
                h.server.clock = Some((RESETS - 3600) * 1000 + ANSWER_MS);
                h.server.usage_due();
            } else {
                h.pump("the error", |s| state(s) == Some(ResetState::Failed));
            }
            assert_eq!(state(&h.server), Some(ResetState::Failed));
            reset(&mut h.server, "codex", 1).unwrap();
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
            while keys(&h).len() < 2 {
                assert!(std::time::Instant::now() < deadline);
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            assert_eq!(keys(&h)[0], keys(&h)[1], "{outcome}");
        }
    }

    #[test]
    fn a_definite_refusal_ends_the_attempt() {
        let mut h = harness("usage-nothing", "1", "nothingToReset");
        let pane = parked(&mut h, 1);
        for _ in 0..2 {
            reset(&mut h.server, "codex", 1).unwrap();
            h.pump("the refusal", |s| state(s) == Some(ResetState::Failed));
        }
        assert_ne!(keys(&h)[0], keys(&h)[1], "each attempt is its own");
        assert!(
            h.server.panes[&pane]
                .agent
                .as_deref()
                .unwrap()
                .limit
                .is_some()
        );
    }

    #[test]
    fn another_environment_is_another_account_with_its_own_reset() {
        let mut h = harness("usage-accounts", "2", "silent");
        let first = parked(&mut h, 2);
        let mut other = h
            .server
            .cfg
            .presets
            .iter()
            .find(|p| p.name == "fake-codex")
            .unwrap()
            .clone();
        other.name = "fake-codex-other".into();
        other.env.insert("FAKE_RESETS".into(), "1".into());
        h.server.cfg.presets.push(other);
        let cwd = h.dir.clone();
        h.server
            .command(
                0,
                Command::NewAgent {
                    provider: Some("codex".into()),
                    preset: Some("fake-codex-other".into()),
                    cwd: Some(cwd),
                    cwd_from: None,
                    model: None,
                    effort: None,
                    prompt: Some("limit".into()),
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
                },
            )
            .unwrap();
        let accounts = |s: &Server| {
            let ServerMsg::State { usage, .. } = s.state_message() else {
                unreachable!()
            };
            usage
        };
        h.pump("two accounts", |s| {
            accounts(s).iter().filter(|u| u.resets.is_some()).count() == 2
        });
        let both = accounts(&h.server);
        assert_ne!(both[0].account, both[1].account);
        assert_eq!(both[0].agents, [first]);
        assert_eq!((both[0].resets, both[1].resets), (Some(2), Some(1)));
        assert_eq!(both[1].label, "fake-codex-other");
        let unknown = h.server.usage_reset("codex", "nope", 2).unwrap_err();
        assert!(unknown.contains("no longer known"), "{unknown}");
        // The count of one account doesn't confirm a reset on the other.
        assert!(h.server.usage_reset("codex", &both[1].account, 2).is_err());
        h.server.usage_reset("codex", &both[1].account, 1).unwrap();
        let after = accounts(&h.server);
        assert!(after[0].reset.is_none());
        assert_eq!(
            after[1].reset.as_ref().map(|r| r.state),
            Some(ResetState::Pending)
        );
    }

    #[test]
    fn only_one_read_of_the_limits_is_out_at_a_time() {
        fn settle(h: &mut Harness) {
            let start = std::time::Instant::now();
            h.pump("quiet", |_| start.elapsed().as_millis() > 700);
        }
        let mut h = harness("usage-reads", "1", "reset");
        let pane = parked(&mut h, 1);
        let reads = |h: &Harness| {
            log(h, "request")
                .iter()
                .filter(|m| *m == "account/rateLimits/read")
                .count()
        };
        // Let the reads of the parked turn finish first.
        settle(&mut h);
        let before = reads(&h);
        let agent = h.server.agent_mut(pane).unwrap();
        for _ in 0..50 {
            agent.codex_read_limits();
        }
        settle(&mut h);
        // The one that went out and the one repeat it owes.
        assert_eq!(reads(&h), before + 2);
    }

    #[test]
    fn new_usage_numbers_wait_for_the_refresh() {
        let mut h = harness("usage-flood", "1", "reset");
        let pane = parked(&mut h, 1);
        let start = std::time::Instant::now();
        h.pump("quiet", |_| start.elapsed().as_millis() > 700);
        let generation = h.server.panes[&pane].agent.as_deref().unwrap().generation;
        let rev = h.server.rev;
        for used in [11, 12, 13] {
            let line = serde_json::json!({"method": "account/rateLimits/updated", "params": {
                "rateLimits": {"limitId": "codex", "primary":
                    {"usedPercent": used, "windowDurationMins": 300, "resetsAt": RESETS}}}});
            h.server.agent_line(pane, generation, Line::Json(line));
        }
        assert_eq!(usage(&h.server, "codex").unwrap().windows[0].used, 13);
        assert_eq!(h.server.rev, rev, "no state broadcast per usage line");
    }

    #[test]
    fn resets_go_with_the_agent_that_reported_them() {
        let mut h = harness("usage-gone", "1", "reset");
        let pane = parked(&mut h, 1);
        h.server.close_pane(pane);
        let gone = reset(&mut h.server, "codex", 1).unwrap_err();
        assert!(gone.contains("is gone"), "{gone}");
        h.server.usage_due();
        assert_eq!(usage(&h.server, "codex").unwrap().resets, None);
        assert!(keys(&h).is_empty());
    }

    #[test]
    fn a_client_inside_a_pane_may_not_use_a_reset() {
        let mut h = harness("usage-pane", "1", "reset");
        parked(&mut h, 1);
        h.attach_as(7, true);
        let command = Command::UsageReset {
            provider: "codex".into(),
            account: usage(&h.server, "codex").unwrap().account,
            expect: 1,
        };
        let refused = h.server.command(7, command).unwrap_err();
        assert!(refused.contains("refused inside a perch pane"), "{refused}");
        assert!(keys(&h).is_empty());
        assert_eq!(state(&h.server), None);
    }

    /// What `usage_refresh` does for the account of the preset `provider`.
    fn rows(server: &Server) -> Vec<ProviderUsage> {
        let ServerMsg::State { usage, .. } = server.state_message() else {
            unreachable!()
        };
        usage
    }

    /// The file key of the account of `provider`'s preset.
    fn account_key(server: &Server, provider: &str) -> String {
        server
            .usage
            .accounts
            .iter()
            .find(|e| e.account.provider == provider)
            .unwrap()
            .stable
            .clone()
    }

    fn preset<'a>(h: &'a mut Harness, name: &str) -> &'a mut crate::config::Preset {
        h.server
            .cfg
            .presets
            .iter_mut()
            .find(|p| p.name == name)
            .unwrap()
    }

    fn reads(h: &Harness) -> usize {
        log(h, "usage_request").len()
    }

    /// What the file keeps the account of the preset `provider` under.
    fn key(server: &Server, provider: &str) -> String {
        server
            .usage
            .accounts
            .iter()
            .find(|e| e.account.provider == provider)
            .unwrap()
            .stable
            .clone()
    }

    fn entry<'a>(h: &'a mut Harness, key: &str) -> &'a mut Entry {
        h.server
            .usage
            .accounts
            .iter_mut()
            .find(|e| e.stable == key)
            .unwrap()
    }

    fn report(used: u8) -> UsageReport {
        UsageReport {
            windows: vec![UsageWindow {
                kind: "five_hour".into(),
                used,
                resets_at: None,
            }],
            whole: true,
            resets: None,
        }
    }

    fn quiet(h: &mut Harness) {
        let start = std::time::Instant::now();
        h.pump("quiet", |_| start.elapsed().as_millis() > 700);
    }

    #[test]
    fn every_enabled_agent_preset_has_a_row_before_any_agent_runs() {
        let mut h = Harness::new("usage-rows");
        preset(&mut h, "fake-codex").disabled = true;
        h.server.usage_due();
        let rows = rows(&h.server);
        assert_eq!(
            rows.iter().map(|u| u.provider.as_str()).collect::<Vec<_>>(),
            ["claude"],
            "the disabled codex preset has none"
        );
        assert!(rows[0].windows.is_empty() && rows[0].updated_at == 0);
        assert_eq!(rows[0].label, "fake-agent");
        preset(&mut h, "fake-codex").disabled = false;
        h.server.usage_due();
        let rows = self::rows(&h.server);
        assert_eq!(rows.len(), 2);
        assert_ne!(rows[0].account, rows[1].account);
    }

    #[test]
    fn a_provider_that_reports_no_usage_has_a_row_that_says_so() {
        let mut h = Harness::new("usage-acp");
        let log = h.dir.join("fake.log");
        h.server
            .cfg
            .presets
            .push(super::super::agent_panes::tests::fake_acp_preset(&log));
        h.server.usage_due();
        let acp = usage(&h.server, "acp").unwrap();
        assert!(acp.windows.is_empty());
        assert!(acp.note.unwrap().contains("doesn't report usage"));
        // It is never read: only Claude and Codex have a way to be asked.
        h.server.usage_refresh();
        quiet(&mut h);
        assert!(
            usage(&h.server, "acp")
                .unwrap()
                .note
                .unwrap()
                .contains("doesn't")
        );
    }

    #[test]
    fn a_refresh_reads_accounts_without_an_agent_once_in_five_minutes() {
        let mut h = Harness::new("usage-probe");
        h.server.clock = Some(RESETS * 1000 - 3_600_000);
        h.server.usage_due();
        h.server.usage_refresh();
        h.pump("both accounts read", |s| {
            rows(s).iter().all(|u| u.updated_at > 0)
        });
        let claude = usage(&h.server, "claude").unwrap();
        assert_eq!(claude.windows[0].used, 42);
        assert_eq!(claude.updated_at, RESETS - 3600);
        assert_eq!(usage(&h.server, "codex").unwrap().windows[0].used, 3);
        assert!(h.server.panes.is_empty(), "no agent was started");
        assert_eq!(reads(&h), 1);
        let asked = &log(&h, "usage_request")[0];
        assert_eq!(asked["skip_behaviors"], true);
        // No prompt, no tools: only the control request went in.
        assert!(log(&h, "prompt").is_empty());

        // Opening the popup again right away reads nothing.
        h.server.usage_refresh();
        quiet(&mut h);
        assert_eq!(reads(&h), 1);
        // Five minutes later it does.
        h.server.clock = Some(RESETS * 1000 - 3_600_000 + 301_000);
        h.server.usage_refresh();
        h.pump("a second read", |s| {
            usage(s, "claude").is_some_and(|u| u.updated_at == RESETS - 3600 + 301)
        });
        assert_eq!(reads(&h), 2);
    }

    #[test]
    fn a_sign_in_is_read_with_the_usage_and_only_its_hash_is_sent() {
        let mut h = Harness::new("usage-identity");
        h.server.clock = Some(RESETS * 1000 - 3_600_000);
        h.server.usage_due();
        assert!(rows(&h.server).iter().all(|u| u.identity.is_none()));
        h.server.usage_refresh();
        h.pump("both sign-ins read", |s| {
            rows(s).iter().all(|u| u.identity.is_some())
        });
        let claude = usage(&h.server, "claude").unwrap().identity.unwrap();
        let codex = usage(&h.server, "codex").unwrap().identity.unwrap();
        assert_eq!(claude.len(), 64);
        assert_ne!(claude, codex);
        // A view-only device gets none.
        let ServerMsg::State { usage: seen, .. } = h.server.state_for(true) else {
            unreachable!()
        };
        assert!(seen.iter().all(|u| u.identity.is_none()));
        // Nothing the CLIs said is in what clients get.
        let state = serde_json::to_string(&h.server.state_message()).unwrap();
        for said in [
            "someone@example.com",
            "00000000-0000-4000-8000-000000000001",
            "user-fake0001",
            "ws-fake0001",
        ] {
            assert!(!state.contains(said), "{said} reached the clients");
        }
        let auth_reads = |h: &Harness| log(h, "argv").iter().filter(|a| a[0] == "auth").count();
        let account_reads = |h: &Harness| {
            log(h, "request")
                .iter()
                .filter(|r| *r == "account/read")
                .count()
        };
        assert_eq!((auth_reads(&h), account_reads(&h)), (1, 1));
        // Opening the popup again within the five minutes of a usage read
        // asks nothing; after them, the sign-in is read with the usage.
        let start = RESETS * 1000 - 3_600_000;
        h.server.clock = Some(start + 180_000);
        h.server.usage_refresh();
        quiet(&mut h);
        assert_eq!((auth_reads(&h), account_reads(&h)), (1, 1));
        h.server.clock = Some(start + PROBE_EVERY_MS + 1);
        h.server.usage_refresh();
        h.pump("both read again", |s| s.usage.identifying.is_empty());
        assert_eq!((auth_reads(&h), account_reads(&h)), (2, 2));

        // A sign-in terminal ending forgets every sign-in at once, and a read
        // that was out when it ended doesn't bring the old one back.
        h.server.clock = Some(start + 2 * PROBE_EVERY_MS + 2);
        h.server.usage_refresh();
        assert!(!h.server.usage.identifying.is_empty());
        let pane = PaneId::MAX;
        h.server.usage.sign_ins.insert(pane);
        h.server.usage_sign_in_ended(pane);
        assert!(rows(&h.server).iter().all(|u| u.identity.is_none()));
        quiet(&mut h);
        assert!(rows(&h.server).iter().all(|u| u.identity.is_none()));
        h.server.usage_refresh();
        h.pump("sign-ins read again", |s| {
            rows(s).iter().all(|u| u.identity.is_some())
        });
        // A failed usage read forgets that account's sign-in.
        let key = account_key(&h.server, "claude");
        h.server.usage_probed(&key, Err("it timed out".into()));
        assert!(usage(&h.server, "claude").unwrap().identity.is_none());
        assert!(usage(&h.server, "codex").unwrap().identity.is_some());
        let reads = auth_reads(&h);
        h.server.usage_refresh();
        h.pump("claude read again", |s| {
            usage(s, "claude").is_some_and(|u| u.identity.is_some())
        });
        assert_eq!(auth_reads(&h), reads + 1);

        // Signed out (a changed preset is another account): no identity, so
        // the row stays per machine.
        preset(&mut h, "fake-agent")
            .env
            .insert("FAKE_AUTH".into(), r#"{"loggedIn":false}"#.into());
        h.server.usage_refresh();
        h.pump("claude signed out", |s| {
            s.usage.identifying.is_empty()
                && usage(s, "claude").is_some_and(|u| u.identity.is_none())
        });
        assert_eq!(auth_reads(&h), reads + 2);
    }

    #[test]
    fn every_report_carries_its_sign_in_from_the_start_without_a_refresh() {
        let mut h = Harness::new("usage-identity-start");
        h.server.clock = Some(RESETS * 1000);
        // The daemon's first look reads the sign-ins: no popup was opened.
        h.server.usage_due();
        h.pump("both sign-ins read at start", |s| {
            rows(s).iter().all(|u| u.identity.is_some())
        });
        assert_eq!(reads(&h), 0, "no usage was read for it");
        // Later looks ask nothing more.
        let asked = log(&h, "argv").len() + log(&h, "request").len();
        h.server.clock = Some(RESETS * 1000 + 2 * IDENTIFY_EVERY_MS);
        h.server.usage_due();
        quiet(&mut h);
        assert_eq!(log(&h, "argv").len() + log(&h, "request").len(), asked);
        // An account that appears later (another environment of the preset
        // is another account) is read as soon as it is there.
        preset(&mut h, "fake-codex")
            .env
            .insert("FAKE_OTHER_HOME".into(), "1".into());
        h.server.usage_due();
        assert!(usage(&h.server, "codex").unwrap().identity.is_none());
        h.pump("the new account's sign-in", |s| {
            usage(s, "codex").is_some_and(|u| u.identity.is_some())
        });
    }

    #[test]
    fn a_failed_read_leaves_other_accounts_sign_in_reads_alone() {
        let mut h = Harness::new("usage-identity-other");
        h.server.usage_due();
        h.server.usage_refresh();
        let claude = account_key(&h.server, "claude");
        let codex = account_key(&h.server, "codex");
        let dropped = h.server.usage.identifying[&codex];
        // Codex isn't installed, say: its usage read fails first, while both
        // sign-in reads are still out (nothing was pumped yet).
        h.server
            .usage_probed(&codex, Err("the program didn't start".into()));
        assert!(h.server.usage.identifying.contains_key(&claude));
        assert!(!h.server.usage.identifying.contains_key(&codex));
        h.pump("claude's sign-in", |s| {
            usage(s, "claude").is_some_and(|u| u.identity.is_some())
        });
        assert!(usage(&h.server, "codex").unwrap().identity.is_none());
        // The dropped read's late answer never counts, even while a newer read
        // of the same account is out.
        h.server.usage_refresh();
        assert!(h.server.usage.identifying.contains_key(&codex));
        h.server
            .usage_identified(&codex, dropped, Ok(Some("stale".into())));
        assert!(h.server.usage.identifying.contains_key(&codex));
        assert!(usage(&h.server, "codex").unwrap().identity.is_none());
    }

    #[test]
    fn an_account_with_a_running_agent_is_not_read() {
        let mut h = Harness::new("usage-probe-busy");
        h.new_agent();
        h.pump("the agent's report", |s| {
            usage(s, "claude").is_some_and(|u| !u.windows.is_empty())
        });
        let before = reads(&h);
        h.server.usage_refresh();
        h.pump("codex read", |s| {
            usage(s, "codex").is_some_and(|u| !u.windows.is_empty())
        });
        quiet(&mut h);
        assert_eq!(reads(&h), before, "claude was not asked again");
        assert_eq!(usage(&h.server, "claude").unwrap().agents.len(), 1);
    }

    #[test]
    fn a_failed_read_keeps_the_numbers_and_says_why() {
        let mut h = Harness::new("usage-probe-fail");
        h.server.usage_due();
        h.server.usage_refresh();
        h.pump("read", |s| {
            usage(s, "claude").is_some_and(|u| u.updated_at > 0)
        });
        let known = usage(&h.server, "claude").unwrap();
        h.server
            .usage_probed(&key(&h.server, "claude"), Err("it timed out".into()));
        let after = usage(&h.server, "claude").unwrap();
        assert_eq!(
            (&after.windows, after.updated_at),
            (&known.windows, known.updated_at)
        );
        assert_eq!(
            after.note.as_deref(),
            Some("Couldn't read usage: it timed out.")
        );
        // A later good read clears it.
        h.server.clock = Some(known.updated_at * 1000 + 600_000);
        h.server
            .usage_probed(&key(&h.server, "claude"), Ok(Default::default()));
        assert!(
            usage(&h.server, "claude")
                .unwrap()
                .note
                .unwrap()
                .contains("no usage windows")
        );
        let report =
            super::super::agent::usage::claude_report(&serde_json::json!({"rate_limits": {
            "five_hour": {"utilization": 9, "resets_at": "2026-01-01T16:00:00+00:00"}}}))
            .unwrap();
        h.server.usage_probed(&key(&h.server, "claude"), Ok(report));
        let fresh = usage(&h.server, "claude").unwrap();
        assert!(fresh.note.is_none() && fresh.windows[0].used == 9);
        assert!(fresh.updated_at > known.updated_at);
        // An answer for an account that is gone changes nothing.
        h.server.usage_probed("nobody", Err("x".into()));
    }

    #[test]
    fn the_last_numbers_survive_a_restart_without_the_environment() {
        use std::os::unix::fs::PermissionsExt;
        let mut h = Harness::new("usage-persist");
        preset(&mut h, "fake-agent")
            .env
            .insert("PERCH_TEST_SECRET".into(), "hunter2-key".into());
        let path = h.dir.join("usage-test.json");
        std::fs::create_dir_all(&h.dir).unwrap();
        h.server.usage = UsageBook::open(path.clone());
        h.server.usage_due();
        h.server.usage_refresh();
        h.pump("both read", |s| rows(s).iter().all(|u| u.updated_at > 0));
        let known = usage(&h.server, "claude").unwrap();

        let text = std::fs::read_to_string(&path).unwrap();
        assert!(
            !text.contains("hunter2") && !text.contains("PERCH_TEST_SECRET"),
            "{text}"
        );
        assert!(!text.contains("fake-claude"), "no program path: {text}");
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );

        // A new daemon on the same file: the rows come back with their age
        // and nothing is read until someone asks.
        let reads_before = reads(&h);
        h.server.usage = UsageBook::open(path.clone());
        h.server.usage_due();
        let back = usage(&h.server, "claude").unwrap();
        assert_eq!(
            (&back.windows, back.updated_at),
            (&known.windows, known.updated_at)
        );
        assert_eq!(reads(&h), reads_before);
        // Another environment is another account: it gets nothing of it.
        preset(&mut h, "fake-agent")
            .env
            .insert("PERCH_TEST_SECRET".into(), "other".into());
        h.server.usage = UsageBook::open(path);
        h.server.usage_due();
        assert_eq!(usage(&h.server, "claude").unwrap().updated_at, 0);
        // An unreadable file is no file.
        let junk = h.dir.join("junk.json");
        std::fs::write(&junk, "{not json").unwrap();
        h.server.usage = UsageBook::open(junk);
        h.server.usage_due();
        assert_eq!(rows(&h.server).len(), 2);
    }

    #[test]
    fn a_read_that_ends_after_an_agent_took_over_is_dropped() {
        let mut h = Harness::new("usage-probe-stale");
        h.server.usage_due();
        let claude = key(&h.server, "claude");
        // A read of claude goes out, then an agent starts and reports.
        let started = h.server.wall_ms();
        h.server.usage.reading.insert(claude.clone(), started);
        h.new_agent();
        h.pump("the agent's report", |s| {
            usage(s, "claude").is_some_and(|u| !u.windows.is_empty())
        });
        let agent = usage(&h.server, "claude").unwrap();
        h.server.usage_probed(&claude, Ok(report(99)));
        let after = usage(&h.server, "claude").unwrap();
        assert_eq!(
            (&after.windows, after.updated_at),
            (&agent.windows, agent.updated_at)
        );
        assert!(h.server.usage.reading.is_empty(), "the read is over");

        // Numbers newer than the read's start also win, with no agent running.
        let codex = key(&h.server, "codex");
        let numbers = &mut entry(&mut h, &codex).usage;
        numbers.windows = report(7).windows;
        numbers.updated_at = 2_000;
        h.server.usage.reading.insert(codex.clone(), 1_000_000);
        h.server.usage_probed(&codex, Ok(report(99)));
        assert_eq!(usage(&h.server, "codex").unwrap().windows[0].used, 7);
        // A read that started after those numbers replaces them.
        h.server.usage.reading.insert(codex.clone(), 5_000_000);
        h.server.usage_probed(&codex, Ok(report(99)));
        assert_eq!(usage(&h.server, "codex").unwrap().windows[0].used, 99);
    }

    #[test]
    fn a_read_still_counts_when_its_row_comes_and_goes() {
        let mut h = Harness::new("usage-probe-cap");
        h.server.usage_due();
        h.server.usage_refresh();
        assert_eq!(h.server.usage.reading.len(), 2, "both accounts are out");
        // A preset edit takes both rows away and puts them back mid-read.
        for name in ["fake-agent", "fake-codex"] {
            preset(&mut h, name).disabled = true;
        }
        h.server.usage_due();
        assert!(rows(&h.server).is_empty());
        for name in ["fake-agent", "fake-codex"] {
            preset(&mut h, name).disabled = false;
        }
        h.server.usage_due();
        assert_eq!(rows(&h.server).len(), 2);
        h.server.usage_refresh();
        assert_eq!(h.server.usage.reading.len(), 2, "no third read");
        h.pump("both answers", |s| rows(s).iter().all(|u| u.updated_at > 0));
        assert!(h.server.usage.reading.is_empty());
        // The new rows kept the five minutes of the old ones.
        h.server.usage_refresh();
        quiet(&mut h);
        assert_eq!(reads(&h), 1);
    }

    #[test]
    fn an_account_outside_every_preset_keeps_its_numbers() {
        let mut h = Harness::new("usage-unlisted");
        h.server.usage_due();
        let account = Account {
            provider: "claude".into(),
            program: vec!["/elsewhere/claude".into()],
            env: vec![],
        };
        let source = Source {
            pane: 1000,
            generation: 1,
        };
        h.server
            .usage_report(account, "x".into(), source, report(33));
        h.server.usage_due();
        h.server.usage_refresh();
        let rows = rows(&h.server);
        assert_eq!(rows.len(), 3);
        assert!(rows.iter().any(|u| u.windows == report(33).windows));
        // A preset's row, in contrast, goes with its preset.
        preset(&mut h, "fake-codex").disabled = true;
        h.server.usage_due();
        assert_eq!(self::rows(&h.server).len(), 2);
    }

    #[test]
    fn a_client_inside_a_pane_may_not_start_reads() {
        let mut h = Harness::new("usage-refresh-pane");
        h.attach_as(7, true);
        let refused = h.server.command(7, Command::UsageRefresh).unwrap_err();
        assert!(refused.contains("refused inside a perch pane"), "{refused}");
        quiet(&mut h);
        assert_eq!(reads(&h), 0);
    }
}
