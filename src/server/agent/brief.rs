//! Handoff briefs (#57): one short turn in which the agent writes what a new
//! thread needs to go on (goal, what is done, decisions, open items, files,
//! branch, pitfalls). The brief is the agent's text, so it is as untrusted as
//! any other output: clients show it as text in the new-task box and never
//! send it on their own.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::proto::{AgentBrief, AgentLink};

use super::{AgentPane, clip};

/// Longest brief kept; the rest is cut (a brief is a few dozen lines).
pub const MAX_BRIEF: usize = 16 << 10;

/// The prompt of the brief turn. Fixed, so the format is the same every time.
pub const BRIEF_PROMPT: &str = "[perch] handoff brief: the user wants to continue this work in a new thread, \
which starts with nothing but what you write now. Reply with the brief only, in exactly this format, \
under 60 lines:\n\
\n\
Continue: <one line naming the task>\n\
## Goal\n\
## Done\n\
(what is finished, with commit hashes)\n\
## Decisions\n\
(and why)\n\
## Open\n\
## Files\n\
(the relevant ones, with paths)\n\
## Branch\n\
## Pitfalls\n\
\n\
Use no tools: answer from what you already know. The user reads and edits the brief before anything is sent.";

#[derive(Debug, Clone)]
pub enum BriefPhase {
    /// Asked for during a turn: sent once the agent is idle.
    Waiting,
    /// The brief turn runs; its text so far. `stopped`: the user stopped it.
    Writing { text: String, stopped: bool },
    /// Written: the text and the id of its `brief` event.
    Ready { text: String, event: u64 },
}

#[derive(Debug, Clone)]
pub struct Brief {
    pub phase: BriefPhase,
    pub since_ms: u64,
}

/// A thread's continuation links (#57) and lifecycle (#32).
/// Stored as JSON per agent, so they survive a daemon restart.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Links {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub home: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_lines: Option<[u64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub home_morning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delegation: Option<crate::server::delegation::Delegation>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub watcher_managed: bool,
    /// The worktree of the thread's workspace, which a restart gives back.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree: Option<crate::proto::WorktreeMeta>,
    /// A schedule started this thread (#186): it never gets the thread
    /// tools, also after a restart and once the run is forgotten.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub scheduled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub continued_to: Option<AgentLink>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub continued_from: Option<AgentLink>,
    /// The thread this one is a side chat of (#234).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub side_of: Option<AgentLink>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub settled: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_activity_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The last tool limit enforced for a profile session (#120). Each
    /// subsequent launch can only narrow it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_limit: Option<Vec<String>>,
    /// Set once `tool_limit` was recorded, where `None` means no limit.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub tool_limit_known: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_title: Option<String>,
    /// Pull requests that wake this thread (#182).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pull_requests: Vec<crate::server::pr_wake::PrLink>,
    /// Auto model picked this thread's model (#159): a restart keeps the
    /// stored model instead of taking its preset's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_route: Option<crate::proto::ModelRoute>,
}

impl AgentPane {
    pub fn brief_writing(&self) -> bool {
        matches!(
            self.brief,
            Some(Brief {
                phase: BriefPhase::Writing { .. },
                ..
            })
        )
    }

    pub fn brief_waiting(&self) -> bool {
        matches!(
            self.brief,
            Some(Brief {
                phase: BriefPhase::Waiting,
                ..
            })
        )
    }

    /// The ready brief's text.
    pub fn brief_ready(&self) -> Option<&str> {
        match &self.brief {
            Some(Brief {
                phase: BriefPhase::Ready { text, .. },
                ..
            }) => Some(text),
            _ => None,
        }
    }

    pub fn brief_meta(&self) -> Option<AgentBrief> {
        let brief = self.brief.as_ref()?;
        let (state, text, event) = match &brief.phase {
            BriefPhase::Waiting => ("waiting", None, None),
            BriefPhase::Writing { .. } => ("writing", None, None),
            BriefPhase::Ready { text, event } => ("ready", Some(text.clone()), Some(*event)),
        };
        Some(AgentBrief {
            state: state.into(),
            since_ms: brief.since_ms,
            text,
            event,
        })
    }

    /// A provider turn runs (Claude: the agent is busy; Codex: a turn was
    /// started, not just a prompt queued while it starts).
    pub fn turn_running(&mut self) -> bool {
        if self.spec.provider == "acp" {
            self.busy && self.acp_turn_active()
        } else if self.spec.provider == "codex" {
            self.busy && self.codex_turn_active()
        } else {
            self.busy
        }
    }

    /// Follow the brief turn through `events`: keep its text, and when the
    /// turn ends return the `brief` event that ends it (ready, or failed). A
    /// turn that stops at a usage limit, or one that never ran (the agent is
    /// idle again with no turn end), gives no brief.
    pub fn brief_turn(&mut self, events: &[Value]) -> Option<Value> {
        if !self.brief_writing() {
            return None;
        }
        let failed = if events.iter().any(|e| e["kind"] == "limit") {
            Some("the agent stopped at a usage limit")
        } else if !self.busy && !events.iter().any(|e| e["kind"] == "turn_end") {
            Some("the brief turn ended without a brief")
        } else {
            None
        };
        if let Some(reason) = failed {
            self.brief = None;
            return Some(json!({"kind": "brief", "state": "failed", "reason": reason}));
        }
        let Some(Brief {
            phase: BriefPhase::Writing { text, stopped },
            ..
        }) = self.brief.as_mut()
        else {
            return None;
        };
        let mut end = None;
        for event in events {
            match event["kind"].as_str() {
                Some("text") => {
                    let part = event["text"].as_str().unwrap_or("").trim();
                    if !part.is_empty() && text.len() <= MAX_BRIEF {
                        if !text.is_empty() {
                            text.push_str("\n\n");
                        }
                        text.push_str(part);
                    }
                }
                Some("turn_end") => {
                    end = Some(event["is_error"] == true);
                    break;
                }
                _ => {}
            }
        }
        let failed = end?;
        let text = std::mem::take(text);
        let stopped = *stopped;
        let reason = if stopped {
            Some("stopped")
        } else if failed {
            Some("the brief turn failed")
        } else if text.trim().is_empty() {
            Some("the agent wrote no brief")
        } else {
            None
        };
        if let Some(reason) = reason {
            self.brief = None;
            return Some(json!({"kind": "brief", "state": "failed", "reason": reason}));
        }
        let truncated = text.len() > MAX_BRIEF;
        let text = clip(&text, MAX_BRIEF);
        if let Some(brief) = self.brief.as_mut() {
            brief.phase = BriefPhase::Ready {
                text: text.clone(),
                event: 0,
            };
        }
        Some(json!({"kind": "brief", "state": "ready", "text": text, "truncated": truncated}))
    }
}
