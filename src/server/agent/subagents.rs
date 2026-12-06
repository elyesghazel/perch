//! Sub-agents a provider runs inside its own thread (#121): Claude's `Task` /
//! `Agent` tool and Codex's `collabAgentToolCall` items. They have no pane;
//! clients list them under the thread with their state. Helpers started
//! through perch are panes of their own and are not listed here.

use serde_json::Value;

use super::{clip, str_at};
use crate::proto::{SubAgent, SubAgentState};

/// Entries kept per thread; the oldest finished one, else the oldest, makes room.
pub const MAX_SUBAGENTS: usize = 16;
/// Bytes kept of a sub-agent's title.
const MAX_TITLE: usize = 120;
/// Longest provider id accepted.
const MAX_ID: usize = 200;

#[derive(Debug, Clone)]
struct Entry {
    meta: SubAgent,
    /// Claude: runs on past its tool call and the turn; a task notification
    /// ends it.
    background: bool,
}

#[derive(Debug, Default)]
pub struct SubAgents(Vec<Entry>);

fn title(text: Option<&str>) -> String {
    let line = text
        .and_then(|text| text.lines().map(str::trim).find(|line| !line.is_empty()))
        .unwrap_or("sub-agent");
    clip(line, MAX_TITLE)
}

impl SubAgents {
    pub fn list(&self) -> Vec<SubAgent> {
        self.0.iter().map(|entry| entry.meta.clone()).collect()
    }

    /// The process is gone, and its sub-agents with it.
    pub fn clear(&mut self) {
        self.0.clear();
    }

    /// A new turn starts: finished ones leave the list.
    pub fn turn_started(&mut self) {
        self.0
            .retain(|entry| entry.meta.state == SubAgentState::Working);
    }

    fn find(&mut self, id: &str) -> Option<&mut Entry> {
        self.0.iter_mut().find(|entry| entry.meta.id == id)
    }

    fn add(&mut self, id: &str, text: Option<&str>, background: bool) {
        // An id too long to keep whole could not be told from another.
        if id.is_empty() || id.len() > MAX_ID || self.find(id).is_some() {
            return;
        }
        if self.0.len() >= MAX_SUBAGENTS {
            // Some never report back: the oldest makes room then.
            let oldest = self
                .0
                .iter()
                .position(|entry| entry.meta.state != SubAgentState::Working)
                .unwrap_or(0);
            self.0.remove(oldest);
        }
        self.0.push(Entry {
            meta: SubAgent {
                id: id.into(),
                title: title(text),
                state: SubAgentState::Working,
            },
            background,
        });
    }

    fn set(&mut self, id: &str, state: SubAgentState) {
        if let Some(entry) = self.find(id) {
            entry.meta.state = state;
        }
    }

    /// Claude: a `tool_use` block.
    pub fn claude_tool_use(&mut self, block: &Value) {
        if !matches!(str_at(block, "name"), Some("Task" | "Agent")) {
            return;
        }
        let input = &block["input"];
        self.add(
            str_at(block, "id").unwrap_or(""),
            str_at(input, "description").or_else(|| str_at(input, "subagent_type")),
            input["run_in_background"] == true,
        );
    }

    /// Claude: a `tool_result` block of the message `message`.
    pub fn claude_tool_result(&mut self, message: &Value, block: &Value) {
        let Some(entry) = str_at(block, "tool_use_id").and_then(|id| self.find(id)) else {
            return;
        };
        let failed = block["is_error"] == true;
        let launch = &message["tool_use_result"];
        if !failed
            && (entry.background
                || launch["isAsync"] == true
                || str_at(launch, "status") == Some("async_launched"))
        {
            entry.background = true;
            return;
        }
        entry.meta.state = if failed {
            SubAgentState::Failed
        } else {
            SubAgentState::Done
        };
    }

    /// Claude: a background task ended (`system` / `task_notification`).
    pub fn claude_notification(&mut self, message: &Value) {
        let Some(id) = str_at(message, "tool_use_id") else {
            return;
        };
        let state = match str_at(message, "status") {
            Some("completed") => SubAgentState::Done,
            Some("failed" | "stopped" | "killed") => SubAgentState::Failed,
            _ => return,
        };
        self.set(id, state);
    }

    /// Claude: the turn ended. A foreground sub-agent without a result was
    /// cut off with it.
    pub fn claude_turn_ended(&mut self) {
        for entry in &mut self.0 {
            if !entry.background && entry.meta.state == SubAgentState::Working {
                entry.meta.state = SubAgentState::Failed;
            }
        }
    }

    /// Codex: a `collabAgentToolCall` item. `spawnAgent` names new threads;
    /// every such item reports the states of the ones it touched.
    pub fn codex_collab(&mut self, item: &Value) {
        if str_at(item, "tool") == Some("spawnAgent") {
            let receivers = item["receiverThreadIds"].as_array();
            for id in receivers.into_iter().flatten().filter_map(Value::as_str) {
                self.add(id, str_at(item, "prompt"), true);
            }
        }
        let states = item["agentsStates"].as_object();
        for (id, report) in states.into_iter().flatten() {
            let state = match str_at(report, "status") {
                Some("pendingInit" | "running") => SubAgentState::Working,
                Some("completed" | "shutdown") => SubAgentState::Done,
                Some("errored" | "interrupted" | "notFound") => SubAgentState::Failed,
                _ => continue,
            };
            // Closing a finished or failed agent doesn't change its outcome.
            if str_at(report, "status") == Some("shutdown")
                && self
                    .find(id)
                    .is_some_and(|entry| entry.meta.state == SubAgentState::Failed)
            {
                continue;
            }
            self.set(id, state);
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn states(list: &SubAgents) -> Vec<(String, SubAgentState)> {
        list.list()
            .into_iter()
            .map(|sub| (sub.title, sub.state))
            .collect()
    }

    fn task(id: &str, what: &str, background: bool) -> Value {
        json!({"type": "tool_use", "id": id, "name": "Task",
               "input": {"description": what, "run_in_background": background}})
    }

    fn result(id: &str, is_error: bool) -> Value {
        json!({"type": "tool_result", "tool_use_id": id, "is_error": is_error})
    }

    #[test]
    fn claude_tasks_follow_their_results_and_notifications() {
        let mut subs = SubAgents::default();
        subs.claude_tool_use(&task("a", "read the code", false));
        subs.claude_tool_use(&task("b", "run the tests", false));
        subs.claude_tool_use(&task("c", "watch the log", true));
        subs.claude_tool_use(&task("d", "cut off", false));
        subs.claude_tool_use(&json!({"id": "e", "name": "Bash", "input": {}}));
        subs.claude_tool_result(&json!({}), &result("a", false));
        subs.claude_tool_result(&json!({}), &result("b", true));
        subs.claude_tool_result(&json!({}), &result("c", false));
        subs.claude_turn_ended();
        use SubAgentState::{Done, Failed, Working};
        assert_eq!(
            states(&subs),
            [
                ("read the code".into(), Done),
                ("run the tests".into(), Failed),
                ("watch the log".into(), Working),
                ("cut off".into(), Failed),
            ]
        );
        subs.turn_started();
        assert_eq!(states(&subs), [("watch the log".into(), Working)]);
        subs.claude_notification(&json!({"tool_use_id": "c", "status": "completed"}));
        assert_eq!(states(&subs), [("watch the log".into(), Done)]);
    }

    #[test]
    fn a_launch_reported_as_async_keeps_running() {
        let mut subs = SubAgents::default();
        subs.claude_tool_use(&task("a", "long job", false));
        let message = json!({"tool_use_result": {"status": "async_launched"}});
        subs.claude_tool_result(&message, &result("a", false));
        subs.claude_turn_ended();
        assert_eq!(states(&subs), [("long job".into(), SubAgentState::Working)]);
    }

    #[test]
    fn codex_collab_items_name_and_update_threads() {
        let mut subs = SubAgents::default();
        subs.codex_collab(
            &json!({"tool": "spawnAgent", "receiverThreadIds": ["t1", "t2"],
            "prompt": "check the docs\nthen report", "agentsStates": {
                "t1": {"status": "running"}, "t2": {"status": "pendingInit"}}}),
        );
        subs.codex_collab(
            &json!({"tool": "wait", "receiverThreadIds": ["t1", "t2", "t9"],
            "agentsStates": {"t1": {"status": "completed"}, "t2": {"status": "errored"},
                             "t9": {"status": "running"}}}),
        );
        subs.codex_collab(&json!({"tool": "closeAgent",
            "agentsStates": {"t2": {"status": "shutdown"}}}));
        assert_eq!(
            states(&subs),
            [
                ("check the docs".into(), SubAgentState::Done),
                ("check the docs".into(), SubAgentState::Failed),
            ]
        );
    }

    #[test]
    fn the_list_and_its_titles_stay_bounded() {
        let mut subs = SubAgents::default();
        let long = "x".repeat(4000);
        for i in 0..MAX_SUBAGENTS + 3 {
            subs.claude_tool_use(&task(&format!("id{i}"), &long, false));
        }
        assert_eq!(subs.list().len(), MAX_SUBAGENTS);
        assert!(
            subs.list()
                .iter()
                .all(|sub| sub.title.len() <= MAX_TITLE + 32)
        );
        subs.claude_tool_result(&json!({}), &result("id0", false));
        subs.claude_tool_use(&task("new", "fits now", false));
        assert!(subs.list().iter().any(|sub| sub.title == "fits now"));
        assert!(subs.list().iter().all(|sub| sub.id != "id0"));
        // Full of running ones: the oldest goes, a new one is never hidden.
        subs.claude_tool_use(&task("newer", "also fits", false));
        assert_eq!(subs.list().len(), MAX_SUBAGENTS);
        assert!(subs.list().iter().any(|sub| sub.title == "also fits"));
        subs.claude_tool_use(&task(&"i".repeat(MAX_ID + 1), "unkeepable", false));
        assert!(subs.list().iter().all(|sub| sub.title != "unkeepable"));
    }
}
