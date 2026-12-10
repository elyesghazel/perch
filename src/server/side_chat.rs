//! A side chat of a thread (#234): a question asked with the thread's
//! context, without touching the thread.
//!
//! It is a new thread, spawned the way a fork is (#81) and placed next to
//! its parent the way a continuation is (#57), so nothing the parent holds is
//! written to: Claude resumes a fork of the parent's session
//! (`--resume --fork-session`), and any other provider (or a Claude thread
//! with no session yet) gets a brief built from the parent's stored history,
//! sent with the first prompt. The side chat starts read-only; its mode
//! picker works as any thread's. The link lives on the side chat only
//! (`side_of`); the parent's transcript and session never mention it.

use serde_json::Value;

use crate::layout::{PaneId, inner};
use crate::proto::AgentLink;

use super::ClientId;
use super::agent::{self, AgentPane, MAX_PROMPT, new_agent_id, valid_session_id};
use super::state::Server;

/// How much of the parent's history a brief carries, newest kept.
const BRIEF_CHARS: usize = 24_000;
/// How many stored events a brief reads at most.
const BRIEF_EVENTS: usize = 600;

const NOTE: &str = "This is a side chat. The main thread keeps working on its own and does not see \
this conversation. Answer the person's questions about that thread briefly and do not change files \
or run anything that changes state, unless the person asks you to.\n\n";

impl Server {
    pub(super) fn agent_side(
        &mut self,
        client: ClientId,
        pane: PaneId,
        expected_agent: &str,
        question: Option<String>,
    ) -> Result<(), String> {
        let agent = self.active_agent_mut(pane)?;
        if agent.id != expected_agent {
            return Err("this pane now belongs to another thread".into());
        }
        if agent.links.side_of.is_some() {
            return Err(
                "a side chat cannot have a side chat: ask in the thread it belongs to".into(),
            );
        }
        if agent.links.watcher_managed
            || agent.links.delegation.is_some()
            || agent.profile.is_some()
        {
            return Err("this thread does not support side chats".into());
        }
        if question
            .as_ref()
            .is_some_and(|q| q.trim().is_empty() || q.len() > MAX_PROMPT)
        {
            return Err("the question is empty or too long".into());
        }
        let provider = agent.spec.provider.clone();
        let session = agent.session_id.clone().filter(|s| valid_session_id(s));
        let native = provider == "claude" && session.is_some();
        let id = agent.id.clone();
        let preset = agent.preset.clone();
        let mut spec = agent.spec.clone();
        spec.cwd = Some(
            spec.start_dir()?
                .canonicalize()
                .map_err(|_| "the thread folder could not be resolved")?,
        );
        spec.permission_mode = read_only_mode(&provider).into();
        spec.chosen_mode = false;
        spec.validate()?;
        self.decide_folder_trust(&mut spec);

        let context = if native {
            NOTE.to_string()
        } else {
            let store = self
                .store
                .as_mut()
                .ok_or("agent history storage is required for a side chat on this provider")?;
            let rows = store.tail(&id, BRIEF_EVENTS);
            format!("{NOTE}{}", history_brief(&rows))
        };

        let parent = self.panes.get(&pane).ok_or("no such pane")?;
        let title = agent::clip(&parent.title(), 200);
        let link = AgentLink {
            agent: id,
            provider,
            title: title.clone(),
        };
        let workspace = self
            .ws_of(pane)
            .ok_or("the source thread has no workspace")?;
        let size = inner(self.nominal(workspace));

        let mut side = AgentPane::new(new_agent_id()?, spec);
        side.preset = preset.clone();
        side.side_fork_from = native.then(|| session.unwrap());
        side.side_context = Some(context);
        side.links.side_of = Some(link);
        side.links.custom_title = Some(agent::clip(&format!("Side: {title}"), 200));
        let copy = self.spawn_structured_agent(
            &preset,
            side,
            (size.height.max(10), size.width.max(20)),
            None,
            None,
            Vec::new(),
        )?;
        self.save_links(copy);
        self.continue_split(workspace, pane, copy);
        self.own(client, copy);
        self.focused = Some(copy);
        self.workspaces[workspace].focus = copy;
        self.publish_state();
        if let Some(question) = question {
            self.user_agent_prompt(copy, &question)?;
        }
        Ok(())
    }

    /// "Keep as thread": the side chat becomes a normal thread that still
    /// links to the thread it came from.
    pub(super) fn agent_side_keep(
        &mut self,
        pane: PaneId,
        expected_agent: &str,
    ) -> Result<(), String> {
        let agent = self.active_agent_mut(pane)?;
        if agent.id != expected_agent {
            return Err("this pane now belongs to another thread".into());
        }
        let Some(parent) = agent.links.side_of.take() else {
            return Err("this thread is not a side chat".into());
        };
        agent.links.continued_from = Some(parent);
        if let Some(title) = agent.links.custom_title.as_deref()
            && let Some(rest) = title.strip_prefix("Side: ")
        {
            agent.links.custom_title = Some(rest.to_string());
        }
        self.save_links(pane);
        self.publish_state();
        Ok(())
    }
}

/// The mode a side chat starts in: the provider's read-only one.
fn read_only_mode(provider: &str) -> &'static str {
    match provider {
        "claude" => "plan",
        "codex" => "read-only",
        _ => "default",
    }
}

/// The conversation of a thread as text, from its stored events: what the
/// person asked and what the agent answered, newest kept within a bound.
pub(super) fn history_brief<S: AsRef<str>>(rows: &[(u64, S)]) -> String {
    let mut lines: Vec<String> = Vec::new();
    for (_, body) in rows {
        let Ok(event) = serde_json::from_str::<Value>(body.as_ref()) else {
            continue;
        };
        let who = match event["kind"].as_str() {
            Some("user" | "room_user") => "Person",
            Some("text") => "Agent",
            _ => continue,
        };
        if let Some(text) = event["text"].as_str().filter(|t| !t.trim().is_empty()) {
            lines.push(format!("{who}: {}", text.trim()));
        }
    }
    let mut kept = 0;
    let mut start = lines.len();
    while start > 0 && kept + lines[start - 1].len() <= BRIEF_CHARS {
        start -= 1;
        kept += lines[start].len() + 1;
    }
    if lines.is_empty() {
        return "The main thread has no messages yet.\n\n".into();
    }
    let cut = if start > 0 {
        "(earlier messages left out)\n"
    } else {
        ""
    };
    format!(
        "The main thread so far:\n{cut}{}\n\nEnd of the main thread.\n\n",
        lines[start..].join("\n")
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::agent_panes::tests::Harness;
    use super::*;
    use crate::proto::{AgentState, Command};

    fn log(h: &Harness, key: &str) -> Vec<Value> {
        log_at(&h.dir, key)
    }

    fn log_at(dir: &std::path::Path, key: &str) -> Vec<Value> {
        std::fs::read_to_string(dir.join("fake.log"))
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter_map(|v| v.get(key).cloned())
            .collect()
    }

    fn idle(h: &mut Harness, pane: PaneId) {
        h.pump("idle", |s| {
            let a = s.panes[&pane].agent.as_ref().unwrap();
            a.session_id.is_some() && !a.busy
        });
    }

    fn side(h: &mut Harness, pane: PaneId, question: Option<&str>) -> Result<PaneId, String> {
        let agent = h.server.panes[&pane].agent.as_ref().unwrap().id.clone();
        let before = h.server.panes.keys().max().copied();
        h.server.command(
            0,
            Command::AgentSide {
                pane,
                agent,
                question: question.map(String::from),
            },
        )?;
        Ok(*h
            .server
            .panes
            .keys()
            .filter(|p| Some(**p) > before)
            .max()
            .expect("a new pane"))
    }

    fn texts(h: &Harness, pane: PaneId) -> Vec<String> {
        h.events(pane)
            .iter()
            .filter(|e| e["kind"] == "user" || e["kind"] == "text")
            .filter_map(|e| e["text"].as_str().map(String::from))
            .collect()
    }

    #[test]
    fn a_side_chat_answers_from_a_fork_while_the_main_turn_runs() {
        let mut h = Harness::with_store("side-chat-fork");
        let main = h.new_agent();
        idle(&mut h, main);
        let session = h.server.panes[&main]
            .agent
            .as_ref()
            .unwrap()
            .session_id
            .clone()
            .unwrap();
        h.server.user_agent_prompt(main, "hold").unwrap();
        h.pump("the main turn", |s| {
            s.panes[&main].agent.as_ref().unwrap().busy
        });
        let before = texts(&h, main);

        let copy = side(&mut h, main, Some("what file are you editing?")).unwrap();
        h.pump("the side answer", |s| {
            s.panes[&copy]
                .reply
                .as_deref()
                .is_some_and(|r| r.ends_with("what file are you editing?"))
        });

        // The side chat forks the parent's session and is read-only.
        let argv: Vec<Vec<String>> = log(&h, "argv")
            .into_iter()
            .map(|a| serde_json::from_value(a).unwrap())
            .collect();
        let forked = argv
            .iter()
            .find(|a| a.contains(&"--fork-session".to_string()))
            .expect("a forked start");
        assert!(
            forked.contains(&format!("--resume={session}")),
            "{forked:?}"
        );
        let side_agent = h.server.panes[&copy].agent.as_ref().unwrap();
        assert_eq!(side_agent.spec.permission_mode, "plan");
        let meta = side_agent.meta();
        assert!(!meta.side_of.as_ref().unwrap().title.is_empty());

        // The main turn is untouched: still running, nothing new in its
        // transcript, and it names no side chat.
        let main_agent = h.server.panes[&main].agent.as_ref().unwrap();
        assert!(main_agent.busy, "the main turn continues");
        assert_eq!(texts(&h, main), before);
        assert!(main_agent.meta().side_of.is_none());
        assert!(
            !h.events(main)
                .iter()
                .any(|e| e.to_string().contains("what file are you editing"))
        );
        // The question is the side chat's own first message, shown as typed.
        assert_eq!(texts(&h, copy)[0], "what file are you editing?");
        // It sits next to its parent.
        assert_eq!(h.server.ws_of(copy), h.server.ws_of(main));
        // The note travelled with the prompt.
        assert!(log(&h, "prompt").iter().any(|p| {
            p.as_str()
                .is_some_and(|p| p.starts_with("This is a side chat"))
        }));
    }

    #[test]
    fn a_provider_without_a_fork_gets_a_brief_of_the_history() {
        let mut h = Harness::with_store("side-chat-brief");
        let main = h.new_codex(Some("first question"));
        h.pump("the first turn", |s| {
            s.panes[&main].state == AgentState::Done
        });
        let copy = side(&mut h, main, Some("why?")).unwrap();
        let agent = h.server.panes[&copy].agent.as_ref().unwrap();
        assert_eq!(agent.spec.permission_mode, "read-only");
        assert!(agent.side_fork_from.is_none());
        let dir = h.dir.clone();
        h.pump("the side prompt", |_| {
            log_at(&dir, "prompt").iter().any(|p| {
                p.as_str()
                    .is_some_and(|p| p.contains("Person: first question") && p.ends_with("why?"))
            })
        });
    }

    #[test]
    fn keep_makes_a_normal_thread_and_a_side_chat_has_no_side_chat() {
        let mut h = Harness::with_store("side-chat-keep");
        let main = h.new_agent();
        idle(&mut h, main);
        let copy = side(&mut h, main, None).unwrap();
        assert!(side(&mut h, copy, None).is_err());
        let id = h.server.panes[&copy].agent.as_ref().unwrap().id.clone();
        assert!(
            h.server
                .command(
                    0,
                    Command::AgentSideKeep {
                        pane: main,
                        agent: h.server.panes[&main].agent.as_ref().unwrap().id.clone(),
                    }
                )
                .is_err()
        );
        h.server
            .command(
                0,
                Command::AgentSideKeep {
                    pane: copy,
                    agent: id,
                },
            )
            .unwrap();
        let meta = h.server.panes[&copy].agent.as_ref().unwrap().meta();
        assert!(meta.side_of.is_none());
        assert!(meta.continued_from.is_some());
        assert!(!h.server.panes[&copy].title().starts_with("Side: "));
    }

    #[test]
    fn the_brief_keeps_the_newest_messages_within_its_bound() {
        let rows: Vec<(u64, String)> = vec![
            (1, json!({"kind": "user", "text": "old"}).to_string()),
            (2, json!({"kind": "tool", "name": "Edit"}).to_string()),
            (
                3,
                json!({"kind": "text", "text": "x".repeat(BRIEF_CHARS - 10)}).to_string(),
            ),
            (4, json!({"kind": "user", "text": "new"}).to_string()),
        ];
        let brief = history_brief(&rows);
        assert!(brief.contains("Person: new"));
        assert!(!brief.contains("Person: old"));
        assert!(brief.contains("earlier messages left out"));
        assert!(!brief.contains("Edit"));
        assert!(history_brief::<String>(&[]).contains("no messages"));
    }
}
