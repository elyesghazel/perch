//! Prompts waiting for an agent's turn to end (#80). The daemon owns the
//! queue, so it survives a client reload and, saved in the store, a daemon
//! restart. One prompt goes out per finished turn, next first; `send` takes
//! one out of line, into the running turn where the provider can take it.

use serde_json::{Map, Value, json};

use crate::layout::PaneId;
use crate::proto::{QueueAction, QueuedPrompt};

use super::agent::{self, AgentPane};
use super::agent_panes::Extra;
use super::rooms::RoomTurn;
use super::state::Server;

/// How a Codex pet's queued prompt goes out once its turn comes: as the
/// send that queued it would have gone (`send_agent_prompt`), and bound to
/// the room or resume that sent it. Kept beside the item in memory only: a
/// restart holds the queue, and the user sends on.
#[derive(Debug, Clone, Default)]
pub struct QueuedSend {
    pub person: Option<bool>,
    pub title: Option<String>,
    pub replies: bool,
    pub shown: Option<Map<String, Value>>,
    /// The room turn that awaits its reply.
    pub room: Option<RoomTurn>,
}

/// Most prompts one agent holds.
pub const MAX_QUEUE: usize = 20;
/// Most bytes of queued text per agent: the queue goes out with every state.
pub const MAX_QUEUE_BYTES: usize = 128 << 10;

impl Server {
    /// `agent_queue` from a client outside panes.
    pub(super) fn agent_queue(
        &mut self,
        pane: PaneId,
        action: QueueAction,
        item: Option<u64>,
        text: Option<String>,
        to: Option<usize>,
    ) -> Result<(), String> {
        // A Codex pet takes no prompt into a running turn: every one of its
        // prompts goes as a checked turn of its own (`queue_next`).
        let pet = self.codex_pet(pane);
        // Into a running turn only while the profile still gives what the
        // process started with; a changed one waits for the next turn.
        if matches!(action, QueueAction::Send)
            && !pet
            && self.active_agent_mut(pane)?.busy
            && !self.profile_holds(pane)?
        {
            return Err("this pet's profile changed: send it once the turn ends".into());
        }
        let mut dropped = None;
        let agent = self.active_agent_mut(pane)?;
        let index = |agent: &AgentPane| -> Result<usize, String> {
            let id = item.ok_or("which queued prompt?")?;
            agent
                .queue
                .iter()
                .position(|q| q.id == id)
                .ok_or_else(|| "that prompt is no longer queued".to_string())
        };
        let bytes = |agent: &AgentPane, without: Option<usize>| -> usize {
            agent
                .queue
                .iter()
                .enumerate()
                // A resume is small and fixed: it never crowds out the user's.
                .filter(|(i, q)| Some(*i) != without && !q.resume)
                .map(|(_, q)| q.text.len())
                .sum()
        };
        match action {
            QueueAction::Add => {
                let text = checked(text)?;
                if agent.queue.len() >= MAX_QUEUE {
                    return Err(format!("the queue holds {MAX_QUEUE} prompts"));
                }
                if bytes(agent, None) + text.len() > MAX_QUEUE_BYTES {
                    return Err(format!(
                        "the queue holds {} KiB of text",
                        MAX_QUEUE_BYTES >> 10
                    ));
                }
                let id = agent.next_queued;
                agent.next_queued += 1;
                agent.queue.push(QueuedPrompt {
                    id,
                    text,
                    resume: false,
                });
            }
            QueueAction::Edit => {
                let text = checked(text)?;
                let i = index(agent)?;
                if bytes(agent, Some(i)) + text.len() > MAX_QUEUE_BYTES {
                    return Err(format!(
                        "the queue holds {} KiB of text",
                        MAX_QUEUE_BYTES >> 10
                    ));
                }
                agent.queue[i].text = text;
                agent.queue[i].resume = false;
                // The words are the user's now, not a room's or another agent's.
                if let Some(send) = agent.queue_sends.get_mut(&agent.queue[i].id) {
                    send.shown = None;
                }
            }
            QueueAction::Remove => {
                let i = index(agent)?;
                let item = agent.queue.remove(i);
                dropped = agent.queue_sends.remove(&item.id).and_then(|s| s.room);
            }
            QueueAction::Move => {
                let i = index(agent)?;
                let to = to.ok_or("move where?")?.min(agent.queue.len() - 1);
                let item = agent.queue.remove(i);
                agent.queue.insert(to, item);
            }
            QueueAction::Send => {
                let i = index(agent)?;
                if agent.busy && !pet {
                    // Not into a handoff brief: it would end up in the next thread.
                    if agent.brief_writing() {
                        return Err(
                            "the agent is writing its handoff brief: wait for it, or stop it first"
                                .into(),
                        );
                    }
                    let item = agent.queue[i].clone();
                    let event = agent.steer(&item)?;
                    agent.queue.remove(i);
                    agent.queue_held = false;
                    self.room_stop(pane);
                    self.queue_saved(pane);
                    self.agent_emit(pane, event.into_iter().collect());
                    self.publish_state();
                    return Ok(());
                }
                // Idle: it goes first and out at once. A busy Codex pet's goes
                // first, as the next turn.
                let item = agent.queue.remove(i);
                agent.queue.insert(0, item);
            }
        }
        if matches!(action, QueueAction::Add | QueueAction::Send) {
            agent.queue_held = false;
        }
        // A send is the user's go: it ends a Codex pet's park, whose queue
        // would otherwise wait on.
        let unpark = pet && matches!(action, QueueAction::Send) && agent.limit.take().is_some();
        if unpark {
            self.save_limit(pane);
        }
        self.room_unsent(pane, dropped, "it was taken out of the queue");
        self.queue_saved(pane);
        self.publish_state();
        self.queue_next(pane);
        Ok(())
    }

    /// Send the next queued prompt if the agent waits for one: idle, with
    /// no open request, no usage limit and no handoff brief being written.
    pub(super) fn queue_next(&mut self, pane: PaneId) {
        let Ok(agent) = self.agent_mut(pane) else {
            return;
        };
        if agent.queue.is_empty()
            || agent.queue_held
            || agent.busy
            || !agent.pending.is_empty()
            || agent.limit.is_some()
            || agent.brief.is_some()
            || agent.links.archived
        {
            return;
        }
        // A Codex pet's prompt leaves the queue only as a turn: checked and
        // (re)started first, it waits while the pet's thread opens.
        let pet = self.codex_pet(pane);
        if pet {
            let started = self.ensure_running(pane);
            if let Err(error) = started {
                let room = self.agent_mut(pane).ok().and_then(|a| {
                    let id = a.queue.first()?.id;
                    a.queue_sends.get(&id)?.room.clone()
                });
                let why = format!("the queued prompt was not sent: {error}");
                self.room_unsent(pane, room, &why);
                self.agent_emit(
                    pane,
                    vec![json!({"kind": "notice", "level": "warn", "text": why})],
                );
                self.queue_hold(pane);
                self.publish_state();
                return;
            }
            let ready = self
                .agent_mut(pane)
                .is_ok_and(|a| a.codex_ready() && !a.busy);
            if !ready {
                // It goes once the thread is open.
                return;
            }
        }
        let agent = self.agent_mut(pane).unwrap();
        let item = agent.queue.remove(0);
        // A resume goes as `agent_resume` sends one, after a restart too.
        let send = match pet {
            true => agent
                .queue_sends
                .remove(&item.id)
                .or_else(|| item.resume.then(QueuedSend::default)),
            false => None,
        };
        if agent.queue.is_empty() {
            agent.queue_held = false;
        }
        // A pet's prompt goes as the send that queued it, its room's as the
        // room's, not as one of the person's that would end the room.
        let sent = match &send {
            Some(s) => {
                let extra = Extra {
                    images: Vec::new(),
                    shown: s.shown.clone(),
                };
                let title = s.title.clone();
                self.send_agent_prompt(
                    pane,
                    &item.text,
                    s.person,
                    title.as_deref(),
                    s.replies,
                    extra,
                )
            }
            None => self.client_prompt(pane, &item.text, true),
        };
        match sent {
            Ok(()) => {
                // The turn that went is the one the room waits on.
                if let (Some(room), Ok(agent)) = (send.and_then(|s| s.room), self.agent_mut(pane)) {
                    agent.room = Some(room);
                }
            }
            Err(error) => {
                let why = format!("the queued prompt was not sent: {error}");
                self.room_unsent(pane, send.as_ref().and_then(|s| s.room.clone()), &why);
                // It stays next; the user sees why it didn't go.
                if let Ok(agent) = self.agent_mut(pane) {
                    if let Some(send) = send {
                        agent.queue_sends.insert(item.id, send);
                    }
                    agent.queue.insert(0, item);
                }
                self.agent_emit(
                    pane,
                    vec![json!({"kind": "notice", "level": "warn", "text": why})],
                );
                self.publish_state();
                return;
            }
        }
        self.queue_saved(pane);
        self.publish_state();
    }

    /// A Codex pet's process did not get its thread open: refused, a bad
    /// reply, an exit, a timeout or a stop. One way out for each: the
    /// process goes and its late lines with it, the queue holds, and the pet
    /// and every thread whose prompt waits in it hear why.
    pub(super) fn pet_start_failed(&mut self, pane: PaneId, why: &str) {
        let Ok(agent) = self.agent_mut(pane) else {
            return;
        };
        agent.codex_stopped();
        agent.generation += 1;
        let rooms: Vec<RoomTurn> = agent
            .queue
            .iter()
            .filter_map(|q| agent.queue_sends.get(&q.id)?.room.clone())
            .collect();
        let text = match agent.queue.is_empty() {
            true => why.to_string(),
            false => format!("{why} The prompt was not sent; it waits in the queue."),
        };
        self.agent_emit(
            pane,
            vec![json!({"kind": "notice", "level": "error", "text": text})],
        );
        for room in rooms {
            self.room_unsent(pane, Some(room), why);
        }
        self.queue_hold(pane);
        if let Some(p) = self.panes.get_mut(&pane) {
            p.working = false;
        }
        self.publish_state();
    }

    /// Hold the queue until the user adds or sends a prompt.
    pub(super) fn queue_hold(&mut self, pane: PaneId) {
        let Ok(agent) = self.agent_mut(pane) else {
            return;
        };
        if !agent.queue.is_empty() && !agent.queue_held {
            agent.queue_held = true;
            agent.queue_restored = false;
            self.publish_state();
        }
    }

    /// Write the queue to the store.
    pub(super) fn queue_saved(&mut self, pane: PaneId) {
        let Ok(agent) = self.agent_mut(pane) else {
            return;
        };
        let id = agent.id.clone();
        let json = (!agent.queue.is_empty())
            .then(|| serde_json::to_string(&agent.queue).ok())
            .flatten();
        if let Some(store) = self.store.as_mut() {
            store.set_queue(&id, json.as_deref());
        }
    }
}

/// A restored queue: well-formed items only, ids that stay unique. New ids
/// start at the clock, so one removed before the restart is not handed out
/// again (a stale client could otherwise edit the wrong prompt).
pub(super) fn restore(agent: &mut AgentPane, json: Option<&str>, now_ms: u64) {
    let items: Vec<serde_json::Value> = json
        .and_then(|j| serde_json::from_str(j).ok())
        .unwrap_or_default();
    let mut queue: Vec<QueuedPrompt> = Vec::new();
    let mut bytes = 0;
    for item in items {
        let Ok(q) = serde_json::from_value::<QueuedPrompt>(item) else {
            continue;
        };
        if q.text.trim().is_empty()
            || q.text.len() > agent::MAX_PROMPT
            || queue.iter().any(|p| p.id == q.id)
            || queue.len() >= MAX_QUEUE
            || (!q.resume && bytes + q.text.len() > MAX_QUEUE_BYTES)
        {
            continue;
        }
        if !q.resume {
            bytes += q.text.len();
        }
        queue.push(q);
    }
    let max = queue.iter().map(|q| q.id).max().unwrap_or(0);
    agent.next_queued = (max + 1).max(now_ms);
    agent.queue = queue;
}

fn checked(text: Option<String>) -> Result<String, String> {
    let text = text.unwrap_or_default();
    let text = text.trim_end();
    if text.trim().is_empty() {
        return Err("empty prompt".into());
    }
    if text.len() > agent::MAX_PROMPT {
        return Err(format!("prompt longer than {} bytes", agent::MAX_PROMPT));
    }
    Ok(text.to_owned())
}
