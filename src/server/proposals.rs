//! Schedules an agent proposes for its own thread (#183).
//!
//! The proposal is only an inbox item. It creates, changes and runs nothing:
//! a person on a full device accepts it (or edits it first), and only then
//! does an ordinary schedule exist, through the same checks as any save.
//!
//! - The thread is the authenticated calling pane's. The request has no field
//!   for another thread, a folder, a preset or a mode.
//! - An accepted proposal is a thread-targeted schedule in the default mode
//!   (no `automation_mode`), so a thread in Auto or Bypass still refuses it.
//! - Accept and reject are refused from inside a pane and need a full device.
//! - At most `MAX_PENDING` per thread wait at once.
//! - They live in memory only: a restart, a closed, archived or purged thread
//!   and `TTL_MS` all drop them, and a dropped proposal leaves no schedule.
//! - Ids don't repeat across restarts (`next_request_id`), so a card a
//!   client still shows from before one can't answer a newer proposal.

use super::ClientId;
use super::cron;
use super::state::Server;
use crate::layout::PaneId;
use crate::proto::{
    ProposalKind, ProposalMeta, QueueAction, ScheduleMeta, ScheduleSpec, ServerMsg,
};
use serde_json::{Value, json};

/// Proposals one thread may have waiting.
pub const MAX_PENDING: usize = 3;
const MAX_REASON: usize = 200;
/// A proposal nobody answered goes away after this long.
const TTL_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Default)]
pub struct Proposals {
    pub(super) list: Vec<ProposalMeta>,
    pub(super) next_id: u64,
}

/// The next id of an in-memory request a person answers by id (proposals,
/// secret requests). The first one a daemon hands out is the wall clock in
/// milliseconds shifted left 10 bits, and they count up from there: the
/// daemon after a restart never hands out an id the one before used unless
/// that one handed out 1024 ids for each millisecond between their first
/// ones, so a card a client still shows from before a restart can't answer
/// a newer request. (A wall clock set back across a restart could still
/// meet old ids.)
/// The ids stay below 2^53, so a browser reads them exactly, until the year
/// 2248, and are digits only, so they are safe as a folder name.
pub(super) fn next_request_id(next: &mut u64, now_ms: u64) -> u64 {
    if *next == 0 {
        *next = (now_ms << 10) & ((1 << 53) - 1);
    }
    *next += 1;
    *next
}

pub(super) fn plain(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).collect()
}

impl Server {
    pub(super) fn proposal_metas(&self) -> Vec<ProposalMeta> {
        self.proposals
            .list
            .iter()
            .map(|p| {
                let mut p = p.clone();
                p.pane = self.pane_of(&p.agent);
                p.target_pane = p.target.as_deref().and_then(|t| self.pane_of(t));
                p
            })
            .collect()
    }

    pub(super) fn send_proposals_to(&mut self, client: ClientId) {
        let proposals = self.proposal_metas();
        self.send_to(client, ServerMsg::Proposals { proposals });
    }

    pub(super) fn publish_proposals(&mut self) {
        let clients: Vec<ClientId> = self.watchers.subscribers.iter().copied().collect();
        for client in clients {
            if self.has_client(client) {
                self.send_proposals_to(client);
            }
        }
    }

    /// Drop proposals whose thread is gone or archived, and old ones
    /// (`all`: whatever the age). Thread proposals (#186) also go when
    /// thread access is turned off, or when the thread they would settle or
    /// archive is gone or archived.
    pub(super) fn proposals_prune(&mut self, all: bool) {
        if self.proposals.list.is_empty() {
            return;
        }
        let now = self.wall_ms();
        let before = self.proposals.list.len();
        let live: Vec<bool> = self
            .proposals
            .list
            .iter()
            .map(|p| {
                let ahead = p.once.as_deref().is_none_or(|once| {
                    cron::parse_local(self.zone, once).is_ok_and(|at| at * 1000 > now as i64)
                });
                let thread_ok = match p.kind {
                    ProposalKind::Schedule => true,
                    ProposalKind::Thread => self.cfg.agents.thread_access,
                    ProposalKind::Settle | ProposalKind::Archive => {
                        self.cfg.agents.thread_access
                            && p.target
                                .as_deref()
                                .and_then(|t| self.pane_of(t))
                                .is_some_and(|pane| !self.archived(pane))
                    }
                };
                self.pane_of(&p.agent)
                    .is_some_and(|pane| !self.archived(pane))
                    && ahead
                    && thread_ok
                    && (all || now.saturating_sub(p.created_ms) < TTL_MS)
            })
            .collect();
        let mut keep = live.into_iter();
        self.proposals.list.retain(|_| keep.next().unwrap_or(false));
        if self.proposals.list.len() != before {
            self.publish_proposals();
        }
    }

    /// The threads `agents` lost their proposals (archived).
    pub(super) fn proposals_forget(&mut self, agents: &[String]) {
        let before = self.proposals.list.len();
        self.proposals.list.retain(|p| !agents.contains(&p.agent));
        if self.proposals.list.len() != before {
            self.publish_proposals();
        }
    }

    /// Purged history: those threads' proposals (`None`: every thread's).
    pub(super) fn proposals_forget_all(&mut self, agents: Option<&[String]>) {
        match agents {
            Some(agents) => self.proposals_forget(agents),
            None => {
                let all: Vec<String> = self
                    .proposals
                    .list
                    .iter()
                    .map(|p| p.agent.clone())
                    .collect();
                self.proposals_forget(&all);
            }
        }
    }

    /// The timing of a proposal, checked like a schedule save: a time ahead
    /// or a cron expression that runs.
    fn proposal_timing(
        &self,
        once: Option<&str>,
        cron_text: &str,
    ) -> Result<(Option<String>, String), String> {
        let now = (self.wall_ms() / 1000) as i64;
        let cron_text = cron_text.trim();
        match once.map(str::trim).filter(|o| !o.is_empty()) {
            Some(once) => {
                if !cron_text.is_empty() {
                    return Err("a schedule repeats (cron) or runs once, not both".into());
                }
                let at = cron::parse_local(self.zone, once)?;
                if at <= now {
                    return Err(format!(
                        "{once} is already in the past (it is {} now): pick a time ahead",
                        cron::format(self.zone, now).replace(' ', "T")
                    ));
                }
                Ok((Some(once.to_string()), String::new()))
            }
            None => {
                let parsed = cron::Cron::parse(cron_text)?;
                if parsed.next_after(now, self.zone).is_none() {
                    return Err(format!("'{cron_text}' never runs"));
                }
                Ok((None, cron_text.to_string()))
            }
        }
    }

    /// `schedule_proposal`: the thread of pane `from` asks for a schedule of
    /// its own. Creates nothing but an inbox item.
    pub fn propose_schedule(
        &mut self,
        from: Option<PaneId>,
        prompt: String,
        once: Option<String>,
        cron_text: String,
        reason: Option<String>,
    ) -> Result<Value, String> {
        let pane = from.ok_or("only an agent thread can propose a schedule for itself")?;
        let agent = self
            .panes
            .get(&pane)
            .and_then(|p| p.agent.as_deref())
            .ok_or("only an agent thread can propose a schedule for itself")?;
        if agent.profile.is_some() {
            return Err("a profile session cannot propose schedules".into());
        }
        let agent = agent.id.clone();
        if self.archived(pane) {
            return Err("this thread is archived".into());
        }
        if prompt.trim().is_empty() {
            return Err("a schedule needs a prompt".into());
        }
        if prompt.len() > super::agent::MAX_PROMPT {
            return Err(format!(
                "prompt longer than {} bytes",
                super::agent::MAX_PROMPT
            ));
        }
        let (once, cron_text) = self.proposal_timing(once.as_deref(), &cron_text)?;
        let reason = reason
            .map(|r| plain(r.trim()))
            .filter(|r| !r.is_empty())
            .map(|r| r.chars().take(MAX_REASON).collect::<String>());
        let pending = self
            .proposals
            .list
            .iter()
            .filter(|p| p.agent == agent && p.kind.is_schedule())
            .count();
        if pending >= MAX_PENDING {
            return Err(format!(
                "you already have {pending} schedule proposals waiting for the person; \
                 wait for them to accept or decline one before proposing another"
            ));
        }
        let now = self.wall_ms();
        let id = next_request_id(&mut self.proposals.next_id, now);
        self.proposals.list.push(ProposalMeta {
            id,
            agent,
            pane: Some(pane),
            prompt,
            once,
            cron: cron_text,
            reason,
            created_ms: now,
            ..Default::default()
        });
        self.agent_emit(
            pane,
            vec![json!({
                "kind": "notice", "level": "info",
                "text": "Proposed a schedule for this thread. It takes effect only after you confirm it in the inbox.",
            })],
        );
        self.publish_proposals();
        Ok(json!({
            "ok": true,
            "proposal": id,
            "status": "waiting: nothing is scheduled until the person confirms it in the inbox. You are told when they answer",
        }))
    }

    pub(super) fn proposal_index(&self, id: u64) -> Result<usize, String> {
        self.proposals
            .list
            .iter()
            .position(|p| p.id == id)
            .ok_or_else(|| format!("no proposal {id} (answered or expired)"))
    }

    /// Tell a thread the answer, as a short turn after what it is doing.
    pub(super) fn proposal_notice(&mut self, agent: &str, text: String) {
        if let Some(pane) = self.pane_of(agent) {
            let _ = self.agent_queue(pane, QueueAction::Add, None, Some(text), None);
        }
    }

    /// Accept a proposal: a thread schedule in the default mode. A person's
    /// edit (`edited`) may change the prompt and the timing, nothing else.
    pub fn proposal_accept(
        &mut self,
        id: u64,
        edited: Option<ScheduleSpec>,
    ) -> Result<ScheduleMeta, String> {
        self.proposals_prune(false);
        let at = self.proposal_index(id)?;
        let proposal = self.proposals.list[at].clone();
        if !proposal.kind.is_schedule() {
            return Err("that proposal is not a schedule".into());
        }
        let pane = self.pane_of(&proposal.agent).ok_or("that thread is gone")?;
        let (prompt, once, cron_text) = match edited {
            Some(e) => (e.prompt, e.once, e.cron),
            None => (
                proposal.prompt.clone(),
                proposal.once.clone(),
                proposal.cron.clone(),
            ),
        };
        // Unused for a thread target, but shown in the list: the thread's own
        // preset, or the first one a schedule may use when the thread's runs
        // in Auto or Bypass.
        let own = self.panes[&pane]
            .agent
            .as_deref()
            .map(|a| a.preset.clone())
            .filter(|p| self.schedule_preset(p).is_ok());
        let preset = own
            .or_else(|| {
                self.cfg
                    .presets
                    .iter()
                    .find(|p| self.schedule_preset(&p.name).is_ok())
                    .map(|p| p.name.clone())
            })
            .ok_or("no agent preset to schedule with")?;
        let cwd = self.panes[&pane]
            .agent
            .as_deref()
            .and_then(|a| a.spec.cwd.clone())
            .unwrap_or_default();
        let first: String = prompt
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .filter(|c| !c.is_control())
            .take(48)
            .collect();
        let spec = ScheduleSpec {
            id: None,
            name: format!("Proposed: {}", first.trim()),
            cron: cron_text.clone(),
            once: once.clone(),
            thread: Some(proposal.agent.clone()),
            preset,
            prompt,
            cwd,
            enabled: true,
            rev: 0,
        };
        // The ordinary save: it checks the time, the cron expression, the
        // prompt and the thread again, and never sets a mode.
        let meta = self.schedule_save(spec)?;
        let at = self.proposal_index(id)?;
        self.proposals.list.remove(at);
        let when = match meta.spec.once.as_deref() {
            Some(once) => once.replace('T', " "),
            None => format!("cron {}", meta.spec.cron),
        };
        self.proposal_notice(&proposal.agent, format!("Schedule accepted for {when}."));
        self.publish_proposals();
        Ok(meta)
    }

    pub fn proposal_reject(&mut self, id: u64) -> Result<(), String> {
        let at = self.proposal_index(id)?;
        let proposal = self.proposals.list.remove(at);
        let what = match proposal.kind {
            ProposalKind::Schedule => "schedule proposal",
            ProposalKind::Thread => "proposal of a new thread",
            ProposalKind::Settle => "proposal to settle a thread",
            ProposalKind::Archive => "proposal to archive a thread",
        };
        self.proposal_notice(&proposal.agent, format!("Your {what} was declined."));
        self.publish_proposals();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::agent_panes::tests::Harness;
    use super::*;
    use crate::proto::{Request, ThreadAction};

    /// 2027-01-15 08:00 UTC.
    const T0: u64 = 1_800_000_000;
    const AT: &str = "2027-01-15T08:00";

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

    fn agent_id(h: &Harness, pane: PaneId) -> String {
        h.server.panes[&pane].agent.as_deref().unwrap().id.clone()
    }

    fn propose(h: &mut Harness, pane: PaneId, prompt: &str, once: &str) -> Value {
        let req = Request::ScheduleProposal {
            from: Some(pane),
            token: Some(h.server.panes[&pane].token.clone()),
            prompt: prompt.into(),
            once: Some(once.into()),
            cron: String::new(),
            reason: Some("check the build".into()),
        };
        h.server.request(req)
    }

    fn proposal_id(reply: &Value) -> u64 {
        assert_eq!(reply["ok"], true, "{reply}");
        reply["proposal"].as_u64().unwrap()
    }

    #[test]
    fn request_ids_never_repeat_across_restarts() {
        // A later daemon's first id is above anything an earlier one handed
        // out, with up to 1024 ids per millisecond between their starts.
        let mut ids = std::collections::HashSet::new();
        for (start, count) in [
            (T0 * 1000, 1023u64),
            (T0 * 1000 + 1, 1023),
            (T0 * 1000 + 2, 1),
        ] {
            let mut next = 0;
            for _ in 0..count {
                let id = next_request_id(&mut next, start);
                assert!(id > start << 10 && id < 1 << 53, "{id}");
                assert!(ids.insert(id), "{id} repeated");
            }
        }
        // A browser reads them exactly for a long time to come.
        let mut next = 0;
        let year_2200_ms = 7_258_118_400_000;
        assert!(next_request_id(&mut next, year_2200_ms) < 1 << 53);
    }

    #[test]
    fn a_card_from_before_a_restart_cannot_answer_a_new_proposal() {
        let mut h = harness("prop-restart", true);
        let pane = h.new_agent();
        let old = proposal_id(&propose(&mut h, pane, "look at CI", AT));
        assert!(old > 1, "seeded, not counted from 1");
        let mut h = h.restart();
        h.server.zone = cron::utc;
        h.server.clock = Some((T0 - 3600) * 1000 + 1);
        assert!(h.server.proposal_metas().is_empty(), "in memory only");
        let pane = *h.server.panes.keys().next().unwrap();
        let new = proposal_id(&propose(&mut h, pane, "look at CI", AT));
        assert_ne!(new, old);
        assert!(new > old);
        // The stale card's Accept finds nothing and leaves the new one.
        let stale = h.server.request(Request::ProposalAccept {
            id: old,
            schedule: None,
        });
        assert_eq!(stale["ok"], false, "{stale}");
        assert!(h.server.schedules.list.is_empty());
        assert_eq!(h.server.proposal_metas().len(), 1);
    }

    #[test]
    fn a_proposal_creates_no_schedule_until_it_is_accepted() {
        let mut h = harness("prop-none", false);
        let pane = h.new_agent();
        let reply = propose(&mut h, pane, "look at CI", AT);
        proposal_id(&reply);
        assert!(h.server.schedules.list.is_empty());
        assert!(h.server.schedule_metas().is_empty());
        assert_eq!(h.server.proposal_metas().len(), 1);
        // Time passing does not turn it into a schedule or run anything.
        h.server.clock = Some((T0 + 10) * 1000);
        h.server.tick();
        assert!(h.server.schedules.list.is_empty());
        assert!(h.server.schedules.runs.is_empty());
    }

    #[test]
    fn accepting_creates_one_schedule_for_the_proposing_thread_in_default_mode() {
        let mut h = harness("prop-accept", false);
        let (a, b) = (h.new_agent(), h.new_agent());
        let id = proposal_id(&propose(&mut h, a, "look at CI", AT));
        let meta = h.server.proposal_accept(id, None).unwrap();
        assert_eq!(h.server.schedules.list.len(), 1, "exactly one");
        assert_eq!(meta.spec.thread.as_deref(), Some(agent_id(&h, a).as_str()));
        assert_ne!(meta.spec.thread.as_deref(), Some(agent_id(&h, b).as_str()));
        assert_eq!(meta.spec.once.as_deref(), Some(AT));
        assert_eq!(meta.spec.prompt, "look at CI");
        assert_eq!(meta.permission_mode, None, "no automation_mode");
        assert_eq!(meta.spec.preset, "fake-agent", "the thread's own preset");
        assert!(h.server.schedules.list[0].mode_print.is_none());
        assert!(h.server.proposal_metas().is_empty(), "the item is gone");
        // The proposing thread is told, as a turn of its own.
        h.pump("the notice", |s| {
            s.panes[&a].agent.as_deref().is_some_and(|x| !x.busy)
        });
        assert!(
            h.events(a).iter().any(|e| e["kind"] == "text"
                && e["text"] == "echo: Schedule accepted for 2027-01-15 08:00.")
        );
        // Accepting twice finds nothing.
        assert!(h.server.proposal_accept(id, None).is_err());
        assert_eq!(h.server.schedules.list.len(), 1);
    }

    #[test]
    fn the_accepted_schedule_shows_the_threads_own_preset() {
        let mut h = harness("prop-preset", false);
        let pane = h.new_codex(None);
        assert_eq!(
            h.server.panes[&pane].agent.as_deref().unwrap().preset,
            "fake-codex"
        );
        let first = h
            .server
            .cfg
            .presets
            .iter()
            .find(|p| p.agent.is_some())
            .unwrap()
            .name
            .clone();
        assert_ne!(first, "fake-codex", "the first preset is another one");
        let id = proposal_id(&propose(&mut h, pane, "look", AT));
        let meta = h.server.proposal_accept(id, None).unwrap();
        assert_eq!(meta.spec.preset, "fake-codex");
    }

    #[test]
    fn an_accepted_schedule_never_prompts_a_thread_in_auto_or_bypass() {
        for mode in ["auto", "bypassPermissions"] {
            let mut h = harness("prop-escalate", false);
            let pane = h.new_agent();
            let id = proposal_id(&propose(&mut h, pane, "run it", AT));
            h.server.proposal_accept(id, None).unwrap();
            h.server
                .panes
                .get_mut(&pane)
                .unwrap()
                .agent
                .as_mut()
                .unwrap()
                .spec
                .permission_mode = mode.into();
            let queued = h.server.panes[&pane].agent.as_deref().unwrap().queue.len();
            h.server.clock = Some(T0 * 1000);
            h.server.tick();
            let run = h.server.schedules.runs.last().unwrap();
            assert_eq!(run.status, crate::proto::RunStatus::Skipped, "{mode}");
            assert_eq!(
                h.server.panes[&pane].agent.as_deref().unwrap().queue.len(),
                queued,
                "{mode}: nothing sent"
            );
        }
    }

    #[test]
    fn a_person_may_edit_the_prompt_and_time_but_nothing_else() {
        let mut h = harness("prop-edit", false);
        let (a, b) = (h.new_agent(), h.new_agent());
        let id = proposal_id(&propose(&mut h, a, "look at CI", AT));
        let other = agent_id(&h, b);
        let edit = ScheduleSpec {
            id: Some(99),
            name: "x".into(),
            cron: String::new(),
            once: Some("2027-01-15T09:30".into()),
            thread: Some(other.clone()),
            preset: "nope".into(),
            prompt: "look at CI twice".into(),
            cwd: "/etc".into(),
            enabled: false,
            rev: 7,
        };
        let meta = h.server.proposal_accept(id, Some(edit)).unwrap();
        assert_eq!(meta.spec.thread.as_deref(), Some(agent_id(&h, a).as_str()));
        assert_eq!(meta.spec.prompt, "look at CI twice");
        assert_eq!(meta.spec.once.as_deref(), Some("2027-01-15T09:30"));
        assert!(meta.spec.enabled);
        assert_ne!(meta.spec.id, Some(99));
        assert_eq!(meta.permission_mode, None);
    }

    #[test]
    fn an_edit_that_is_invalid_is_refused_and_the_proposal_stays() {
        let mut h = harness("prop-edit-bad", false);
        let pane = h.new_agent();
        let id = proposal_id(&propose(&mut h, pane, "look at CI", AT));
        let mut edit = ScheduleSpec {
            id: None,
            name: String::new(),
            cron: "not cron".into(),
            once: None,
            thread: None,
            preset: String::new(),
            prompt: "x".into(),
            cwd: Default::default(),
            enabled: true,
            rev: 0,
        };
        assert!(h.server.proposal_accept(id, Some(edit.clone())).is_err());
        edit.cron = String::new();
        edit.once = Some("2020-01-01T00:00".into());
        assert!(h.server.proposal_accept(id, Some(edit)).is_err());
        assert!(h.server.schedules.list.is_empty());
        assert_eq!(h.server.proposal_metas().len(), 1);
    }

    #[test]
    fn accept_and_reject_need_a_full_device_outside_every_pane() {
        use crate::auth::Scope;
        use crate::proto::ClientMsg;
        for req in [
            Request::ProposalAccept {
                id: 1,
                schedule: None,
            },
            Request::ProposalReject { id: 1 },
        ] {
            assert!(
                req.refused_in_pane(),
                "a pane process may not answer: {req:?}"
            );
            let message = ClientMsg::Request { id: 1, req };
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
        }
        // The proposal itself is the one thing a pane may send.
        assert!(
            !Request::ScheduleProposal {
                from: Some(1),
                token: None,
                prompt: "x".into(),
                once: None,
                cron: "0 9 * * *".into(),
                reason: None,
            }
            .refused_in_pane()
        );
    }

    #[test]
    fn a_proposal_needs_the_calling_threads_token_and_an_agent() {
        let mut h = harness("prop-caller", false);
        let (a, b) = (h.new_agent(), h.new_agent());
        // Claiming pane b with a's token.
        let req = Request::ScheduleProposal {
            from: Some(b),
            token: Some(h.server.panes[&a].token.clone()),
            prompt: "x".into(),
            once: Some(AT.into()),
            cron: String::new(),
            reason: None,
        };
        assert_eq!(h.server.request(req)["ok"], false);
        // No pane at all (a person's shell).
        let req = Request::ScheduleProposal {
            from: None,
            token: None,
            prompt: "x".into(),
            once: Some(AT.into()),
            cron: String::new(),
            reason: None,
        };
        assert_eq!(h.server.request(req)["ok"], false);
        // A pane without an agent in it.
        let shell = h
            .server
            .panes
            .iter()
            .find(|(_, p)| p.agent.is_none())
            .map(|(&i, _)| i);
        if let Some(shell) = shell {
            let req = Request::ScheduleProposal {
                from: Some(shell),
                token: Some(h.server.panes[&shell].token.clone()),
                prompt: "x".into(),
                once: Some(AT.into()),
                cron: String::new(),
                reason: None,
            };
            assert_eq!(h.server.request(req)["ok"], false);
        }
        assert!(h.server.proposal_metas().is_empty());
    }

    #[test]
    fn another_threads_id_in_the_input_is_ignored() {
        let mut h = harness("prop-other", false);
        let (a, b) = (h.new_agent(), h.new_agent());
        let (agent_a, agent_b) = (agent_id(&h, a), agent_id(&h, b));
        let token = serde_json::to_value(&h.server.panes[&a].token).unwrap();
        let req: Request = serde_json::from_value(json!({
            "op": "schedule_proposal",
            "from": a, "token": token,
            "prompt": "do it", "once": AT,
            "thread": agent_b, "agent": agent_b, "pane": b,
            "cwd": "/etc", "preset": "fake-agent", "permission_mode": "bypassPermissions",
            "automation_mode": "bypassPermissions",
        }))
        .unwrap();
        let reply = h.server.request(req);
        let id = proposal_id(&reply);
        let proposal = &h.server.proposal_metas()[0];
        assert_eq!(proposal.agent, agent_a);
        let meta = h.server.proposal_accept(id, None).unwrap();
        assert_eq!(meta.spec.thread.as_deref(), Some(agent_a.as_str()));
        assert_eq!(meta.permission_mode, None);
        assert_ne!(meta.spec.cwd, std::path::PathBuf::from("/etc"));
    }

    #[test]
    fn at_most_three_proposals_wait_per_thread() {
        let mut h = harness("prop-limit", false);
        let (a, b) = (h.new_agent(), h.new_agent());
        for n in 0..MAX_PENDING {
            proposal_id(&propose(&mut h, a, &format!("p{n}"), AT));
        }
        let reply = propose(&mut h, a, "one too many", AT);
        assert_eq!(reply["ok"], false);
        assert!(
            reply["error"].as_str().unwrap().contains("already have 3"),
            "{reply}"
        );
        assert_eq!(h.server.proposal_metas().len(), 3);
        // Another thread has its own allowance.
        proposal_id(&propose(&mut h, b, "mine", AT));
        // Answering one frees a place.
        let first = h.server.proposal_metas()[0].id;
        h.server.proposal_reject(first).unwrap();
        proposal_id(&propose(&mut h, a, "again", AT));
    }

    #[test]
    fn a_proposal_is_validated_like_a_schedule() {
        let mut h = harness("prop-valid", false);
        let pane = h.new_agent();
        let bad = |h: &mut Harness, prompt: &str, once: Option<&str>, cron: &str| {
            let req = Request::ScheduleProposal {
                from: Some(pane),
                token: Some(h.server.panes[&pane].token.clone()),
                prompt: prompt.into(),
                once: once.map(Into::into),
                cron: cron.into(),
                reason: None,
            };
            let reply = h.server.request(req);
            assert_eq!(reply["ok"], false, "{reply}");
        };
        bad(&mut h, "x", Some("2020-01-01T00:00"), "");
        bad(&mut h, "x", Some("soon"), "");
        bad(&mut h, "x", Some(AT), "0 9 * * *");
        bad(&mut h, "x", None, "");
        bad(&mut h, "x", None, "61 * * * *");
        bad(&mut h, "x", None, "0 0 31 2 *");
        bad(&mut h, "  ", Some(AT), "");
        bad(
            &mut h,
            &"x".repeat(super::super::agent::MAX_PROMPT + 1),
            Some(AT),
            "",
        );
        assert!(h.server.proposal_metas().is_empty());
        // A cron proposal is fine.
        let req = Request::ScheduleProposal {
            from: Some(pane),
            token: Some(h.server.panes[&pane].token.clone()),
            prompt: "daily".into(),
            once: None,
            cron: "0 9 * * 1-5".into(),
            reason: Some("a".repeat(500) + "\u{1b}[31m"),
        };
        proposal_id(&h.server.request(req));
        let p = &h.server.proposal_metas()[0];
        assert_eq!(p.cron, "0 9 * * 1-5");
        assert!(p.reason.as_deref().unwrap().chars().count() <= MAX_REASON);
        assert!(!p.reason.as_deref().unwrap().contains('\u{1b}'));
    }

    #[test]
    fn rejecting_leaves_no_schedule_and_tells_the_thread() {
        let mut h = harness("prop-reject", false);
        let pane = h.new_agent();
        let id = proposal_id(&propose(&mut h, pane, "look at CI", AT));
        h.server.proposal_reject(id).unwrap();
        assert!(h.server.schedules.list.is_empty());
        assert!(h.server.proposal_metas().is_empty());
        h.pump("the notice", |s| {
            s.panes[&pane].agent.as_deref().is_some_and(|x| !x.busy)
        });
        assert!(h.events(pane).iter().any(|e| {
            e["kind"] == "text" && e["text"] == "echo: Your schedule proposal was declined."
        }));
        assert!(h.server.proposal_reject(id).is_err());
    }

    #[test]
    fn a_stale_proposal_goes_away_and_leaves_no_schedule() {
        let mut h = harness("prop-stale", false);
        let pane = h.new_agent();
        let late = proposal_id(&propose(&mut h, pane, "a", AT));
        // The time passes unanswered.
        h.server.clock = Some((T0 + 5) * 1000);
        h.server.proposals_prune(false);
        assert!(h.server.proposal_metas().is_empty());
        assert!(h.server.proposal_accept(late, None).is_err());
        // A repeating one expires after a day.
        let req = Request::ScheduleProposal {
            from: Some(pane),
            token: Some(h.server.panes[&pane].token.clone()),
            prompt: "b".into(),
            once: None,
            cron: "0 9 * * *".into(),
            reason: None,
        };
        let id = proposal_id(&h.server.request(req));
        h.server.clock = Some((T0 + 5 + 25 * 3600) * 1000);
        h.server.proposals_prune(false);
        assert!(h.server.proposal_accept(id, None).is_err());
        assert!(h.server.schedules.list.is_empty());
    }

    #[test]
    fn archiving_or_purging_the_thread_drops_its_proposals() {
        let mut h = harness("prop-archive", true);
        let (a, b, c) = (h.new_agent(), h.new_agent(), h.new_agent());
        propose(&mut h, a, "a", AT);
        propose(&mut h, b, "b", AT);
        propose(&mut h, c, "c", AT);
        let agent = agent_id(&h, a);
        h.server
            .thread_action(a, &agent, ThreadAction::Archive)
            .unwrap();
        let left: Vec<_> = h
            .server
            .proposal_metas()
            .iter()
            .map(|p| p.agent.clone())
            .collect();
        assert_eq!(left.len(), 2);
        assert!(!left.contains(&agent));
        h.server.agents_purge(Some(b)).unwrap();
        assert_eq!(h.server.proposal_metas().len(), 1);
        // A closed thread goes at the next prune.
        h.server.close_pane(c);
        h.server.proposals_prune(false);
        assert!(h.server.proposal_metas().is_empty());
        assert!(h.server.schedules.list.is_empty());
    }
}
