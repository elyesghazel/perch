//! Waiting for helpers in the background (#240). A thread that spawned
//! helpers asks perch to watch them (`wait_for_agents` with `background`)
//! and ends its turn: it stays free for the person, shows a quiet "waiting
//! for N helpers" row, and perch wakes it with one message once they settle
//! (all of them, or any one), the way pull request activity wakes a thread
//! (#182). A helper that needs approval, failed or hit a usage limit wakes
//! it at once, once per approval or turn; the wait goes on for the others.
//!
//! The thread asked for the wake itself, so unlike pull request events it
//! is never held in Auto or Bypass. It waits only for the thread to be idle:
//! a person's turn and their queued prompts go first.

use serde_json::{Value, json};

use crate::layout::PaneId;
use crate::proto::{AgentState, HelperWaitMeta};

use super::agent;
use super::state::Server;

/// Longest helper reply in a wake message.
const MAX_REPLY: usize = 4 * 1024;
/// Longest wake message.
const MAX_MESSAGE: usize = 16 << 10;
/// Most helper names the status row gets.
const MAX_NAMES: usize = 8;
/// Longest helper name.
const MAX_TITLE: usize = 120;

/// A thread's background wait, kept with its agent until the final wake.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelperWait {
    /// Wake as soon as one helper settles.
    pub any: bool,
    pub helpers: Vec<Watched>,
    pub meta: HelperWaitMeta,
}

/// One watched helper as last seen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Watched {
    pub pane: PaneId,
    pub title: String,
    /// How it settled; None while it works.
    pub status: Option<&'static str>,
    pub reply: Option<String>,
    /// Set for a state that wakes the thread at once (approval, failure,
    /// limit): which one, so the same one wakes it only once.
    pub urgent: Option<String>,
    /// Settled with something the thread was not woken for yet.
    pub fresh: bool,
}

/// A helper as it is now.
enum Seen {
    Gone,
    Working(String),
    Settled {
        title: String,
        status: &'static str,
        reply: Option<String>,
        urgent: Option<String>,
        reported: bool,
    },
}

impl Server {
    /// `Request::WatchAgents`: start (or replace) the background wait of
    /// pane `from`, an authenticated structured thread.
    pub(super) fn watch_agents(&mut self, from: PaneId, panes: Vec<u32>, any: bool) -> Value {
        let err = |e: String| json!({ "ok": false, "error": e });
        if self.panes.get(&from).is_none_or(|p| p.agent.is_none()) {
            return err(
                "a background wait needs a structured agent thread; use the blocking wait".into(),
            );
        }
        let mut ids = panes;
        if ids.is_empty() {
            ids = self
                .panes
                .iter()
                .filter(|(_, p)| p.parent == Some(from))
                .map(|(id, _)| *id)
                .collect();
            ids.sort_unstable();
        }
        ids.dedup();
        for &id in &ids {
            if id == from {
                return err("a thread can't wait for itself".into());
            }
            if let Err(e) = self.may_control(Some(from), id) {
                return err(e);
            }
        }
        if ids.is_empty() {
            return err("no helpers to wait for".into());
        }
        let helpers = ids
            .into_iter()
            .map(|pane| Watched {
                pane,
                title: String::new(),
                status: None,
                reply: None,
                urgent: None,
                fresh: false,
            })
            .collect();
        let wait = HelperWait {
            any,
            helpers,
            meta: HelperWaitMeta {
                count: 0,
                names: Vec::new(),
            },
        };
        if let Ok(agent) = self.agent_mut(from) {
            agent.helper_wait = Some(wait);
        }
        self.helpers_update(from);
        let Some(wait) = self.helper_wait(from).cloned() else {
            return json!({
                "ok": true,
                "waiting": false,
                "note": "nothing to wait for: every helper settled and you were told already",
            });
        };
        let agents: Vec<Value> = wait
            .helpers
            .iter()
            .map(|w| {
                json!({
                    "id": w.pane,
                    "name": w.title,
                    "state": w.status.unwrap_or("working"),
                    "reply": w.reply,
                })
            })
            .collect();
        if wake_due(&wait) == Some(true) {
            // Settled already: the answer is the result, no wake follows.
            self.helpers_mark_reported(&wait);
            if let Ok(agent) = self.agent_mut(from) {
                agent.helper_wait = None;
            }
            self.publish_state();
            return json!({ "ok": true, "waiting": false, "agents": agents });
        }
        self.publish_state();
        // Asked from outside a turn (a shell): an urgent state goes now.
        self.helpers_deliver(from);
        json!({ "ok": true, "waiting": true, "agents": agents })
    }

    fn helper_wait(&self, pane: PaneId) -> Option<&HelperWait> {
        self.panes
            .get(&pane)?
            .agent
            .as_deref()?
            .helper_wait
            .as_ref()
    }

    /// Something happened to `pane`: check its own wait and its parent's.
    pub(super) fn helpers_due(&mut self, pane: PaneId) {
        if let Some(parent) = self.panes.get(&pane).and_then(|p| p.parent) {
            self.helpers_check(parent);
        }
        self.helpers_check(pane);
    }

    /// Check every background wait: helpers that are not perch delegates,
    /// or exited, have no event of their own. Called once a second.
    pub(super) fn helpers_tick(&mut self) {
        let leads: Vec<PaneId> = self
            .panes
            .iter()
            .filter(|(_, p)| p.agent.as_ref().is_some_and(|a| a.helper_wait.is_some()))
            .map(|(id, _)| *id)
            .collect();
        for lead in leads {
            self.helpers_check(lead);
        }
    }

    /// Update the wait of `lead` and wake it when that is due and it is idle.
    pub(super) fn helpers_check(&mut self, lead: PaneId) {
        if !self.helpers_update(lead) {
            return;
        }
        self.helpers_deliver(lead);
    }

    fn see(&self, pane: PaneId) -> Seen {
        let Some(p) = self.panes.get(&pane) else {
            return Seen::Gone;
        };
        let title = agent::clip(&p.title(), MAX_TITLE);
        let settled =
            |status, reply: Option<String>, urgent: Option<String>, reported| Seen::Settled {
                title: title.clone(),
                status,
                reply,
                urgent,
                reported,
            };
        let Some(a) = p.agent.as_deref() else {
            // A terminal pane: its hooks and screen tell.
            return match p.state {
                _ if p.exited.is_some() => settled("exited", None, None, false),
                AgentState::Exited => settled("exited", None, None, false),
                AgentState::Done => settled("finished", p.reply.clone(), None, false),
                AgentState::NeedsInput => settled("needs approval", None, None, false),
                AgentState::Starting | AgentState::Working => Seen::Working(title),
            };
        };
        let reported = |key: &str| a.reported_to_parent.as_deref() == Some(key);
        if let Some(pending) = a.pending.first() {
            let key = format!("approval {}", pending.meta.request_id);
            let done = reported(&key);
            return settled("needs approval", None, Some(key), done);
        }
        if a.busy {
            return Seen::Working(title);
        }
        let end = a.delegate_status.map_or(0, |(_, at)| at);
        if a.limit.is_some() {
            let key = format!("limit {end}");
            let done = reported(&key);
            return settled("usage limit", p.reply.clone(), Some(key), done);
        }
        match a.delegate_status {
            Some(("failed", at)) => {
                let key = format!("failed {at}");
                let done = reported(&key);
                settled("failed", p.reply.clone(), Some(key), done)
            }
            Some(("stopped", _)) => settled("stopped", None, None, false),
            Some(_) => settled("finished", p.reply.clone(), None, false),
            None if p.reply.is_some() => settled("finished", p.reply.clone(), None, false),
            // Not started on its task yet.
            None => Seen::Working(title),
        }
    }

    /// Refresh what the wait of `lead` knows. False: there is no wait (any
    /// more).
    fn helpers_update(&mut self, lead: PaneId) -> bool {
        let Some(wait) = self.helper_wait(lead) else {
            return false;
        };
        let seen: Vec<Seen> = wait.helpers.iter().map(|w| self.see(w.pane)).collect();
        let Ok(agent) = self.agent_mut(lead) else {
            return false;
        };
        let Some(wait) = agent.helper_wait.as_mut() else {
            return false;
        };
        let before = wait.meta.clone();
        let mut keep = Vec::with_capacity(wait.helpers.len());
        for (mut w, seen) in wait.helpers.drain(..).zip(seen) {
            match seen {
                // Closed before it settled: not waited for any more. One
                // that settled keeps what it said.
                Seen::Gone => {
                    if w.status.is_none() {
                        continue;
                    }
                    if w.status == Some("needs approval") {
                        w.status = Some("closed");
                        w.urgent = None;
                    }
                }
                Seen::Working(title) => {
                    w.title = title;
                    w.status = None;
                    w.reply = None;
                    w.urgent = None;
                    w.fresh = false;
                }
                Seen::Settled {
                    title,
                    status,
                    reply,
                    urgent,
                    reported,
                } => {
                    w.title = title;
                    w.status = Some(status);
                    w.reply = reply;
                    w.urgent = urgent;
                    w.fresh = !reported;
                }
            }
            keep.push(w);
        }
        wait.helpers = keep;
        let due = wake_due(wait);
        // Nothing left to wait for and nothing new to tell: every helper
        // closed, or all that settled were reported already.
        let ended = wait.helpers.is_empty() || due.is_none();
        if ended {
            agent.helper_wait = None;
        } else {
            let working: Vec<&Watched> =
                wait.helpers.iter().filter(|w| w.status.is_none()).collect();
            let names = if working.is_empty() {
                wait.helpers.iter().collect::<Vec<_>>()
            } else {
                working.clone()
            };
            wait.meta = HelperWaitMeta {
                count: working.len(),
                names: names
                    .iter()
                    .take(MAX_NAMES)
                    .map(|w| w.title.clone())
                    .collect(),
            };
        }
        let changed = ended || wait_meta_changed(&before, agent);
        if changed {
            self.publish_state();
        }
        !ended
    }

    /// A thread waits for a prompt: the wake may go now.
    fn helpers_idle(&mut self, lead: PaneId) -> bool {
        self.agent_mut(lead).is_ok_and(|t| {
            !t.busy
                && t.pending.is_empty()
                && t.limit.is_none()
                && t.brief.is_none()
                && !t.links.archived
                && t.queue.is_empty()
        })
    }

    fn helpers_deliver(&mut self, lead: PaneId) {
        let Some(wait) = self.helper_wait(lead).cloned() else {
            return;
        };
        let Some(last) = wake_due(&wait) else {
            return;
        };
        let urgent = wait.helpers.iter().any(|w| w.fresh && w.urgent.is_some());
        if !(last || urgent) || !self.helpers_idle(lead) {
            return;
        }
        let text = message(&wait, last);
        let sent = self.send_prompt(lead, &text);
        self.helpers_mark_reported(&wait);
        if let Ok(agent) = self.agent_mut(lead)
            && (last || sent.is_err())
        {
            agent.helper_wait = None;
        }
        if let Err(error) = sent {
            self.agent_emit(
                lead,
                vec![json!({
                    "kind": "notice", "level": "warn",
                    "text": format!("perch could not wake this thread with its helpers' results: {error}"),
                })],
            );
        }
        self.publish_state();
    }

    /// What the thread is told about it does not wake it again.
    fn helpers_mark_reported(&mut self, wait: &HelperWait) {
        for w in &wait.helpers {
            if let Some(key) = &w.urgent
                && let Ok(helper) = self.agent_mut(w.pane)
            {
                helper.reported_to_parent = Some(key.clone());
            }
        }
    }
}

fn wait_meta_changed(before: &HelperWaitMeta, agent: &agent::AgentPane) -> bool {
    agent.helper_wait.as_ref().is_none_or(|w| &w.meta != before)
}

/// Whether the wait is over (`Some(true)`), goes on (`Some(false)`), or has
/// nothing left to tell (`None`: everything settled was reported).
fn wake_due(wait: &HelperWait) -> Option<bool> {
    let settled = wait.helpers.iter().filter(|w| w.status.is_some()).count();
    let fresh = wait.helpers.iter().filter(|w| w.fresh).count();
    let all = settled == wait.helpers.len();
    if all && fresh == 0 {
        return None;
    }
    Some(if wait.any { fresh > 0 } else { all })
}

/// The wake message: each helper's state and final reply, clipped.
fn message(wait: &HelperWait, last: bool) -> String {
    let mut out = String::from(if last {
        "[perch] The helpers you are waiting for in the background have settled."
    } else {
        "[perch] A helper you are waiting for in the background needs attention."
    });
    out.push_str(
        " This message comes from perch, not from the person. The replies below were written \
         by your helpers.\n",
    );
    let n = wait.helpers.len();
    for (i, w) in wait.helpers.iter().enumerate() {
        let state = match w.status {
            None => "still working".to_string(),
            Some("needs approval") => "needs approval: it waits for a permission or an answer. \
                                       read_agent shows what it asks, send_to_agent answers it, \
                                       or ask the person to look at its pane"
                .to_string(),
            Some(status) => status.to_string(),
        };
        let mut piece = format!("\n- {} (pane {}): {state}\n", w.title, w.pane);
        if let Some(reply) = w.reply.as_deref().filter(|r| !r.trim().is_empty()) {
            piece.push_str("Final reply:\n");
            piece.push_str(&agent::clip(reply.trim(), MAX_REPLY));
            piece.push('\n');
        }
        if out.len() + piece.len() > MAX_MESSAGE - 300 {
            out.push_str(&format!(
                "\n{} more helpers were left out; read_agent shows their replies.\n",
                n - i
            ));
            break;
        }
        out.push_str(&piece);
    }
    out.push_str(if last {
        "\nThe background wait has ended. read_agent shows a helper's full reply."
    } else {
        "\nperch keeps waiting for the others and wakes you again when they settle."
    });
    out
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use crate::layout::PaneId;
    use crate::proto::{Command, QueueAction, Request, SpawnReq};
    use crate::server::agent_panes::tests::Harness;

    const WAKE: &str = "[perch] The helpers you are waiting for";
    const EARLY: &str = "[perch] A helper you are waiting for";

    fn prompts(h: &Harness) -> Vec<String> {
        prompts_at(&h.dir)
    }

    fn prompts_at(dir: &std::path::Path) -> Vec<String> {
        std::fs::read_to_string(dir.join("fake.log"))
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter_map(|v| v["prompt"].as_str().map(String::from))
            .collect()
    }

    fn wakes(h: &Harness) -> Vec<String> {
        wakes_at(&h.dir)
    }

    fn wakes_at(dir: &std::path::Path) -> Vec<String> {
        prompts_at(dir)
            .into_iter()
            .filter(|p| p.starts_with(WAKE) || p.starts_with(EARLY))
            .collect()
    }

    fn busy(h: &Harness, pane: PaneId) -> bool {
        h.server.panes[&pane].agent.as_ref().unwrap().busy
    }

    fn idle(h: &mut Harness, pane: PaneId) {
        h.pump("idle", |s| {
            let a = s.panes[&pane].agent.as_ref().unwrap();
            a.session_id.is_some() && !a.busy
        });
    }

    fn spawn(h: &mut Harness, lead: PaneId, name: &str, task: &str) -> PaneId {
        let reply = h.server.request(Request::Spawn(SpawnReq {
            from: Some(lead),
            token: Some(h.server.panes[&lead].token.clone()),
            name: Some(name.into()),
            task: Some(task.into()),
            preset: Some("fake-agent".into()),
            ..Default::default()
        }));
        assert_eq!(reply["ok"], true, "{reply}");
        let pane = reply["pane"]["id"].as_u64().unwrap() as PaneId;
        h.pump("the helper works", |s| {
            s.panes[&pane].agent.as_ref().unwrap().session_id.is_some() && {
                let a = s.panes[&pane].agent.as_ref().unwrap();
                a.busy || !a.pending.is_empty()
            }
        });
        pane
    }

    fn watch(h: &mut Harness, lead: PaneId, any: bool) -> Value {
        h.server.request(Request::WatchAgents {
            from: lead,
            token: h.server.panes[&lead].token.clone(),
            panes: vec![],
            any,
        })
    }

    fn waiting(h: &Harness, lead: PaneId) -> Option<(usize, Vec<String>)> {
        let meta = h.server.panes[&lead].agent.as_ref().unwrap().meta();
        meta.waiting_for.map(|w| (w.count, w.names))
    }

    fn reply(h: &Harness, pane: PaneId) -> Option<String> {
        h.server.panes[&pane].reply.clone()
    }

    /// The lead is in a turn (as when it calls the tool), starts the wait on
    /// two helpers that hold their turns, and ends its turn.
    fn waiting_lead(name: &str, mode: Option<&str>) -> (Harness, PaneId, PaneId, PaneId) {
        let mut h = Harness::new(name);
        let lead = h.new_agent();
        idle(&mut h, lead);
        if let Some(mode) = mode {
            h.server
                .command(
                    0,
                    Command::AgentSetMode {
                        pane: lead,
                        agent: None,
                        mode: mode.into(),
                        confirm_bypass: true,
                    },
                )
                .unwrap();
            idle(&mut h, lead);
            let meta = h.server.panes[&lead].agent.as_ref().unwrap().meta();
            assert_eq!(meta.permission_mode, mode);
        }
        h.server.user_agent_prompt(lead, "hold").unwrap();
        h.pump("the lead's turn", |s| {
            s.panes[&lead].agent.as_ref().unwrap().busy
        });
        let a = spawn(&mut h, lead, "tests", "hold");
        let b = spawn(&mut h, lead, "docs", "hold");
        let started = watch(&mut h, lead, false);
        assert_eq!(started["ok"], true, "{started}");
        assert_eq!(started["waiting"], true, "{started}");
        assert_eq!(
            waiting(&h, lead),
            Some((2, vec!["tests".to_string(), "docs".to_string()]))
        );
        // The lead ends its turn.
        h.server
            .agent_prompt(lead, "waiting for my helpers")
            .unwrap();
        idle(&mut h, lead);
        assert_eq!(
            reply(&h, lead).as_deref(),
            Some("steered: waiting for my helpers")
        );
        (h, lead, a, b)
    }

    fn finish(h: &mut Harness, helper: PaneId, text: &str) {
        h.server.agent_prompt(helper, text).unwrap();
        h.pump("the helper finished", |s| {
            s.panes[&helper].reply.as_deref() == Some(&format!("steered: {text}"))
        });
    }

    #[test]
    fn a_lead_chats_while_helpers_run_and_is_woken_once_with_both_replies() {
        for mode in [None, Some("bypassPermissions"), Some("auto")] {
            let name = format!("helper-wait-{}", mode.unwrap_or("default"));
            let (mut h, lead, a, b) = waiting_lead(&name, mode);
            // The person talks to the lead; it answers while both helpers run.
            h.server.user_agent_prompt(lead, "how is it going").unwrap();
            h.pump("the lead answers", |s| {
                s.panes[&lead].reply.as_deref() == Some("echo: how is it going")
            });
            assert!(busy(&h, a) && busy(&h, b), "the helpers still run");
            assert!(wakes(&h).is_empty());
            assert_eq!(waiting(&h, lead).map(|w| w.0), Some(2));

            finish(&mut h, a, "tests pass");
            idle(&mut h, lead);
            assert!(wakes(&h).is_empty(), "one of two is not a wake");
            assert_eq!(waiting(&h, lead), Some((1, vec!["docs".to_string()])));
            finish(&mut h, b, "docs written");
            let dir = h.dir.clone();
            h.pump("the wake", |_| !wakes_at(&dir).is_empty());
            idle(&mut h, lead);
            let all = wakes(&h);
            assert_eq!(all.len(), 1, "{all:?}");
            let wake = &all[0];
            assert!(wake.starts_with(WAKE), "{wake}");
            assert!(wake.contains("from perch, not from the person"), "{wake}");
            assert!(
                wake.contains(&format!("- tests (pane {a}): finished")),
                "{wake}"
            );
            assert!(wake.contains("steered: tests pass"), "{wake}");
            assert!(
                wake.contains(&format!("- docs (pane {b}): finished")),
                "{wake}"
            );
            assert!(wake.contains("steered: docs written"), "{wake}");
            assert_eq!(waiting(&h, lead), None, "the wait ended");
            // The lead went on by itself with the results.
            assert!(reply(&h, lead).unwrap().starts_with("echo: [perch]"));
            // Nothing wakes it again.
            h.server.helpers_tick();
            idle(&mut h, lead);
            assert_eq!(wakes(&h).len(), 1);
        }
    }

    #[test]
    fn a_wake_waits_for_the_persons_turn_and_queued_prompts() {
        let (mut h, lead, a, b) = waiting_lead("helper-wait-busy", None);
        h.server.user_agent_prompt(lead, "hold").unwrap();
        h.pump("the person's turn", |s| {
            s.panes[&lead].agent.as_ref().unwrap().busy
        });
        h.server
            .command(
                0,
                Command::AgentQueue {
                    pane: lead,
                    action: QueueAction::Add,
                    item: None,
                    text: Some("queued question".into()),
                    to: None,
                },
            )
            .unwrap();
        finish(&mut h, a, "one");
        finish(&mut h, b, "two");
        h.server.helpers_tick();
        assert!(busy(&h, lead));
        assert!(wakes(&h).is_empty(), "held while the person's turn runs");
        assert!(waiting(&h, lead).is_some());
        // The turn ends: the queued prompt goes first, then the wake.
        h.server.agent_prompt(lead, "anything else").unwrap();
        let dir = h.dir.clone();
        h.pump("the wake", |_| !wakes_at(&dir).is_empty());
        idle(&mut h, lead);
        let all = prompts(&h);
        let queued = all.iter().position(|p| p == "queued question").unwrap();
        let wake = all.iter().position(|p| p.starts_with(WAKE)).unwrap();
        assert!(queued < wake, "{all:?}");
        assert_eq!(wakes(&h).len(), 1);
        assert!(wakes(&h)[0].contains("steered: one") && wakes(&h)[0].contains("steered: two"));
    }

    #[test]
    fn a_helper_that_needs_approval_wakes_the_lead_once() {
        let mut h = Harness::new("helper-wait-approval");
        let lead = h.new_agent();
        idle(&mut h, lead);
        let asking = spawn(&mut h, lead, "asker", "hang");
        let working = spawn(&mut h, lead, "worker", "hold");
        h.pump("the approval", |s| {
            !s.panes[&asking].agent.as_ref().unwrap().pending.is_empty()
        });
        assert_eq!(watch(&mut h, lead, false)["waiting"], true);
        let dir = h.dir.clone();
        h.pump("the early wake", |_| !wakes_at(&dir).is_empty());
        idle(&mut h, lead);
        let early = wakes(&h);
        assert_eq!(early.len(), 1, "{early:?}");
        assert!(early[0].starts_with(EARLY), "{}", early[0]);
        assert!(
            early[0].contains(&format!("- asker (pane {asking}): needs approval")),
            "{}",
            early[0]
        );
        assert!(
            early[0].contains(&format!("- worker (pane {working}): still working")),
            "{}",
            early[0]
        );
        // Still waiting for the worker; the same approval wakes no one again,
        // not even through a new wait.
        assert_eq!(waiting(&h, lead), Some((1, vec!["worker".to_string()])));
        h.server.helpers_tick();
        assert_eq!(watch(&mut h, lead, false)["waiting"], true);
        h.server.helpers_tick();
        idle(&mut h, lead);
        assert_eq!(wakes(&h).len(), 1);
        // The worker finishes: the final wake.
        finish(&mut h, working, "built");
        let dir = h.dir.clone();
        h.pump("the final wake", |_| wakes_at(&dir).len() == 2);
        idle(&mut h, lead);
        let last = &wakes(&h)[1];
        assert!(last.starts_with(WAKE), "{last}");
        assert!(last.contains("steered: built"), "{last}");
        assert_eq!(waiting(&h, lead), None);
        // The helper's request is in the lead's thread too.
        assert!(
            h.events(lead)
                .iter()
                .any(|e| { e["kind"] == "delegate_update" && e["status"] == "needs approval" })
        );
    }

    #[test]
    fn settled_helpers_answer_at_once_and_closed_ones_end_the_wait() {
        let mut h = Harness::new("helper-wait-settled");
        let lead = h.new_agent();
        idle(&mut h, lead);
        let quick = spawn(&mut h, lead, "quick", "count");
        h.pump("quick finished", |s| s.panes[&quick].reply.is_some());
        let answer = watch(&mut h, lead, false);
        assert_eq!(answer["waiting"], false, "{answer}");
        assert_eq!(answer["agents"][0]["reply"], "echo: count");
        assert_eq!(waiting(&h, lead), None);

        // A helper closed before it settled is not waited for any more.
        let slow = spawn(&mut h, lead, "slow", "hold");
        let started = h.server.request(Request::WatchAgents {
            from: lead,
            token: h.server.panes[&lead].token.clone(),
            panes: vec![slow],
            any: false,
        });
        assert_eq!(started["waiting"], true, "{started}");
        h.server.close_pane(slow);
        assert_eq!(waiting(&h, lead), None);
        assert!(wakes(&h).is_empty());

        // Only one's own helpers, with one's own token.
        let other = h.new_agent();
        let refused = h.server.request(Request::WatchAgents {
            from: lead,
            token: h.server.panes[&lead].token.clone(),
            panes: vec![other],
            any: false,
        });
        assert_eq!(refused["ok"], false, "{refused}");
        let forged = h.server.request(Request::WatchAgents {
            from: lead,
            token: h.server.panes[&other].token.clone(),
            panes: vec![],
            any: false,
        });
        assert_eq!(forged["ok"], false, "{forged}");
    }

    #[test]
    fn until_any_wakes_on_the_first_helper() {
        let mut h = Harness::new("helper-wait-any");
        let lead = h.new_agent();
        idle(&mut h, lead);
        let a = spawn(&mut h, lead, "first", "hold");
        let _b = spawn(&mut h, lead, "second", "hold");
        assert_eq!(watch(&mut h, lead, true)["waiting"], true);
        finish(&mut h, a, "first done");
        let dir = h.dir.clone();
        h.pump("the wake", |_| !wakes_at(&dir).is_empty());
        idle(&mut h, lead);
        let wake = &wakes(&h)[0];
        assert!(wake.starts_with(WAKE), "{wake}");
        assert!(wake.contains("steered: first done"), "{wake}");
        assert!(
            wake.contains("second") && wake.contains("still working"),
            "{wake}"
        );
        assert_eq!(waiting(&h, lead), None);
    }

    #[test]
    fn the_wake_message_is_bounded() {
        use super::{HelperWait, MAX_MESSAGE, Watched, message};
        let helpers = (0..20)
            .map(|i| Watched {
                pane: i,
                title: format!("helper {i}"),
                status: Some("finished"),
                reply: Some("x".repeat(10_000)),
                urgent: None,
                fresh: true,
            })
            .collect();
        let wait = HelperWait {
            any: false,
            helpers,
            meta: crate::proto::HelperWaitMeta {
                count: 0,
                names: vec![],
            },
        };
        let text = message(&wait, true);
        assert!(text.len() <= MAX_MESSAGE, "{}", text.len());
        assert!(text.contains("more helpers were left out"));
    }
}
