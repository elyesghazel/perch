//! Scheduled agents and their run history (#26).
//!
//! A schedule starts an agent pane (an agent preset, a prompt, a folder) on a
//! five-field cron expression in local time. Each start, skip or failure is a
//! run record with its status and the agent's last message. Schedules and
//! runs live in the agent store, so they survive a restart; a run missed
//! while the daemon was down starts once when it comes back within the grace
//! window, never one per missed slot.
//!
//! Scheduled agents go through the same path as any agent pane: the preset is
//! checked like a new agent's, the folder must exist, trust and sandbox rules
//! apply, and permission requests wait in the inbox. Nothing auto-approves.
//! A schedule runs in Auto or Bypass only when a person picked that for it
//! with `automation_mode` (#183); then a run that would have asked goes on by
//! itself (Auto: Claude's classifier still asks for risky tools, and those
//! requests wait in the inbox; Bypass: nothing asks). A save that changes the
//! prompt, time, preset or folder puts it back to Ask.

use std::collections::HashSet;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::ClientId;
use super::agent;
use super::automation_mode::{self, rank};
use super::cron::{self, Cron};
use super::state::Server;
use crate::layout::{PaneId, inner};
use crate::proto::{QueueAction, RunMeta, RunStatus, ScheduleMeta, ScheduleSpec, ServerMsg};

/// Schedules at most.
const MAX_SCHEDULES: usize = 100;
/// Runs kept per schedule (in the store and in memory).
pub const KEEP_RUNS: usize = 50;
/// Runs per schedule sent to clients.
const SENT_RUNS: usize = 20;
/// The longest grace window for missed runs.
const MAX_GRACE_SECS: u64 = 24 * 3600;
const MAX_NAME: usize = 80;
const MAX_SUMMARY: usize = 600;
/// Prompt characters sent to watchers (view devices included); the whole
/// prompt takes a full-scope `schedule_get`.
const SENT_PROMPT: usize = 200;

/// A schedule as the daemon keeps it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Schedule {
    #[serde(flatten)]
    pub spec: ScheduleSpec,
    /// Every slot up to here (Unix seconds) was handled: run, skipped or
    /// missed. Set to now on create, on a cron change and when enabled.
    pub checked: i64,
    /// The first slot after `.0` (the `checked` it was computed for), so the
    /// once-a-second check doesn't search the calendar again each time.
    /// Cleared when the cron or `enabled` changes.
    #[serde(skip)]
    due: Option<(i64, Option<i64>)>,
    /// A one-time schedule has fired (run, skipped or missed): it stays in the
    /// list and never fires again, also after a restart.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub done: bool,
    /// Auto or Bypass, set only by `automation_mode` (#183).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    /// What the mode was confirmed for besides the spec
    /// (`Server::mode_print`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode_print: Option<String>,
    /// A save, or a change to its preset, MCP servers or skills, put the
    /// mode back to Ask.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mode_dropped: bool,
}

/// How far ahead of the clock `checked` may be before perch takes it that the
/// clock went back.
const CLOCK_SLACK_SECS: i64 = 120;

/// Schedules, runs and who watches them.
#[derive(Default)]
pub struct Schedules {
    pub list: Vec<Schedule>,
    /// Oldest first.
    pub runs: Vec<RunMeta>,
    pub watchers: HashSet<ClientId>,
    /// The wall-clock second last checked.
    last_check: i64,
    /// The next schedule id: ids are never reused, so a client holding an
    /// old id can't act on a newer schedule (kept in the store's `meta`).
    next_id: u64,
}

fn id_of(spec: &ScheduleSpec) -> u64 {
    spec.id.unwrap_or_default()
}

impl Server {
    /// Load schedules and runs from the store. Runs that were going when the
    /// daemon stopped ended with it.
    pub(super) fn load_schedules(&mut self) {
        let Some(store) = self.store.as_mut() else {
            return;
        };
        let list: Vec<Schedule> = store
            .schedules()
            .iter()
            .filter_map(|body| serde_json::from_str(body).ok())
            .collect();
        let mut runs: Vec<RunMeta> = store
            .runs()
            .iter()
            .filter_map(|body| serde_json::from_str(body).ok())
            .collect();
        self.schedules.next_id = store.next_schedule_id().unwrap_or(1);
        let now = self.wall_ms();
        let mut ended = Vec::new();
        for run in runs.iter_mut().filter(|r| r.status.active()) {
            run.status = RunStatus::Failed;
            run.ended_ms = Some(now);
            run.reason = Some("perch restarted during the run".into());
            ended.push(run.clone());
        }
        self.schedules.list = list;
        self.schedules.runs = runs;
        for run in ended {
            self.save_run(&run);
        }
    }

    fn save_schedule(&mut self, schedule: &Schedule) {
        if let (Some(store), Ok(body)) = (self.store.as_mut(), serde_json::to_string(schedule)) {
            store.save_schedule(id_of(&schedule.spec), &body);
        }
    }

    fn save_run(&mut self, run: &RunMeta) {
        let mut stored = run.clone();
        stored.pane = None;
        if let (Some(store), Ok(body)) = (self.store.as_mut(), serde_json::to_string(&stored)) {
            store.save_run(run.id, run.schedule, &body, KEEP_RUNS);
        }
    }

    /// Add or update a run in memory and the store, keeping `KEEP_RUNS`.
    fn put_run(&mut self, run: RunMeta) {
        self.save_run(&run);
        let runs = &mut self.schedules.runs;
        match runs.iter_mut().find(|r| r.id == run.id) {
            Some(slot) => *slot = run,
            None => {
                let schedule = run.schedule;
                runs.push(run);
                let count = runs.iter().filter(|r| r.schedule == schedule).count();
                if count > KEEP_RUNS {
                    let mut extra = count - KEEP_RUNS;
                    runs.retain(|r| {
                        let drop = extra > 0 && r.schedule == schedule;
                        if drop {
                            extra -= 1;
                        }
                        !drop
                    });
                }
            }
        }
        self.publish_schedules();
    }

    /// The pane running agent `id`, if it is open.
    pub(super) fn pane_of(&self, agent: &str) -> Option<PaneId> {
        self.panes
            .iter()
            .find(|(_, p)| p.agent.as_deref().is_some_and(|a| a.id == agent))
            .map(|(&id, _)| id)
    }

    pub(super) fn schedule_metas(&self) -> Vec<ScheduleMeta> {
        let now = (self.wall_ms() / 1000) as i64;
        self.schedules
            .list
            .iter()
            .map(|s| {
                let id = id_of(&s.spec);
                let next_run = if s.spec.once.is_some() {
                    self.once_at(&s.spec).filter(|_| !s.done)
                } else {
                    match s.due {
                        // Cached and still ahead: the same as searching from now.
                        Some((key, Some(next))) if key == s.checked && next > now => Some(next),
                        _ => Cron::parse(&s.spec.cron)
                            .ok()
                            .and_then(|c| c.next_after(s.checked.max(now), self.zone)),
                    }
                }
                .filter(|_| s.spec.enabled)
                .map(|t| t as u64 * 1000);
                let runs = self
                    .schedules
                    .runs
                    .iter()
                    .rev()
                    .filter(|r| r.schedule == id)
                    .take(SENT_RUNS)
                    .map(|r| {
                        let mut r = r.clone();
                        r.pane = r.agent.as_deref().and_then(|a| self.pane_of(a));
                        r
                    })
                    .collect();
                ScheduleMeta {
                    spec: s.spec.clone(),
                    next_run,
                    prompt_clipped: false,
                    permission_mode: s.permission_mode.clone(),
                    mode_dropped: s.mode_dropped,
                    done: s.done,
                    runs,
                }
            })
            .collect()
    }

    /// What watchers get: prompts cut to `SENT_PROMPT` characters, so every
    /// watching client doesn't receive each full prompt on every change.
    fn watched_metas(&self) -> Vec<ScheduleMeta> {
        let mut metas = self.schedule_metas();
        for meta in &mut metas {
            if let Some((cut, _)) = meta.spec.prompt.char_indices().nth(SENT_PROMPT) {
                meta.spec.prompt.truncate(cut);
                meta.prompt_clipped = true;
            }
        }
        metas
    }

    pub(super) fn publish_schedules(&mut self) {
        if self.schedules.watchers.is_empty() {
            return;
        }
        let schedules = self.watched_metas();
        let watchers: Vec<ClientId> = self.schedules.watchers.iter().copied().collect();
        for client in watchers {
            if self.clients.contains_key(&client) {
                let schedules = schedules.clone();
                self.send_to(client, ServerMsg::Schedules { schedules });
            } else {
                self.schedules.watchers.remove(&client);
            }
        }
    }

    pub fn schedule_subscribe(&mut self, client: ClientId) {
        self.schedules.watchers.insert(client);
        let message = ServerMsg::Schedules {
            schedules: self.watched_metas(),
        };
        self.send_to(client, message);
    }

    /// The agent preset `name`, or why it can't run.
    pub(super) fn schedule_preset(&self, name: &str) -> Result<String, String> {
        let preset = self
            .cfg
            .preset(name)
            .ok_or_else(|| format!("no preset named '{name}'"))?;
        // A preset never carries Auto or Bypass into an unattended run (#62):
        // only a person's `automation_mode` does (#183).
        if let Some(mode @ ("auto" | "bypassPermissions")) = preset.permission_mode.as_deref() {
            return Err(format!(
                "preset '{name}' runs in {mode}: presets never run in auto or bypassPermissions; \
                 pick Auto or Bypass for the schedule or watcher itself in a client instead"
            ));
        }
        preset
            .agent
            .clone()
            .filter(|p| agent::PROVIDERS.contains(&p.as_str()))
            .ok_or_else(|| format!("preset '{name}' is not an agent preset"))
    }

    pub(super) fn check_folder(cwd: &Path) -> Result<(), String> {
        if !cwd.is_absolute() {
            return Err(format!("{} is not an absolute path", cwd.display()));
        }
        if !cwd.is_dir() {
            return Err(format!("{} is not a folder", cwd.display()));
        }
        Ok(())
    }

    /// Create or edit a schedule. The caller checked the scope and that the
    /// client runs outside every pane.
    pub fn schedule_save(&mut self, mut spec: ScheduleSpec) -> Result<ScheduleMeta, String> {
        spec.name = spec.name.trim().to_string();
        if spec.name.is_empty() || spec.name.chars().count() > MAX_NAME {
            return Err(format!(
                "a schedule needs a name of 1 to {MAX_NAME} characters"
            ));
        }
        if spec.name.chars().any(char::is_control) {
            return Err("the name has control characters".into());
        }
        spec.cron = spec.cron.trim().to_string();
        let now = (self.wall_ms() / 1000) as i64;
        let old_once = spec
            .id
            .and_then(|id| self.schedules.list.iter().find(|s| s.spec.id == Some(id)))
            .map(|s| (s.spec.once.clone(), s.done));
        if let Some(once) = spec.once.as_deref().map(|t| t.trim().to_string()) {
            let once = once.as_str();
            if !spec.cron.is_empty() {
                return Err("a schedule repeats (cron) or runs once, not both".into());
            }
            spec.once = Some(once.to_string());
            let at = cron::parse_local(self.zone, once)?;
            // A done schedule saved with the same time stays done; anything
            // else must still be ahead.
            let unchanged_done = old_once == Some((spec.once.clone(), true));
            if at <= now && !unchanged_done {
                return Err(format!(
                    "{once} is already in the past (it is {} now): pick a time ahead",
                    cron::format(self.zone, now).replace(' ', "T")
                ));
            }
        } else {
            let cron = Cron::parse(&spec.cron)?;
            if cron.next_after(now, self.zone).is_none() {
                return Err(format!("'{}' never runs", spec.cron));
            }
        }
        self.schedule_preset(&spec.preset)?;
        if let Some(thread) = spec.thread.as_deref() {
            self.check_thread_target(thread)?;
        }
        if spec.prompt.trim().is_empty() {
            return Err("a schedule needs a prompt".into());
        }
        if spec.prompt.len() > agent::MAX_PROMPT {
            return Err(format!("prompt longer than {} bytes", agent::MAX_PROMPT));
        }
        // A thread target runs in the thread's own folder.
        if spec.thread.is_none() {
            Self::check_folder(&spec.cwd)?;
            // Stored resolved: a link in the path swapped later can't move
            // the run elsewhere (`launch` checks it again).
            spec.cwd = std::fs::canonicalize(&spec.cwd)
                .map_err(|e| format!("{}: {e}", spec.cwd.display()))?;
        }
        let mut lowered = false;
        let schedule = match spec.id {
            Some(id) => {
                let old = self
                    .schedules
                    .list
                    .iter_mut()
                    .find(|s| s.spec.id == Some(id))
                    .ok_or_else(|| format!("no schedule {id}"))?;
                Self::check_rev(&old.spec, Some(spec.rev))?;
                spec.rev = old.spec.rev + 1;
                // A new time or a schedule switched on starts from now: no
                // runs for slots from before the change.
                if old.spec.cron != spec.cron || (spec.enabled && !old.spec.enabled) {
                    old.checked = now;
                }
                // A new time for a one-time schedule arms it again.
                if old.spec.once != spec.once {
                    old.done = false;
                }
                // A mode a person confirmed was for what the schedule did
                // then: a new prompt, time, preset or folder goes back to Ask.
                if old.permission_mode.is_some()
                    && (old.spec.prompt != spec.prompt
                        || old.spec.cron != spec.cron
                        || old.spec.once != spec.once
                        || old.spec.thread != spec.thread
                        || old.spec.preset != spec.preset
                        || old.spec.cwd != spec.cwd)
                {
                    old.permission_mode = None;
                    old.mode_print = None;
                    old.mode_dropped = true;
                    lowered = true;
                }
                old.spec = spec;
                old.due = None;
                old.clone()
            }
            None => {
                if self.schedules.list.len() >= MAX_SCHEDULES {
                    return Err(format!("at most {MAX_SCHEDULES} schedules"));
                }
                let id = self.new_schedule_id();
                spec.id = Some(id);
                spec.rev = 1;
                let schedule = Schedule {
                    spec,
                    checked: now,
                    due: None,
                    done: false,
                    permission_mode: None,
                    mode_print: None,
                    mode_dropped: false,
                };
                self.schedules.list.push(schedule.clone());
                schedule
            }
        };
        self.save_schedule(&schedule);
        if lowered {
            self.lower_parked_runs(&schedule.spec, None);
        }
        self.publish_schedules();
        let id = schedule.spec.id;
        Ok(self
            .schedule_metas()
            .into_iter()
            .find(|m| m.spec.id == id)
            .unwrap())
    }

    /// The Unix second a one-time schedule is set for.
    fn once_at(&self, spec: &ScheduleSpec) -> Option<i64> {
        cron::parse_local(self.zone, spec.once.as_deref()?).ok()
    }

    /// A thread a schedule may target: open, not archived, not a profile
    /// session.
    fn check_thread_target(&self, thread: &str) -> Result<(), String> {
        let pane = self
            .pane_of(thread)
            .ok_or_else(|| format!("no open thread '{thread}'"))?;
        if self.archived(pane) {
            return Err("that thread is archived: restore it first".into());
        }
        Ok(())
    }

    /// A fresh schedule id, above every id handed out before.
    fn new_schedule_id(&mut self) -> u64 {
        let floor = self
            .schedules
            .list
            .iter()
            .map(|s| id_of(&s.spec))
            .chain(self.schedules.runs.iter().map(|r| r.schedule))
            .max()
            .unwrap_or(0)
            + 1;
        let id = self.schedules.next_id.max(floor);
        self.schedules.next_id = id + 1;
        if let Some(store) = self.store.as_mut() {
            store.set_next_schedule_id(id + 1);
        }
        id
    }

    /// Refuse a change made from an older copy of the schedule.
    fn check_rev(spec: &ScheduleSpec, rev: Option<u64>) -> Result<(), String> {
        match rev {
            Some(rev) if rev != spec.rev => Err(format!(
                "schedule {} changed since it was loaded (revision {rev}, now {}); reload and try again",
                id_of(spec),
                spec.rev
            )),
            _ => Ok(()),
        }
    }

    fn schedule_spec(&self, id: u64) -> Result<&ScheduleSpec, String> {
        self.schedules
            .list
            .iter()
            .find(|s| s.spec.id == Some(id))
            .map(|s| &s.spec)
            .ok_or_else(|| format!("no schedule {id}"))
    }

    /// Switch a schedule on or off, nothing else (the web toggle).
    pub fn schedule_enable(
        &mut self,
        id: u64,
        enabled: bool,
        rev: u64,
    ) -> Result<ScheduleMeta, String> {
        Self::check_rev(self.schedule_spec(id)?, Some(rev))?;
        let now = (self.wall_ms() / 1000) as i64;
        let schedule = self
            .schedules
            .list
            .iter_mut()
            .find(|s| s.spec.id == Some(id))
            .unwrap();
        if enabled && !schedule.spec.enabled {
            schedule.checked = now;
        }
        if schedule.spec.enabled != enabled {
            schedule.spec.enabled = enabled;
            schedule.spec.rev += 1;
            schedule.due = None;
        }
        let schedule = schedule.clone();
        self.save_schedule(&schedule);
        self.publish_schedules();
        Ok(self
            .schedule_metas()
            .into_iter()
            .find(|m| m.spec.id == Some(id))
            .unwrap())
    }

    /// Let schedule `id` run in Auto or Bypass, or back in Ask (#183). The
    /// caller checked the scope and that the client runs outside every pane.
    pub(super) fn schedule_mode(
        &mut self,
        id: u64,
        rev: u64,
        mode: Option<&str>,
        confirm: bool,
    ) -> Result<(), String> {
        let spec = self.schedule_spec(id)?;
        Self::check_rev(spec, Some(rev))?;
        let provider = self.schedule_preset(&spec.preset)?;
        let mode = automation_mode::check(&provider, mode, confirm, false)?;
        let print = mode.as_ref().map(|_| self.mode_print(&spec.preset));
        let schedule = self
            .schedules
            .list
            .iter_mut()
            .find(|s| s.spec.id == Some(id))
            .unwrap();
        schedule.permission_mode = mode.clone();
        schedule.mode_print = print;
        schedule.mode_dropped = false;
        schedule.spec.rev += 1;
        let schedule = schedule.clone();
        self.save_schedule(&schedule);
        self.lower_parked_runs(&schedule.spec, mode.as_deref());
        self.publish_schedules();
        Ok(())
    }

    /// Runs of a schedule parked at a usage limit follow its lowered mode
    /// (#183); one that can't is stopped and fails.
    fn lower_parked_runs(&mut self, spec: &ScheduleSpec, mode: Option<&str>) {
        let id = id_of(spec);
        let parked: Vec<(u64, PaneId)> = self
            .schedules
            .runs
            .iter()
            .filter(|r| r.schedule == id && r.status == RunStatus::Limit)
            .filter_map(|r| Some((r.id, self.pane_of(r.agent.as_deref()?)?)))
            .collect();
        let panes = parked.iter().map(|&(_, p)| p).collect();
        let stopped = self.lower_parked(panes, &spec.preset, mode);
        let now = self.wall_ms();
        for (run, pane) in parked {
            if !stopped.contains(&pane) {
                continue;
            }
            let Some(mut run) = self.schedules.runs.iter().find(|r| r.id == run).cloned() else {
                continue;
            };
            run.status = RunStatus::Failed;
            run.ended_ms = Some(now);
            run.reason =
                Some("stopped: its permission mode was lowered while it was parked".into());
            self.put_run(run);
        }
    }

    /// The mode a new run of `id` starts in. A mode confirmed before its
    /// preset, MCP servers or skills changed goes back to Ask, visibly.
    fn run_mode(&mut self, id: u64, preset: &str) -> Option<String> {
        let print = self.mode_print(preset);
        let schedule = self
            .schedules
            .list
            .iter_mut()
            .find(|s| s.spec.id == Some(id))?;
        schedule.permission_mode.as_ref()?;
        if schedule.mode_print.as_deref() == Some(print.as_str()) {
            return schedule.permission_mode.clone();
        }
        schedule.permission_mode = None;
        schedule.mode_print = None;
        schedule.mode_dropped = true;
        let schedule = schedule.clone();
        self.save_schedule(&schedule);
        self.lower_parked_runs(&schedule.spec, None);
        self.publish_schedules();
        None
    }

    /// Delete a schedule and its history. A run still going keeps its pane.
    pub fn schedule_delete(&mut self, id: u64, rev: Option<u64>) -> Result<(), String> {
        Self::check_rev(self.schedule_spec(id)?, rev)?;
        self.schedules.list.retain(|s| s.spec.id != Some(id));
        self.schedules.runs.retain(|r| r.schedule != id);
        if let Some(store) = self.store.as_mut() {
            store.delete_schedule(id);
        }
        self.publish_schedules();
        Ok(())
    }

    /// Start schedule `id` now, under the same rules as a timed run.
    pub fn schedule_run_now(&mut self, id: u64, rev: Option<u64>) -> Result<RunMeta, String> {
        Self::check_rev(self.schedule_spec(id)?, rev)?;
        let now = self.wall_ms();
        Ok(self.start_run(id, now, true))
    }

    fn new_run(&self, schedule: u64, scheduled_ms: u64, manual: bool) -> RunMeta {
        let now = self.wall_ms();
        RunMeta {
            id: self.schedules.runs.iter().map(|r| r.id).max().unwrap_or(0) + 1,
            schedule,
            scheduled_ms,
            started_ms: now,
            ended_ms: None,
            status: RunStatus::Running,
            manual,
            reason: None,
            agent: None,
            pane: None,
            summary: None,
        }
    }

    /// Start a run of schedule `id` for the slot at `scheduled_ms`, or record
    /// why it didn't start.
    fn start_run(&mut self, id: u64, scheduled_ms: u64, manual: bool) -> RunMeta {
        let mut run = self.new_run(id, scheduled_ms, manual);
        let now = run.started_ms;
        let thread = self
            .schedules
            .list
            .iter()
            .find(|s| s.spec.id == Some(id))
            .and_then(|s| s.spec.thread.clone());
        if let Some(thread) = thread {
            run.ended_ms = Some(now);
            match self.send_to_thread(id, &thread) {
                Ok(note) => {
                    run.status = RunStatus::Done;
                    run.agent = Some(thread);
                    run.reason = Some(note.into());
                }
                Err((status, reason)) => {
                    run.status = status;
                    run.reason = Some(agent::clip(&reason, 300));
                }
            }
            self.put_run(run.clone());
            return run;
        }
        let going = self
            .schedules
            .runs
            .iter()
            .filter(|r| r.status.holds_slot())
            .count();
        let max = self.cfg.schedules.max_concurrent;
        let previous = self
            .schedules
            .runs
            .iter()
            .rev()
            .find(|r| r.schedule == id && r.status.holds_slot())
            .map(|r| r.status);
        let skip = if previous == Some(RunStatus::Limit) {
            Some("the previous run is parked at a usage limit".to_string())
        } else if previous.is_some() {
            Some("the previous run is still going".to_string())
        } else if going >= max {
            Some(format!("{going} scheduled runs are going (at most {max})"))
        } else {
            None
        };
        if let Some(reason) = skip {
            run.status = RunStatus::Skipped;
            run.ended_ms = Some(now);
            run.reason = Some(reason);
        } else {
            match self.launch(id) {
                Ok((pane, agent)) => {
                    run.agent = Some(agent);
                    run.pane = Some(pane);
                }
                Err(error) => {
                    run.status = RunStatus::Failed;
                    run.ended_ms = Some(now);
                    run.reason = Some(agent::clip(&error, 300));
                }
            }
        }
        self.put_run(run.clone());
        run
    }

    /// Put schedule `id`'s prompt into its target thread as a new turn, or
    /// queue it behind the turn that is going. Never starts an agent, never
    /// raises the thread's permissions: a thread in Auto or Bypass takes it
    /// only when a person let this schedule run in that mode or a higher one
    /// (`automation_mode`); otherwise the run is skipped, and the thread is
    /// left as it is. Err: the status and reason to record.
    fn send_to_thread(
        &mut self,
        id: u64,
        thread: &str,
    ) -> Result<&'static str, (RunStatus, String)> {
        let skip = |why: &str| (RunStatus::Skipped, why.to_string());
        let (prompt, preset) = {
            let spec = self.schedule_spec(id).map_err(|e| (RunStatus::Failed, e))?;
            (spec.prompt.clone(), spec.preset.clone())
        };
        let Some(pane) = self.pane_of(thread) else {
            return Err(skip("the thread is gone"));
        };
        if self.archived(pane) {
            return Err(skip("the thread is archived"));
        }
        let mode = self.run_mode(id, &preset);
        let agent = self.panes[&pane].agent.as_deref().unwrap();
        if agent.profile.is_some() {
            return Err(skip("the thread is a profile session"));
        }
        let spec = &agent.spec;
        let held = if spec.provider == "codex" {
            0
        } else {
            rank(Some(spec.permission_mode.as_str()))
        };
        if held > rank(mode.as_deref()) {
            return Err(skip(&format!(
                "the thread runs in {}: a schedule never prompts a thread in Auto or Bypass unless \
                 a person let the schedule run in that mode",
                agent::mode_label(&spec.provider, &spec.permission_mode)
            )));
        }
        let busy = agent.busy || !agent.pending.is_empty() || !agent.queue.is_empty();
        self.agent_queue(pane, QueueAction::Add, None, Some(prompt), None)
            .map_err(|e| (RunStatus::Failed, e))?;
        Ok(if busy { QUEUED_NOTE } else { SENT_NOTE })
    }

    /// Open the agent pane of a run, in a workspace named after the schedule.
    fn launch(&mut self, id: u64) -> Result<(PaneId, String), String> {
        let spec = self
            .schedules
            .list
            .iter()
            .find(|s| s.spec.id == Some(id))
            .map(|s| s.spec.clone())
            .ok_or_else(|| format!("no schedule {id}"))?;
        let provider = self.schedule_preset(&spec.preset)?;
        // Checked again: the folder may be gone since the schedule was saved,
        // or a link in its path may now point somewhere else.
        Self::check_folder(&spec.cwd)?;
        let real =
            std::fs::canonicalize(&spec.cwd).map_err(|e| format!("{}: {e}", spec.cwd.display()))?;
        if real != spec.cwd {
            return Err(format!(
                "{} now resolves to {} (a link in its path changed since the schedule was saved); save the schedule again to run there",
                spec.cwd.display(),
                real.display()
            ));
        }
        let mode = self.run_mode(id, &spec.preset);
        self.close_finished_run(id);
        let (name, mut agent) = self.resolve_agent(
            Some(provider),
            Some(spec.preset.clone()),
            Some(spec.cwd.clone()),
            None,
        )?;
        automation_mode::apply(&mut agent, mode.as_deref())?;
        let area = self.nominal(0);
        let r = inner(area);
        let pane = self.spawn_structured(
            &name,
            agent,
            r.height.max(10),
            r.width.max(20),
            None,
            Some(&spec.prompt),
        )?;
        if let Ok(agent) = self.agent_mut(pane) {
            agent.links.scheduled = true;
        }
        self.save_links(pane);
        self.set_thread_title(pane, spec.name.clone());
        let wi = self.add_workspace(pane, Some(spec.name.clone()), area);
        self.spawned(pane, wi, false, false);
        let agent = self.panes[&pane].agent.as_deref().unwrap().id.clone();
        Ok((pane, agent))
    }

    /// One finished run's pane per schedule stays open: the one before the
    /// new run closes when it is done or failed and idle. Its history stays
    /// in the store and its summary in the run.
    fn close_finished_run(&mut self, id: u64) {
        let Some(previous) = self
            .schedules
            .runs
            .iter()
            .rev()
            .find(|r| r.schedule == id && r.agent.is_some())
        else {
            return;
        };
        if !matches!(previous.status, RunStatus::Done | RunStatus::Failed) {
            return;
        }
        let Some(pane) = previous.agent.as_deref().and_then(|a| self.pane_of(a)) else {
            return;
        };
        let idle = self.panes[&pane]
            .agent
            .as_deref()
            .is_some_and(|a| !a.busy && a.pending.is_empty() && a.limit.is_none());
        if idle {
            self.close_pane(pane);
        }
    }

    /// Start what is due. Called every tick; does its work once per second.
    pub(super) fn schedules_due(&mut self) {
        let now = (self.wall_ms() / 1000) as i64;
        if now == self.schedules.last_check {
            return;
        }
        self.schedules.last_check = now;
        self.runs_sweep();
        let grace = self.cfg.schedules.missed_grace_secs.min(MAX_GRACE_SECS) as i64;
        let zone = self.zone;
        for i in 0..self.schedules.list.len() {
            let schedule = &mut self.schedules.list[i];
            // The clock went back (after a jump forward): slots up to the
            // old `checked` would wait for it. Start from now instead.
            if schedule.spec.once.is_none() && schedule.checked > now + CLOCK_SLACK_SECS {
                schedule.checked = now;
                schedule.due = None;
                let schedule = schedule.clone();
                self.save_schedule(&schedule);
                if schedule.spec.enabled {
                    let mut run = self.new_run(id_of(&schedule.spec), now as u64 * 1000, false);
                    run.status = RunStatus::Skipped;
                    run.ended_ms = Some(run.started_ms);
                    run.reason = Some("clock moved back".into());
                    self.put_run(run);
                }
                continue;
            }
            if !schedule.spec.enabled {
                continue;
            }
            if schedule.spec.once.is_some() {
                self.once_due(i, now, grace);
                continue;
            }
            let checked = schedule.checked;
            let next = match schedule.due {
                Some((key, next)) if key == checked => next,
                _ => {
                    let next = Cron::parse(&schedule.spec.cron)
                        .ok()
                        .and_then(|c| c.next_after(checked, zone));
                    schedule.due = Some((checked, next));
                    next
                }
            };
            let Some(first) = next.filter(|&t| t <= now) else {
                continue;
            };
            let schedule = &self.schedules.list[i];
            let Ok(cron) = Cron::parse(&schedule.spec.cron) else {
                continue;
            };
            // The newest slot within the grace window: all missed slots
            // collapse into at most one run.
            let mut latest = None;
            let mut t = schedule.checked.max(now - grace - 60);
            while let Some(next) = cron.next_after(t, zone).filter(|&n| n <= now) {
                latest = Some(next);
                t = next;
            }
            let id = id_of(&schedule.spec);
            self.schedules.list[i].checked = now;
            let schedule = self.schedules.list[i].clone();
            self.save_schedule(&schedule);
            match latest {
                Some(slot) if now - slot <= grace => {
                    self.start_run(id, slot as u64 * 1000, false);
                }
                _ => {
                    let mut run = self.new_run(id, first as u64 * 1000, false);
                    run.status = RunStatus::Skipped;
                    run.ended_ms = Some(run.started_ms);
                    run.reason = Some("missed while perch was not running".into());
                    self.put_run(run);
                }
            }
        }
    }

    /// A one-time schedule at index `i`: fires once when its time has come,
    /// within the grace window like a missed cron slot; later it is recorded
    /// as missed. Either way it is done, saved before anything starts, so a
    /// restart never runs it again.
    fn once_due(&mut self, i: usize, now: i64, grace: i64) {
        let schedule = &self.schedules.list[i];
        if schedule.done {
            return;
        }
        let Some(at) = self.once_at(&schedule.spec).filter(|&at| at <= now) else {
            return;
        };
        let id = id_of(&schedule.spec);
        self.schedules.list[i].done = true;
        self.schedules.list[i].checked = now;
        let schedule = self.schedules.list[i].clone();
        self.save_schedule(&schedule);
        if now - at <= grace {
            self.start_run(id, at as u64 * 1000, false);
        } else {
            let mut run = self.new_run(id, at as u64 * 1000, false);
            run.status = RunStatus::Skipped;
            run.ended_ms = Some(run.started_ms);
            run.reason = Some("missed while perch was not running".into());
            self.put_run(run);
        }
        self.publish_schedules();
    }

    /// Runs whose pane closed or whose agent stopped without finishing, and
    /// parked runs whose agent went on (a prompt or a handoff ended the
    /// parking without `agent_resume`).
    fn runs_sweep(&mut self) {
        let changed: Vec<(usize, Option<&'static str>)> = self
            .schedules
            .runs
            .iter()
            .enumerate()
            .filter(|(_, r)| r.status.holds_slot())
            .filter_map(|(i, r)| {
                let pane = r.agent.as_deref().and_then(|a| self.pane_of(a));
                match pane.and_then(|p| self.panes[&p].agent.as_deref()) {
                    None => Some((i, Some("the pane was closed"))),
                    // A parked agent's process may be gone: it starts again
                    // with its session when it resumes.
                    Some(a) if r.status == RunStatus::Limit => {
                        a.limit.is_none().then_some((i, None))
                    }
                    Some(a) if !a.running() && !a.busy => Some((i, Some("the agent stopped"))),
                    Some(_) => None,
                }
            })
            .collect();
        let now = self.wall_ms();
        for (i, reason) in changed {
            let mut run = self.schedules.runs[i].clone();
            match reason {
                Some(reason) => {
                    run.status = RunStatus::Failed;
                    run.ended_ms = Some(now);
                    run.reason = Some(reason.into());
                }
                None => {
                    run.status = RunStatus::Running;
                    run.ended_ms = None;
                }
            }
            self.put_run(run);
        }
    }

    /// The agent's newest message, as a run's summary.
    fn summary(&self, pane: PaneId) -> Option<String> {
        let agent = self.panes.get(&pane)?.agent.as_deref()?;
        let after = agent.oldest_in_memory()?.saturating_sub(1);
        agent
            .in_memory(after, agent::MEMORY_EVENTS)?
            .iter()
            .rev()
            .filter_map(|(_, json)| serde_json::from_str::<Value>(json).ok())
            .find(|e| e["kind"] == "text")
            .and_then(|e| {
                e["text"]
                    .as_str()
                    .map(|t| agent::clip(t.trim(), MAX_SUMMARY))
            })
    }

    /// Follow a run's agent: needs you while a request is open, done or
    /// failed when its turn ends, limit when it is parked at a usage limit.
    pub(super) fn run_observe(&mut self, pane: PaneId, events: &[Value]) {
        if !self
            .schedules
            .runs
            .iter()
            .any(|r| r.status.active() || r.status == RunStatus::Limit)
        {
            return;
        }
        let Some(agent) = self.panes.get(&pane).and_then(|p| p.agent.as_deref()) else {
            return;
        };
        let Some(run) = self.schedules.runs.iter().rev().find(|r| {
            r.agent.as_deref() == Some(agent.id.as_str())
                && (r.status.active() || r.status == RunStatus::Limit)
        }) else {
            return;
        };
        let mut run = run.clone();
        let now = self.wall_ms();
        let end = events.iter().rev().find(|e| e["kind"] == "turn_end");
        let status = if events.iter().any(|e| e["kind"] == "limit") {
            // Handed over by the fallback: still going on the other provider.
            if agent.limit.is_some() {
                RunStatus::Limit
            } else {
                RunStatus::Running
            }
        } else if !agent.pending.is_empty() {
            RunStatus::NeedsYou
        } else if let Some(end) = end {
            if end["is_error"] == true {
                run.reason = Some(agent::clip(end["text"].as_str().unwrap_or("").trim(), 300));
                RunStatus::Failed
            } else if end["stopped"] == true {
                // It did not do its job, so it is no `Done` run.
                run.reason = Some(STOPPED_REASON.into());
                RunStatus::Failed
            } else {
                RunStatus::Done
            }
        } else if run.status == RunStatus::NeedsYou {
            RunStatus::Running
        } else {
            return;
        };
        if status == run.status && end.is_none() {
            return;
        }
        run.status = status;
        run.ended_ms = (!status.active()).then_some(now);
        if !status.active() {
            run.summary = self.summary(pane);
        }
        self.put_run(run);
    }

    /// A parked run's agent resumed after its usage limit (#31).
    pub(super) fn run_resumed(&mut self, pane: PaneId) {
        let Some(agent) = self.panes.get(&pane).and_then(|p| p.agent.as_deref()) else {
            return;
        };
        let id = agent.id.clone();
        if let Some(run) = self
            .schedules
            .runs
            .iter()
            .rev()
            .find(|r| r.agent.as_deref() == Some(&id) && r.status == RunStatus::Limit)
        {
            let mut run = run.clone();
            run.status = RunStatus::Running;
            run.ended_ms = None;
            self.put_run(run);
        }
    }

    /// History was purged: run summaries of those agents go too, and so do
    /// failure reasons taken from their output.
    pub(super) fn runs_forget(&mut self, agents: Option<&[String]>) {
        let forget: Vec<RunMeta> = self
            .schedules
            .runs
            .iter()
            .filter(|r| r.summary.is_some() || agent_reason(r))
            .filter(|r| agents.is_none_or(|a| r.agent.as_ref().is_some_and(|id| a.contains(id))))
            .cloned()
            .collect();
        for mut run in forget {
            run.summary = None;
            if agent_reason(&run) {
                run.reason = Some(PURGED_REASON.into());
            }
            self.put_run(run);
        }
    }
}

/// Reasons perch itself gives a run that had an agent; any other reason on
/// such a run is the agent's own text (a failed turn's message).
const PERCH_REASONS: [&str; 7] = [
    SENT_NOTE,
    QUEUED_NOTE,
    STOPPED_REASON,
    "the pane was closed",
    "the agent stopped",
    "perch restarted during the run",
    PURGED_REASON,
];
const SENT_NOTE: &str = "sent to the thread as a new turn";
const QUEUED_NOTE: &str = "queued: the thread was busy";
pub(super) const STOPPED_REASON: &str = "stopped before it finished";
const PURGED_REASON: &str = "the turn failed (details purged with the history)";

fn agent_reason(run: &RunMeta) -> bool {
    run.agent.is_some()
        && run
            .reason
            .as_deref()
            .is_some_and(|r| !PERCH_REASONS.contains(&r))
}

#[cfg(test)]
mod tests {
    use super::super::agent_panes::tests::Harness;
    use super::super::cron;
    use super::*;
    use crate::proto::{ClientMsg, Request};

    /// 2027-01-15 08:00 UTC.
    const T0: u64 = 1_800_000_000;

    fn harness(name: &str, store: bool) -> Harness {
        let mut h = if store {
            Harness::with_store(name)
        } else {
            Harness::new(name)
        };
        h.server.zone = cron::utc;
        h.server.clock = Some((T0 - 3600) * 1000);
        h
    }

    fn at(h: &mut Harness, secs: u64) {
        h.server.clock = Some(secs * 1000);
        h.server.tick();
    }

    fn spec(h: &Harness, name: &str, cron: &str, prompt: &str) -> ScheduleSpec {
        ScheduleSpec {
            id: None,
            once: None,
            thread: None,
            name: name.into(),
            cron: cron.into(),
            preset: "fake-agent".into(),
            prompt: prompt.into(),
            cwd: h.dir.clone(),
            enabled: true,
            rev: 0,
        }
    }

    fn add(h: &mut Harness, name: &str, cron: &str, prompt: &str) -> u64 {
        let spec = spec(h, name, cron, prompt);
        h.server.schedule_save(spec).unwrap().spec.id.unwrap()
    }

    fn runs(h: &Harness, id: u64) -> Vec<RunMeta> {
        h.server
            .schedules
            .runs
            .iter()
            .filter(|r| r.schedule == id)
            .cloned()
            .collect()
    }

    fn wait_status(h: &mut Harness, id: u64, status: RunStatus) {
        h.pump("run status", |s| {
            s.schedules
                .runs
                .iter()
                .rev()
                .find(|r| r.schedule == id)
                .is_some_and(|r| r.status == status)
        });
    }

    #[test]
    fn a_schedule_runs_on_time_and_keeps_its_run() {
        let mut h = harness("sched-run", false);
        let id = add(&mut h, "nightly", "0 8 * * *", "summarise");
        let meta = &h.server.schedule_metas()[0];
        assert_eq!(meta.next_run, Some(T0 * 1000));
        at(&mut h, T0 - 1);
        assert!(runs(&h, id).is_empty());
        at(&mut h, T0);
        let run = runs(&h, id).pop().unwrap();
        assert_eq!(run.status, RunStatus::Running);
        assert_eq!(run.scheduled_ms, T0 * 1000);
        let pane = run.pane.unwrap();
        assert_eq!(h.server.panes[&pane].meta().title, "nightly");
        assert!(
            h.server
                .workspaces
                .iter()
                .any(|w| w.name.as_deref() == Some("nightly"))
        );
        wait_status(&mut h, id, RunStatus::Done);
        let run = runs(&h, id).pop().unwrap();
        assert_eq!(run.summary.as_deref(), Some("echo: summarise"));
        assert!(run.ended_ms.is_some());
        let meta = &h.server.schedule_metas()[0];
        assert_eq!(meta.runs[0].pane, Some(pane), "a run links to its pane");
        assert_eq!(meta.next_run, Some((T0 + 86400) * 1000));
        // Once per slot.
        at(&mut h, T0 + 30);
        assert_eq!(runs(&h, id).len(), 1);
        // The next run closes this finished run's pane.
        at(&mut h, T0 + 86400);
        assert_eq!(runs(&h, id).len(), 2);
        assert!(!h.server.panes.contains_key(&pane));
    }

    #[test]
    fn a_saved_auto_or_bypass_default_never_reaches_a_scheduled_run() {
        let mut h = harness("sched-default-mode", false);
        h.server
            .mode_defaults
            .set("claude", Some("bypassPermissions"), true)
            .unwrap();
        let id = add(&mut h, "nightly", "0 8 * * *", "summarise");
        at(&mut h, T0);
        let pane = runs(&h, id).pop().unwrap().pane.unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.spec.permission_mode, "default");
        assert!(!agent.spec.chosen_mode);
    }

    #[test]
    fn a_thread_a_schedule_started_never_gets_thread_access() {
        let mut h = harness("sched-thread-access", true);
        h.server.cfg.agents.thread_access = true;
        let id = add(&mut h, "nightly", "0 8 * * *", "summarise");
        at(&mut h, T0);
        let pane = runs(&h, id).pop().unwrap().pane.unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert!(agent.links.scheduled, "marked as started by a schedule");
        let token = h.server.panes[&pane].token.clone();
        assert!(h.server.thread_caller(Some(pane), Some(&token)).is_err());
        wait_status(&mut h, id, RunStatus::Done);
        // The mark outlives the run list and the daemon.
        let mut h = h.restart_with(|cfg| cfg.agents.thread_access = true);
        h.server.schedules.runs.clear();
        let (&pane, session) = h
            .server
            .panes
            .iter()
            .find(|(_, p)| p.agent.is_some())
            .unwrap();
        assert!(session.agent.as_deref().unwrap().links.scheduled);
        let token = session.token.clone();
        assert!(h.server.thread_caller(Some(pane), Some(&token)).is_err());
    }

    #[test]
    fn a_scheduled_runs_mode_switched_by_hand_does_not_outlive_the_daemon() {
        let mut h = harness("sched-mode-hand", true);
        let id = add(&mut h, "keep", "0 8 * * *", "persist");
        at(&mut h, T0);
        wait_status(&mut h, id, RunStatus::Done);
        let pane = runs(&h, id).pop().unwrap().pane.unwrap();
        h.server.agent_set_mode(pane, "auto", false).unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.spec.permission_mode, "auto", "for this daemon");
        let h = h.restart();
        let agent = h
            .server
            .panes
            .values()
            .find_map(|p| p.agent.as_deref())
            .unwrap();
        assert_eq!(agent.spec.permission_mode, "default", "its preset's again");
        assert!(!agent.spec.chosen_mode);
    }

    #[test]
    fn a_run_waits_for_approval_in_the_inbox_and_blocks_the_next() {
        let mut h = harness("sched-ask", false);
        let id = add(&mut h, "ask", "*/5 * * * *", "touch made.txt");
        at(&mut h, T0);
        wait_status(&mut h, id, RunStatus::NeedsYou);
        let pane = runs(&h, id)[0].pane.unwrap();
        assert!(h.server.panes[&pane].ring.is_some(), "rings for the inbox");
        at(&mut h, T0 + 300);
        let second = runs(&h, id).pop().unwrap();
        assert_eq!(second.status, RunStatus::Skipped);
        assert_eq!(
            second.reason.as_deref(),
            Some("the previous run is still going")
        );
        let skipped = h.server.schedule_run_now(id, None).unwrap();
        assert_eq!(skipped.status, RunStatus::Skipped);
        // Nothing approved it.
        assert!(!h.dir.join("made.txt").exists());
        let log = std::fs::read_to_string(h.dir.join("fake.log")).unwrap();
        assert!(!log.contains("\"answer\""));
    }

    #[test]
    fn at_most_max_concurrent_runs_go_at_once() {
        let mut h = harness("sched-max", false);
        h.server.cfg.schedules.max_concurrent = 1;
        let a = add(&mut h, "a", "0 8 * * *", "hang");
        let b = add(&mut h, "b", "0 8 * * *", "hang");
        at(&mut h, T0);
        assert_eq!(runs(&h, a)[0].status, RunStatus::Running);
        let skipped = &runs(&h, b)[0];
        assert_eq!(skipped.status, RunStatus::Skipped);
        assert!(skipped.reason.as_deref().unwrap().contains("at most 1"));
        assert_eq!(h.server.panes.len(), 1);
    }

    #[test]
    fn missed_runs_start_once_within_the_grace_window_after_a_restart() {
        let mut h = harness("sched-missed", true);
        h.server.clock = Some((T0 - 3660) * 1000);
        let every5 = add(&mut h, "every5", "*/5 * * * *", "tick");
        let daily = add(&mut h, "daily", "0 8 * * *", "daily");
        let early = add(&mut h, "early", "15 7 * * *", "early");
        let hang = add(&mut h, "hang", "0 7 * * *", "hang");
        at(&mut h, T0 - 3600);
        wait_status(&mut h, hang, RunStatus::NeedsYou);
        // The daemon is down from 07:00 to 08:30.
        let mut h = h.restart();
        h.server.zone = cron::utc;
        assert_eq!(h.server.schedules.list.len(), 4);
        let going = runs(&h, hang).pop().unwrap();
        assert_eq!(going.status, RunStatus::Failed);
        assert_eq!(
            going.reason.as_deref(),
            Some("perch restarted during the run")
        );
        at(&mut h, T0 + 1800);
        // 17 missed slots: one run, for the newest.
        let r: Vec<RunMeta> = runs(&h, every5)
            .into_iter()
            .filter(|r| r.scheduled_ms > (T0 - 3600) * 1000)
            .collect();
        assert_eq!(r.len(), 1, "{r:?}");
        assert_eq!(r[0].scheduled_ms, (T0 + 1800) * 1000);
        assert_eq!(r[0].status, RunStatus::Running);
        let r = runs(&h, daily);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].scheduled_ms, T0 * 1000);
        // 07:15 is 75 minutes ago, beyond the hour of grace.
        let r = runs(&h, early);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].status, RunStatus::Skipped);
        assert_eq!(
            r[0].reason.as_deref(),
            Some("missed while perch was not running")
        );
        let count = runs(&h, every5).len();
        at(&mut h, T0 + 1801);
        assert_eq!(runs(&h, every5).len(), count, "never a burst");
    }

    #[test]
    fn schedules_and_runs_survive_a_restart() {
        let mut h = harness("sched-persist", true);
        let id = add(&mut h, "keep", "0 8 * * *", "persist");
        at(&mut h, T0);
        wait_status(&mut h, id, RunStatus::Done);
        let before = h.server.schedule_metas();
        let mut h = h.restart();
        h.server.zone = cron::utc;
        h.server.clock = Some((T0 + 60) * 1000);
        let mut after = h.server.schedule_metas();
        let mut before = before;
        for m in before.iter_mut().chain(after.iter_mut()) {
            for r in &mut m.runs {
                r.pane = None;
            }
        }
        assert_eq!(after, before);
        h.server.schedule_delete(id, None).unwrap();
        let h = h.restart();
        assert!(h.server.schedule_metas().is_empty());
    }

    #[test]
    fn ids_are_never_reused_and_stale_revisions_are_refused() {
        let mut h = harness("sched-ids", true);
        let a = add(&mut h, "a", "0 8 * * *", "a");
        let b = add(&mut h, "b", "0 8 * * *", "b");
        h.server.schedule_delete(b, None).unwrap();
        let c = add(&mut h, "c", "0 8 * * *", "c");
        assert_eq!((a, b, c), (1, 2, 3));
        // The newest id is gone too, and the daemon restarts.
        h.server.schedule_delete(c, None).unwrap();
        let mut h = h.restart();
        h.server.zone = cron::utc;
        let d = add(&mut h, "d", "0 8 * * *", "d");
        assert_eq!(d, 4, "an id is never handed out twice");
        // A client acting on an old copy of `a` is refused.
        let loaded = h.server.schedule_metas()[0].spec.clone();
        assert_eq!((loaded.id, loaded.rev), (Some(a), 1));
        let mut edit = loaded.clone();
        edit.prompt = "edited".into();
        let saved = h.server.schedule_save(edit.clone()).unwrap().spec;
        assert_eq!(saved.rev, 2);
        let err = h.server.schedule_save(edit).unwrap_err();
        assert!(err.contains("changed since it was loaded"), "{err}");
        let err = h.server.schedule_run_now(a, Some(1)).unwrap_err();
        assert!(err.contains("changed since"), "{err}");
        let err = h.server.schedule_delete(a, Some(1)).unwrap_err();
        assert!(err.contains("changed since"), "{err}");
        let err = h.server.schedule_enable(a, false, 1).unwrap_err();
        assert!(err.contains("changed since"), "{err}");
        // The toggle changes `enabled` and nothing else.
        let off = h.server.schedule_enable(a, false, 2).unwrap().spec;
        assert_eq!(
            off,
            ScheduleSpec {
                enabled: false,
                rev: 3,
                ..saved
            }
        );
        let reply = h.server.request(Request::ScheduleEnable {
            id: a,
            enabled: true,
            rev: 3,
        });
        assert_eq!(reply["ok"], true, "{reply}");
        assert_eq!(reply["schedule"]["enabled"], true);
        assert_eq!(reply["schedule"]["prompt"], "edited");
        h.server.schedule_delete(a, Some(4)).unwrap();
    }

    #[test]
    fn a_far_away_slot_is_not_searched_again_every_second() {
        let mut h = harness("sched-yearly", false);
        add(&mut h, "yearly", "@yearly", "happy new year");
        let calls = || cron::NEXT_AFTER_CALLS.with(|c| c.get());
        at(&mut h, T0);
        let before = calls();
        for secs in 1..=120 {
            at(&mut h, T0 + secs);
        }
        assert_eq!(calls(), before, "the next slot comes from the cache");
    }

    #[test]
    fn a_clock_that_moved_back_does_not_silence_a_schedule() {
        let mut h = harness("sched-clock", false);
        let id = add(&mut h, "daily", "0 8 * * *", "daily");
        // The clock jumps ten days ahead, then back.
        at(&mut h, T0 + 10 * 86400 + 30);
        wait_status(&mut h, id, RunStatus::Done);
        at(&mut h, T0 - 1800);
        let back = runs(&h, id).pop().unwrap();
        assert_eq!(back.status, RunStatus::Skipped);
        assert_eq!(back.reason.as_deref(), Some("clock moved back"));
        assert_eq!(h.server.schedules.list[0].checked, (T0 - 1800) as i64);
        // Today's 08:00 runs as usual.
        at(&mut h, T0);
        let run = runs(&h, id).pop().unwrap();
        assert_eq!(run.scheduled_ms, T0 * 1000);
        assert_eq!(run.status, RunStatus::Running);
        // Small steps back (within the slack) change nothing.
        let count = runs(&h, id).len();
        at(&mut h, T0 + 100);
        at(&mut h, T0 + 50);
        assert_eq!(runs(&h, id).len(), count);
    }

    #[test]
    fn schedules_follow_the_agent_rules() {
        let mut h = harness("sched-rules", false);
        let mut bad = spec(&h, "x", "0 8 * * *", "p");
        bad.cwd = h.dir.join("missing");
        assert!(
            h.server
                .schedule_save(bad.clone())
                .unwrap_err()
                .contains("not a folder")
        );
        bad.cwd = "relative".into();
        assert!(
            h.server
                .schedule_save(bad)
                .unwrap_err()
                .contains("absolute")
        );
        let mut shell = spec(&h, "x", "0 8 * * *", "p");
        shell.preset = "shell".into();
        assert!(
            h.server
                .schedule_save(shell)
                .unwrap_err()
                .contains("not an agent preset")
        );
        let cron = spec(&h, "x", "61 8 * * *", "p");
        assert!(h.server.schedule_save(cron).is_err());
        let empty = spec(&h, "x", "0 8 * * *", " ");
        assert!(h.server.schedule_save(empty).is_err());
        // A folder removed after saving: the run fails, nothing falls back.
        let gone = h.dir.join("gone");
        std::fs::create_dir(&gone).unwrap();
        let mut s = spec(&h, "gone", "0 8 * * *", "p");
        s.cwd = gone.clone();
        let id = h.server.schedule_save(s).unwrap().spec.id.unwrap();
        std::fs::remove_dir(&gone).unwrap();
        let run = h.server.schedule_run_now(id, None).unwrap();
        assert_eq!(run.status, RunStatus::Failed);
        assert!(run.reason.unwrap().contains("not a folder"));
        assert!(h.server.panes.is_empty());
        // Changing schedules is refused inside panes; listing is read access.
        let save = Request::ScheduleSave {
            schedule: spec(&h, "x", "0 8 * * *", "p"),
        };
        assert!(save.refused_in_pane());
        assert!(Request::ScheduleRun { id, rev: None }.refused_in_pane());
        assert!(Request::ScheduleDelete { id, rev: None }.refused_in_pane());
        assert!(
            Request::ScheduleEnable {
                id,
                enabled: false,
                rev: 1
            }
            .refused_in_pane()
        );
        assert!(!Request::ScheduleList.refused_in_pane());
        assert!(!Request::ScheduleGet { id }.refused_in_pane());
        assert_eq!(
            super::super::remote::access(&ClientMsg::ScheduleSubscribe),
            crate::auth::Access::Read
        );
    }

    #[test]
    fn the_folder_is_stored_resolved_and_a_swapped_link_fails_the_run() {
        use std::os::unix::fs::symlink;
        let mut h = harness("sched-cwd", false);
        let real = h.dir.join("real");
        let other = h.dir.join("other");
        std::fs::create_dir(&real).unwrap();
        std::fs::create_dir(&other).unwrap();
        let real = std::fs::canonicalize(&real).unwrap();
        symlink(&real, h.dir.join("link")).unwrap();
        let mut s = spec(&h, "linked", "0 8 * * *", "p");
        s.cwd = h.dir.join("link");
        let saved = h.server.schedule_save(s).unwrap().spec;
        assert_eq!(saved.cwd, real, "stored resolved");
        // After saving, the folder is replaced by a link to another one.
        std::fs::rename(&real, h.dir.join("real-old")).unwrap();
        symlink(&other, &real).unwrap();
        let run = h.server.schedule_run_now(saved.id.unwrap(), None).unwrap();
        assert_eq!(run.status, RunStatus::Failed);
        let reason = run.reason.unwrap();
        assert!(reason.contains("now resolves to"), "{reason}");
        assert!(h.server.panes.is_empty());
    }

    #[test]
    fn watchers_get_clipped_prompts_and_get_has_the_whole_one() {
        let mut h = harness("sched-clip", false);
        let long = "é".repeat(300);
        let id = add(&mut h, "long", "0 8 * * *", &long);
        add(&mut h, "short", "0 8 * * *", "short");
        let watched = h.server.watched_metas();
        assert_eq!(watched[0].spec.prompt.chars().count(), SENT_PROMPT);
        assert!(watched[0].prompt_clipped);
        assert_eq!(watched[1].spec.prompt, "short");
        assert!(!watched[1].prompt_clipped);
        let wire = serde_json::to_value(&watched[1]).unwrap();
        assert!(wire.get("prompt_clipped").is_none());
        let reply = h.server.request(Request::ScheduleGet { id });
        assert_eq!(reply["schedule"]["prompt"], long.as_str());
        assert!(reply["schedule"].get("prompt_clipped").is_none());
        // Fetching the whole prompt is a request: full scope only.
        let msg = ClientMsg::Request {
            id: 1,
            req: Request::ScheduleGet { id },
        };
        assert!(
            crate::auth::Scope::View
                .check(super::super::remote::access(&msg))
                .is_err()
        );
    }

    #[test]
    fn purging_history_drops_run_summaries() {
        let mut h = harness("sched-purge", true);
        let id = add(&mut h, "p", "0 8 * * *", "secret");
        at(&mut h, T0);
        wait_status(&mut h, id, RunStatus::Done);
        assert!(runs(&h, id)[0].summary.is_some());
        // A failed turn keeps the agent's error text as its reason.
        let mut failed = runs(&h, id)[0].clone();
        failed.id = 99;
        failed.status = RunStatus::Failed;
        failed.reason = Some("API error: secret token abc".into());
        h.server.put_run(failed);
        let mut closed = runs(&h, id)[0].clone();
        closed.id = 100;
        closed.status = RunStatus::Failed;
        closed.summary = None;
        closed.reason = Some("the pane was closed".into());
        h.server.put_run(closed);
        h.server.agents_purge(None).unwrap();
        let r = runs(&h, id);
        assert!(r.iter().all(|r| r.summary.is_none()), "{r:?}");
        assert_eq!(r[1].reason.as_deref(), Some(PURGED_REASON));
        assert_eq!(r[2].reason.as_deref(), Some("the pane was closed"));
        let h = h.restart();
        let r = &h.server.schedules.runs;
        assert!(r.iter().all(|r| r.summary.is_none()));
        assert!(
            !r.iter()
                .any(|r| r.reason.as_deref().is_some_and(|t| t.contains("secret")))
        );
    }

    #[test]
    fn a_parked_run_blocks_its_next_slots_instead_of_piling_up_panes() {
        let mut h = harness("sched-limit-pile", false);
        let prompt = format!("limit {}", T0 + 7200);
        let id = add(&mut h, "every5", "*/5 * * * *", &prompt);
        at(&mut h, T0);
        wait_status(&mut h, id, RunStatus::Limit);
        // Five more slots while it is parked: skipped, no new panes.
        for slot in 1..=5 {
            at(&mut h, T0 + slot * 300);
        }
        let r = runs(&h, id);
        assert_eq!(r.len(), 6, "{r:?}");
        assert_eq!(r[0].status, RunStatus::Limit);
        for run in &r[1..] {
            assert_eq!(run.status, RunStatus::Skipped);
            assert_eq!(
                run.reason.as_deref(),
                Some("the previous run is parked at a usage limit")
            );
        }
        assert_eq!(h.server.panes.len(), 1);
        // Run now follows the same rule.
        assert_eq!(
            h.server.schedule_run_now(id, None).unwrap().status,
            RunStatus::Skipped
        );
        // Closing the parked pane ends its run, and the next slot runs.
        let pane = r[0].pane.unwrap();
        h.server.close_pane(pane);
        at(&mut h, T0 + 1801);
        let parked = &runs(&h, id)[0];
        assert_eq!(parked.status, RunStatus::Failed);
        assert_eq!(parked.reason.as_deref(), Some("the pane was closed"));
        // The 08:30 slot, handled in the same check, starts again.
        let next = runs(&h, id).pop().unwrap();
        assert_eq!(next.scheduled_ms, (T0 + 1800) * 1000);
        assert_eq!(next.status, RunStatus::Running);
        assert_eq!(h.server.panes.len(), 1);
    }

    #[test]
    fn parked_runs_count_toward_max_concurrent_so_resumes_respect_it() {
        let mut h = harness("sched-limit-cap", false);
        h.server.cfg.schedules.max_concurrent = 2;
        let prompt = format!("limit {}", T0 + 600);
        let a = add(&mut h, "a", "0 8 * * *", &prompt);
        let b = add(&mut h, "b", "0 8 * * *", &prompt);
        let c = add(&mut h, "c", "1 8 * * *", "later");
        at(&mut h, T0);
        wait_status(&mut h, a, RunStatus::Limit);
        wait_status(&mut h, b, RunStatus::Limit);
        at(&mut h, T0 + 60);
        let skipped = &runs(&h, c)[0];
        assert_eq!(skipped.status, RunStatus::Skipped);
        assert!(skipped.reason.as_deref().unwrap().contains("at most 2"));
        assert_eq!(h.server.panes.len(), 2);
        // Both resume after the reset: still two, never more than the cap.
        at(&mut h, T0 + 660);
        let holding = h
            .server
            .schedules
            .runs
            .iter()
            .filter(|r| r.status.holds_slot())
            .count();
        assert!(holding <= 2, "{holding}");
        wait_status(&mut h, a, RunStatus::Done);
        wait_status(&mut h, b, RunStatus::Done);
    }

    #[test]
    fn a_run_at_a_usage_limit_is_parked_and_goes_on_after_the_reset() {
        let mut h = harness("sched-limit", false);
        let prompt = format!("limit {}", T0 + 600);
        let id = add(&mut h, "limited", "0 8 * * *", &prompt);
        at(&mut h, T0);
        wait_status(&mut h, id, RunStatus::Limit);
        at(&mut h, T0 + 660);
        assert_eq!(runs(&h, id)[0].status, RunStatus::Running);
        wait_status(&mut h, id, RunStatus::Done);
        let run = runs(&h, id).pop().unwrap();
        assert!(
            run.summary
                .unwrap()
                .starts_with("echo: The usage limit has reset")
        );
    }

    #[test]
    fn a_parked_run_goes_on_in_the_lowered_mode() {
        let mut h = harness("sched-limit-lower", false);
        let prompt = format!("limit {}", T0 + 600);
        let id = add(&mut h, "parked", "0 8 * * *", &prompt);
        let rev = |h: &Harness| h.server.schedule_spec(id).unwrap().rev;
        h.server
            .schedule_mode(id, rev(&h), Some("bypassPermissions"), true)
            .unwrap();
        at(&mut h, T0);
        wait_status(&mut h, id, RunStatus::Limit);
        let pane = runs(&h, id)[0].pane.unwrap();
        let mode = |h: &Harness| {
            let agent = h.server.panes[&pane].agent.as_deref().unwrap();
            (agent.spec.permission_mode.clone(), agent.limit.is_some())
        };
        assert_eq!(mode(&h), ("bypassPermissions".into(), true));
        // Bypass to Auto: still parked, now in Auto.
        h.server
            .schedule_mode(id, rev(&h), Some("auto"), false)
            .unwrap();
        assert_eq!(mode(&h), ("auto".into(), true));
        // Back to Ask by an edit of the prompt: its preset's mode.
        let mut spec = h.server.schedule_spec(id).unwrap().clone();
        spec.prompt = format!("limit {}", T0 + 900);
        h.server.schedule_save(spec).unwrap();
        assert_eq!(mode(&h), ("default".into(), true));
        assert_eq!(runs(&h, id)[0].status, RunStatus::Limit);
    }

    fn once_spec(h: &Harness, name: &str, at: &str, prompt: &str) -> ScheduleSpec {
        let mut spec = spec(h, name, "", prompt);
        spec.once = Some(at.into());
        spec
    }

    fn add_once(h: &mut Harness, at: &str) -> u64 {
        let spec = once_spec(h, "once", at, "check it");
        h.server.schedule_save(spec).unwrap().spec.id.unwrap()
    }

    fn thread_schedule(h: &mut Harness, agent: &str, at: &str, prompt: &str) -> u64 {
        let mut spec = once_spec(h, "follow up", at, prompt);
        spec.thread = Some(agent.into());
        h.server.schedule_save(spec).unwrap().spec.id.unwrap()
    }

    fn agent_id(h: &Harness, pane: PaneId) -> String {
        h.server.panes[&pane].agent.as_deref().unwrap().id.clone()
    }

    #[test]
    fn local_times_parse_and_bad_ones_are_refused() {
        assert_eq!(
            cron::parse_local(cron::utc, "2027-01-15T08:00"),
            Ok(T0 as i64)
        );
        for bad in [
            "2027-01-15 08:00",
            "2027-01-15T8:00",
            "2027-13-15T08:00",
            "2027-02-31T08:00",
            "2027-01-15T24:00",
            "soon",
        ] {
            assert!(cron::parse_local(cron::utc, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_one_time_schedule_runs_once_and_shows_as_done() {
        let mut h = harness("sched-once", false);
        let id = add_once(&mut h, "2027-01-15T08:00");
        let meta = &h.server.schedule_metas()[0];
        assert_eq!(meta.next_run, Some(T0 * 1000));
        assert!(!meta.done);
        at(&mut h, T0 - 1);
        assert!(runs(&h, id).is_empty());
        at(&mut h, T0);
        wait_status(&mut h, id, RunStatus::Done);
        assert_eq!(runs(&h, id).len(), 1);
        let meta = &h.server.schedule_metas()[0];
        assert!(meta.done, "kept in the list, marked done");
        assert_eq!(meta.next_run, None);
        at(&mut h, T0 + 60);
        at(&mut h, T0 + 86400);
        assert_eq!(runs(&h, id).len(), 1, "never again");
        assert_eq!(h.server.schedules.list.len(), 1);
    }

    #[test]
    fn a_done_one_time_schedule_is_not_run_again_after_a_restart() {
        let mut h = harness("sched-once-restart", true);
        let id = add_once(&mut h, "2027-01-15T08:00");
        at(&mut h, T0);
        wait_status(&mut h, id, RunStatus::Done);
        let mut h = h.restart();
        h.server.zone = cron::utc;
        assert!(h.server.schedule_metas()[0].done);
        at(&mut h, T0 + 5);
        at(&mut h, T0 + 600);
        assert_eq!(runs(&h, id).len(), 1);
    }

    #[test]
    fn a_one_time_schedule_missed_while_down_follows_the_cron_rules() {
        let mut h = harness("sched-once-missed", true);
        h.server.clock = Some((T0 - 7200) * 1000);
        let soon = add_once(&mut h, "2027-01-15T07:30");
        let late = add_once(&mut h, "2027-01-15T06:30");
        // Down from 06:00 to 08:10: 07:30 is 40 minutes ago, inside the 50
        // minutes of grace set below; 06:30 is outside it.
        let mut h = h.restart_with(|c| c.schedules.missed_grace_secs = 3000);
        h.server.zone = cron::utc;
        at(&mut h, T0 + 600);
        let r = runs(&h, soon);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].status, RunStatus::Running);
        let r = runs(&h, late);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].status, RunStatus::Skipped);
        assert_eq!(
            r[0].reason.as_deref(),
            Some("missed while perch was not running")
        );
        assert!(h.server.schedule_metas().iter().all(|m| m.done));
    }

    #[test]
    fn a_past_time_is_refused_and_a_new_time_arms_a_done_schedule_again() {
        let mut h = harness("sched-once-past", false);
        let refused = h
            .server
            .schedule_save(once_spec(&h, "p", "2027-01-15T06:59", "x"))
            .unwrap_err();
        assert!(refused.contains("already in the past"), "{refused}");
        assert!(refused.contains("2027-01-15T07:00"), "{refused}");
        assert!(h.server.schedules.list.is_empty());
        let both = {
            let mut s = once_spec(&h, "p", "2027-01-15T09:00", "x");
            s.cron = "0 8 * * *".into();
            s
        };
        assert!(h.server.schedule_save(both).is_err());
        let id = add_once(&mut h, "2027-01-15T08:00");
        at(&mut h, T0);
        let mut edit = once_spec(&h, "once", "2027-01-15T08:00", "check it");
        edit.id = Some(id);
        edit.rev = h.server.schedule_metas()[0].spec.rev;
        // Same time on a done schedule is fine; the schedule stays done.
        let meta = h.server.schedule_save(edit.clone()).unwrap();
        assert!(meta.done);
        edit.rev = meta.spec.rev;
        edit.once = Some("2027-01-15T09:00".into());
        let meta = h.server.schedule_save(edit).unwrap();
        assert!(!meta.done);
        assert_eq!(meta.next_run, Some((T0 + 3600) * 1000));
    }

    #[test]
    fn a_thread_target_sends_a_new_turn_in_that_thread() {
        let mut h = harness("sched-thread", false);
        let pane = h.new_agent();
        let agent = agent_id(&h, pane);
        let id = thread_schedule(&mut h, &agent, "2027-01-15T08:00", "status?");
        let panes = h.server.panes.len();
        at(&mut h, T0);
        let run = runs(&h, id).pop().unwrap();
        assert_eq!(run.status, RunStatus::Done);
        assert_eq!(run.reason.as_deref(), Some(SENT_NOTE));
        assert_eq!(run.agent.as_deref(), Some(agent.as_str()));
        assert_eq!(h.server.panes.len(), panes, "no new agent");
        h.pump("the turn", |s| {
            s.panes[&pane].agent.as_deref().is_some_and(|a| !a.busy)
        });
        assert!(
            h.events(pane)
                .iter()
                .any(|e| e["kind"] == "text" && e["text"] == "echo: status?")
        );
    }

    #[test]
    fn a_thread_target_queues_behind_a_busy_thread() {
        let mut h = harness("sched-thread-busy", false);
        let pane = h.new_agent();
        h.server.agent_prompt(pane, "hang").unwrap();
        h.pump("the request", |s| {
            s.panes[&pane]
                .agent
                .as_deref()
                .is_some_and(|a| !a.pending.is_empty())
        });
        let agent = agent_id(&h, pane);
        let id = thread_schedule(&mut h, &agent, "2027-01-15T08:00", "later");
        at(&mut h, T0);
        let run = runs(&h, id).pop().unwrap();
        assert_eq!(run.status, RunStatus::Done);
        assert_eq!(run.reason.as_deref(), Some(QUEUED_NOTE));
        let queue = &h.server.panes[&pane].agent.as_deref().unwrap().queue;
        assert_eq!(queue.len(), 1);
        assert_eq!(queue[0].text, "later");
    }

    #[test]
    fn a_thread_target_that_is_archived_or_gone_is_skipped_and_starts_nothing() {
        let mut h = harness("sched-thread-gone", false);
        let archived = h.new_agent();
        let gone = h.new_agent();
        let a = agent_id(&h, archived);
        let g = agent_id(&h, gone);
        let ra = thread_schedule(&mut h, &a, "2027-01-15T08:00", "x");
        let rg = thread_schedule(&mut h, &g, "2027-01-15T08:00", "x");
        h.server.close_pane(gone);
        h.server
            .panes
            .get_mut(&archived)
            .unwrap()
            .agent
            .as_mut()
            .unwrap()
            .links
            .archived = true;
        let panes = h.server.panes.len();
        let events = h.events(archived).len();
        at(&mut h, T0);
        let r = runs(&h, ra).pop().unwrap();
        assert_eq!(r.status, RunStatus::Skipped);
        assert_eq!(r.reason.as_deref(), Some("the thread is archived"));
        let r = runs(&h, rg).pop().unwrap();
        assert_eq!(r.status, RunStatus::Skipped);
        assert_eq!(r.reason.as_deref(), Some("the thread is gone"));
        assert_eq!(h.server.panes.len(), panes, "nothing was started");
        assert_eq!(h.events(archived).len(), events, "nothing was sent");
        // Saving a schedule for either is refused up front.
        let mut spec = once_spec(&h, "n", "2027-01-15T09:00", "x");
        spec.thread = Some(a);
        assert!(
            h.server
                .schedule_save(spec)
                .unwrap_err()
                .contains("archived")
        );
        let mut spec = once_spec(&h, "n", "2027-01-15T09:00", "x");
        spec.thread = Some("nope".into());
        assert!(h.server.schedule_save(spec).is_err());
    }

    #[test]
    fn a_schedule_never_escalates_into_a_thread_in_auto_or_bypass() {
        for mode in ["auto", "bypassPermissions"] {
            let mut h = harness("sched-thread-elevated", false);
            let pane = h.new_agent();
            let agent = agent_id(&h, pane);
            let id = thread_schedule(&mut h, &agent, "2027-01-15T08:00", "run it");
            h.server
                .panes
                .get_mut(&pane)
                .unwrap()
                .agent
                .as_mut()
                .unwrap()
                .spec
                .permission_mode = mode.into();
            let events = h.events(pane).len();
            at(&mut h, T0);
            let r = runs(&h, id).pop().unwrap();
            assert_eq!(r.status, RunStatus::Skipped, "{mode}");
            assert!(r.reason.as_deref().unwrap().contains("never prompts"));
            let a = h.server.panes[&pane].agent.as_deref().unwrap();
            assert!(a.queue.is_empty(), "{mode}: nothing queued");
            assert_eq!(a.spec.permission_mode, mode, "the thread is left alone");
            assert_eq!(h.events(pane).len(), events, "{mode}: nothing sent");
        }
    }

    #[test]
    fn a_person_can_let_the_schedule_itself_run_in_the_threads_mode() {
        let mut h = harness("sched-thread-elevated-ok", false);
        let pane = h.new_agent();
        let agent = agent_id(&h, pane);
        let id = thread_schedule(&mut h, &agent, "2027-01-15T08:00", "run it");
        h.server
            .panes
            .get_mut(&pane)
            .unwrap()
            .agent
            .as_mut()
            .unwrap()
            .spec
            .permission_mode = "auto".into();
        let rev = h.server.schedule_metas()[0].spec.rev;
        h.server
            .schedule_mode(id, rev, Some("auto"), false)
            .unwrap();
        at(&mut h, T0);
        let r = runs(&h, id).pop().unwrap();
        assert_eq!(r.status, RunStatus::Done, "{r:?}");
    }

    #[test]
    fn a_thread_target_does_not_need_a_folder() {
        let mut h = harness("sched-thread-cwd", false);
        let pane = h.new_agent();
        let agent = agent_id(&h, pane);
        let mut spec = once_spec(&h, "n", "2027-01-15T09:00", "x");
        spec.thread = Some(agent);
        spec.cwd = std::path::PathBuf::new();
        assert!(h.server.schedule_save(spec).is_ok());
    }
}
