//! Permission ceilings and asynchronously recorded results for helpers.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::config::Preset;
use crate::layout::PaneId;

use super::agent::{self, AgentSpec};
use super::state::Server;

const MAX_UPDATES: usize = 16;
const MAX_REPLY: usize = 8 * 1024;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum PermissionLevel {
    ReadOnly,
    Untrusted,
    #[default]
    Ask,
    AcceptEdits,
    Auto,
    Bypass,
}

impl PermissionLevel {
    pub(super) fn parse(mode: &str) -> Option<Self> {
        Some(match mode {
            "plan" | "read-only" => Self::ReadOnly,
            "untrusted" => Self::Untrusted,
            "default" | "ask" => Self::Ask,
            "acceptEdits" => Self::AcceptEdits,
            "auto" => Self::Auto,
            "bypassPermissions" => Self::Bypass,
            _ => return None,
        })
    }

    pub(super) fn of(spec: &AgentSpec) -> Self {
        if agent::codex_forces_read_only(spec) {
            Self::ReadOnly
        } else {
            Self::parse(&spec.permission_mode).unwrap_or(Self::ReadOnly)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Delegation {
    pub parent: Option<String>,
    pub title: Option<String>,
    // Retain the read-only ceiling of helpers stored before permission inheritance.
    pub read_only: bool,
    /// The level the helper is meant to run at, never above its ceiling. A
    /// provider that cannot express it runs lower, and the level stays here so
    /// a handoff back, or a restart, comes back to it.
    #[serde(default)]
    pub(super) permission: PermissionLevel,
    /// The level the helper started with, set once. It is the ceiling for
    /// every later change and never rises. Helpers stored before this field
    /// use `permission`.
    #[serde(default)]
    pub(super) max: Option<PermissionLevel>,
}

pub(super) struct Prepared {
    pub preset: String,
    pub spec: AgentSpec,
    pub policy: Delegation,
    pub acp_mode: Option<String>,
    pub mode_note: Option<String>,
}

/// The highest mode `provider` offers at or below `level`: Auto falls back to
/// Accept edits and then Ask where a provider has no Auto, never upward.
pub(super) fn express(provider: &str, level: PermissionLevel) -> &'static str {
    use PermissionLevel::*;
    let ladder: &[&str] = match level {
        ReadOnly if provider == "codex" => &["read-only"],
        Untrusted if provider == "codex" => &["untrusted"],
        ReadOnly | Untrusted => &["plan"],
        Ask => &["default"],
        AcceptEdits => &["acceptEdits", "default"],
        Auto => &["auto", "acceptEdits", "default"],
        Bypass => &["bypassPermissions", "auto", "acceptEdits", "default"],
    };
    let offered = agent::provider_modes(provider);
    ladder
        .iter()
        .find(|mode| offered.contains(mode))
        .copied()
        .unwrap_or("default")
}

impl Delegation {
    pub(super) fn ceiling(&self) -> PermissionLevel {
        if self.read_only {
            PermissionLevel::ReadOnly
        } else {
            self.max.unwrap_or(self.permission)
        }
    }

    /// Record a level a person picked by hand. A level above the ceiling
    /// raises it (explicit consent); the ceiling never lowers.
    pub(super) fn choose(&mut self, level: PermissionLevel) {
        let ceiling = self.ceiling();
        if level > ceiling {
            self.read_only = false;
        }
        self.max = Some(level.max(ceiling));
        self.permission = level;
    }

    /// Apply the helper's ceiling, preserving any restrictions from its preset.
    /// ACP needs an explicitly configured adapter mode, verified during startup.
    pub(super) fn constrain(
        &mut self,
        spec: &mut AgentSpec,
        preset: Option<&Preset>,
    ) -> Result<Option<String>, String> {
        use PermissionLevel::*;

        let preset_level = preset
            .and_then(|preset| preset.permission_mode.as_deref())
            .and_then(PermissionLevel::parse);
        // The ceiling is fixed the first time and only ever lowers the level.
        let ceiling = self.ceiling();
        self.max = Some(ceiling);
        self.permission = self.permission.min(ceiling);
        let mut level = self.permission;
        if matches!(preset_level, Some(ReadOnly | Untrusted)) {
            level = ReadOnly;
        }
        let (mode, acp) = match spec.provider.as_str() {
            "claude" | "codex" => (express(&spec.provider, level), None),
            "acp" => {
                if level <= Untrusted {
                    return Err("this adapter has no verified read-only mode for delegation".into());
                }
                let mode = preset
                    .and_then(|preset| preset.acp_delegate_mode.as_ref())
                    .filter(|mode| agent::valid_session_id(mode))
                    .ok_or(
                        "this ACP preset needs a verified acp_delegate_mode to receive delegates",
                    )?;
                (express("acp", level), Some(mode.clone()))
            }
            _ => return Err("unknown delegate provider".into()),
        };
        spec.permission_mode = mode.into();
        spec.chosen_mode = agent::ELEVATED_MODES.contains(&mode);
        spec.validate()?;
        Ok(acp)
    }
}

impl Server {
    pub(super) fn delegate_observe(&mut self, pane: PaneId, events: &[Value]) {
        let session = &self.panes[&pane];
        let Some(parent) = session.parent else {
            return;
        };
        let Some(child) = session.agent.as_ref() else {
            return;
        };
        let Some(parent_agent) = self.panes.get(&parent).and_then(|p| p.agent.as_ref()) else {
            return;
        };
        if child
            .links
            .delegation
            .as_ref()
            .and_then(|policy| policy.parent.as_deref())
            != Some(parent_agent.id.as_str())
        {
            return;
        }
        let status = if events.iter().any(|e| e["kind"] == "limit") {
            "usage limit"
        } else if events.iter().any(|e| e["kind"] == "permission") {
            "needs approval"
        } else if let Some(end) = events.iter().rev().find(|e| e["kind"] == "turn_end") {
            if end["is_error"] == true {
                "failed"
            } else if end["stopped"] == true {
                "stopped"
            } else {
                "finished"
            }
        } else {
            return;
        };
        let text = if status == "finished" {
            session.reply.as_deref().map_or_else(
                || "The helper finished without a reply.".into(),
                |reply| agent::clip(reply, MAX_REPLY),
            )
        } else if status == "needs approval" {
            "Open the helper's pane to review the request.".into()
        } else if status == "stopped" {
            "The helper was stopped before it finished.".into()
        } else {
            format!("The helper stopped: {status}.")
        };
        let data = json!({
            "helper": pane,
            "title": agent::clip(&session.title(), 120),
            "provider": child.spec.provider,
            "status": status,
            "text": text,
        });
        let mut event = data.clone();
        event["kind"] = "delegate_update".into();
        event["agent"] = child.id.clone().into();
        let ended = matches!(status, "finished" | "failed" | "stopped");
        if let Ok(child) = self.agent_mut(pane)
            && ended
        {
            child.delegate_status = Some((status, child.last_id));
        }
        self.agent_emit(parent, vec![event]);
    }

    /// The parent can read new results without waiting for an active helper.
    /// A result remains in the thread after the helper closes.
    pub(super) fn delegate_updates(&self, pane: PaneId, after: u64) -> Value {
        let Some(agent) = self.panes.get(&pane).and_then(|p| p.agent.as_ref()) else {
            return json!({"ok": false, "error": "helper updates require a structured parent pane"});
        };
        let start = after
            .min(agent.last_id)
            .max(agent.oldest_in_memory().unwrap_or(1).saturating_sub(1));
        let updates: Vec<_> = agent
            .in_memory(start, agent::MEMORY_EVENTS)
            .unwrap_or_default()
            .iter()
            .filter_map(|(_, text)| serde_json::from_str::<Value>(text).ok())
            .filter(|event| event["kind"] == "delegate_update")
            .take(MAX_UPDATES)
            .collect();
        json!({"ok": true, "updates": updates})
    }
}

#[cfg(test)]
mod tests {
    use super::PermissionLevel;
    use serde_json::json;

    use crate::layout::PaneId;
    use crate::proto::{AgentDecision, Command, DelegateOptions, Request, SpawnReq};
    use crate::server::agent_panes::tests::{Harness, fake_acp_preset};

    #[test]
    fn fake_providers_deliver_results_to_all_three_parents() {
        for (from, to, target) in [
            ("claude", "codex", "fake-codex"),
            ("codex", "acp", "fake-acp"),
            ("acp", "claude", "fake-agent"),
        ] {
            let mut h = Harness::new(&format!("delegate-{from}-{to}"));
            let parent = match from {
                "claude" => h.new_agent(),
                "codex" => h.new_codex(None),
                _ => h.new_acp(None),
            };
            if to == "acp" {
                h.server
                    .cfg
                    .presets
                    .push(fake_acp_preset(&h.dir.join("fake.log")));
            }
            let req = SpawnReq {
                from: Some(parent),
                token: Some(h.server.panes[&parent].token.clone()),
                name: Some("review notes".into()),
                task: Some("count the examples".into()),
                preset: Some(target.into()),
                delegate: Some(DelegateOptions {
                    provider: Some(to.into()),
                    ..Default::default()
                }),
                ..Default::default()
            };
            let spawned = h.server.request(Request::Spawn(req));
            assert_eq!(spawned["ok"], true, "{spawned}");
            let helper = spawned["pane"]["id"].as_u64().unwrap() as u32;
            assert_eq!(spawned["pane"]["name"], "review notes");
            assert_eq!(h.server.panes[&helper].parent, Some(parent));
            h.pump("parent receives the helper update", |server| {
                server.delegate_updates(parent, 0)["updates"]
                    .as_array()
                    .is_some_and(|updates| {
                        updates
                            .iter()
                            .any(|update| update["text"] == "echo: count the examples")
                    })
            });
            assert!(
                h.server.panes[&parent].reply.is_none(),
                "completion did not start a turn"
            );
            let updates: Vec<_> = h
                .events(parent)
                .into_iter()
                .filter(|event| event["kind"] == "delegate_update")
                .collect();
            assert_eq!(updates.len(), 1);
            assert_eq!(updates[0]["helper"], json!(helper));
            assert_eq!(updates[0]["provider"], to);
            assert_eq!(updates[0]["text"], "echo: count the examples");
        }
    }

    fn request(h: &Harness, parent: PaneId, preset: &str, mode: Option<&str>) -> SpawnReq {
        SpawnReq {
            from: Some(parent),
            token: Some(h.server.panes[&parent].token.clone()),
            task: Some("summarize the examples".into()),
            preset: Some(preset.into()),
            delegate: mode.map(|mode| DelegateOptions {
                mode: Some(mode.into()),
                ..Default::default()
            }),
            ..Default::default()
        }
    }

    fn set_mode(h: &mut Harness, pane: PaneId, mode: &str) {
        h.server
            .command(
                0,
                Command::AgentSetMode {
                    pane,
                    agent: None,
                    mode: mode.into(),
                    confirm_bypass: mode == "bypassPermissions",
                },
            )
            .unwrap();
    }

    fn spawn(h: &mut Harness, request: SpawnReq) -> (PaneId, serde_json::Value) {
        let reply = h.server.request(Request::Spawn(request));
        assert_eq!(reply["ok"], true, "{reply}");
        (reply["pane"]["id"].as_u64().unwrap() as PaneId, reply)
    }

    #[test]
    fn helpers_start_with_their_parents_mode() {
        for mode in [
            "default",
            "acceptEdits",
            "auto",
            "bypassPermissions",
            "plan",
        ] {
            let mut h = Harness::new(&format!("delegate-inherit-{mode}"));
            let parent = h.new_agent();
            set_mode(&mut h, parent, mode);
            let log = h.dir.join("helper.log");
            let mut preset = super::super::agent_panes::tests::fake_preset(&log);
            preset.name = "fake-helper".into();
            // The thread's mode wins over the child preset's normal mode.
            preset.permission_mode = Some("acceptEdits".into());
            h.server.cfg.presets.push(preset);
            let req = request(&h, parent, "fake-helper", None);
            let (helper, reply) = spawn(&mut h, req);
            assert!(reply.get("mode_note").is_none(), "{reply}");
            h.pump("helper finished", |s| s.panes[&helper].reply.is_some());
            let argv = std::fs::read_to_string(log).unwrap();
            let argv: serde_json::Value =
                serde_json::from_str(argv.lines().next().unwrap()).unwrap();
            assert!(
                argv["argv"]
                    .as_array()
                    .unwrap()
                    .windows(2)
                    .any(|args| { args[0] == "--permission-mode" && args[1] == mode }),
                "{argv}"
            );
        }
    }

    #[test]
    fn a_helper_can_ask_for_less_and_is_clamped_when_it_asks_for_more() {
        let mut h = Harness::new("delegate-mode");
        let parent = h.new_agent();
        let elevated = request(&h, parent, "fake-agent", Some("bypassPermissions"));
        let (helper, reply) = spawn(&mut h, elevated);
        assert!(reply["mode_note"].as_str().unwrap().contains("exceeds"));
        assert_eq!(
            h.server.agent_mut(helper).unwrap().spec.permission_mode,
            "default"
        );

        set_mode(&mut h, parent, "bypassPermissions");
        let req = request(&h, parent, "fake-agent", Some("auto"));
        let (helper, reply) = spawn(&mut h, req);
        assert!(reply.get("mode_note").is_none(), "{reply}");
        assert_eq!(
            h.server.agent_mut(helper).unwrap().spec.permission_mode,
            "auto"
        );

        let req = request(&h, parent, "fake-codex", None);
        let (helper, reply) = spawn(&mut h, req);
        assert!(reply["mode_note"].as_str().unwrap().contains("default"));
        assert_eq!(
            h.server.agent_mut(helper).unwrap().spec.permission_mode,
            "default"
        );
    }

    #[test]
    fn a_restricted_parent_cannot_delegate_to_a_looser_mode_or_shell() {
        let mut h = Harness::new("delegate-restricted");
        let parent = h.new_agent();
        set_mode(&mut h, parent, "plan");
        let req = request(&h, parent, "fake-codex", Some("ask"));
        let mut command = req.clone();
        command.command = Some("true".into());
        assert_eq!(h.server.request(Request::Spawn(command))["ok"], false);
        assert_eq!(h.server.panes.len(), 1);
        let (helper, reply) = spawn(&mut h, req);
        assert!(reply["mode_note"].as_str().unwrap().contains("read-only"));
        assert_eq!(
            h.server.agent_mut(helper).unwrap().spec.permission_mode,
            "read-only"
        );

        let req = request(&h, helper, "fake-agent", Some("auto"));
        let (nested, reply) = spawn(&mut h, req);
        assert!(reply["mode_note"].as_str().unwrap().contains("plan"));
        assert_eq!(
            h.server.agent_mut(nested).unwrap().spec.permission_mode,
            "plan"
        );
    }

    #[test]
    fn an_inherited_elevated_mode_survives_restart() {
        let mut h = Harness::with_store("delegate-restore-auto");
        let parent = h.new_agent();
        set_mode(&mut h, parent, "auto");
        let req = request(&h, parent, "fake-agent", None);
        let (helper, _) = spawn(&mut h, req);
        h.pump("helper finished", |s| s.panes[&helper].reply.is_some());
        let keeper = h.server.agent_mut(helper).unwrap().id.clone();
        let mut h = h.restart();
        let helper = h.server.pane_of(&keeper).unwrap();
        assert_eq!(
            h.server.agent_mut(helper).unwrap().spec.permission_mode,
            "auto"
        );
    }

    #[test]
    fn a_helpers_identity_and_permission_ceiling_survive_restart() {
        let mut h = Harness::with_store("delegate-restore");
        let parent = h.new_agent();
        let reply = h.server.request(Request::Spawn(SpawnReq {
            from: Some(parent),
            token: Some(h.server.panes[&parent].token.clone()),
            name: Some("review helper".into()),
            preset: Some("fake-codex".into()),
            task: Some("summarize the examples".into()),
            delegate: Some(DelegateOptions {
                mode: Some("read-only".into()),
                ..Default::default()
            }),
            ..Default::default()
        }));
        assert_eq!(reply["ok"], true, "{reply}");
        let helper = reply["pane"]["id"].as_u64().unwrap() as u32;
        h.pump("helper finished", |s| s.panes[&helper].reply.is_some());
        let keeper = h.server.agent_mut(helper).unwrap().id.clone();
        let original_parent = h.server.agent_mut(parent).unwrap().id.clone();
        let mut h = h.restart();
        let helper = h.server.pane_of(&keeper).unwrap();
        let parent = h.server.pane_of(&original_parent).unwrap();
        assert_eq!(h.server.panes[&helper].title(), "review helper");
        assert_eq!(h.server.panes[&helper].parent, Some(parent));
        assert_eq!(
            h.server.agent_mut(helper).unwrap().spec.permission_mode,
            "read-only"
        );

        h.server.agent_handoff(helper, "claude", false).unwrap();
        assert_eq!(
            h.server.agent_mut(helper).unwrap().spec.permission_mode,
            "plan"
        );
    }

    fn mode_of(h: &mut Harness, pane: PaneId) -> String {
        h.server
            .agent_mut(pane)
            .unwrap()
            .spec
            .permission_mode
            .clone()
    }

    #[test]
    fn a_provider_without_auto_gets_the_highest_mode_within_the_ceiling() {
        use super::{PermissionLevel as L, express};
        assert_eq!(express("claude", L::Auto), "auto");
        assert_eq!(express("codex", L::Auto), "default");
        assert_eq!(express("codex", L::Bypass), "default");
        assert_eq!(express("acp", L::Auto), "acceptEdits");
        assert_eq!(express("acp", L::Bypass), "acceptEdits");
        assert_eq!(express("acp", L::Ask), "default");
        for provider in ["claude", "codex", "acp"] {
            for level in [L::Ask, L::AcceptEdits, L::Auto, L::Bypass] {
                let mode = express(provider, level);
                assert!(
                    L::parse(mode).unwrap() <= level,
                    "{provider} {level:?} -> {mode}"
                );
            }
        }

        let mut h = Harness::new("delegate-no-auto");
        let parent = h.new_agent();
        set_mode(&mut h, parent, "auto");
        let req = request(&h, parent, "fake-codex", None);
        let (helper, reply) = spawn(&mut h, req);
        assert_eq!(mode_of(&mut h, helper), "default");
        assert!(reply["mode_note"].as_str().unwrap().contains("default"));
        h.pump("codex helper finished", |s| {
            s.panes[&helper].reply.is_some()
        });
    }

    #[test]
    fn a_hand_picked_helper_mode_is_stored_clamped_and_survives_restart() {
        let mut h = Harness::with_store("delegate-pick");
        let parent = h.new_agent();
        set_mode(&mut h, parent, "auto");
        let req = request(&h, parent, "fake-agent", None);
        let (helper, _) = spawn(&mut h, req);
        h.pump("helper finished", |s| s.panes[&helper].reply.is_some());
        set_mode(&mut h, helper, "acceptEdits");
        let policy = |h: &mut Harness, pane| {
            h.server
                .agent_mut(pane)
                .unwrap()
                .links
                .delegation
                .clone()
                .unwrap()
        };
        assert_eq!(
            policy(&mut h, helper).permission,
            PermissionLevel::AcceptEdits
        );
        assert_eq!(policy(&mut h, helper).ceiling(), PermissionLevel::Auto);
        // A person may raise it: stored, and the ceiling follows.
        set_mode(&mut h, helper, "bypassPermissions");
        assert_eq!(policy(&mut h, helper).ceiling(), PermissionLevel::Bypass);
        set_mode(&mut h, helper, "acceptEdits");
        assert_eq!(policy(&mut h, helper).ceiling(), PermissionLevel::Bypass);
        let keeper = h.server.agent_mut(helper).unwrap().id.clone();
        let mut h = h.restart();
        let helper = h.server.pane_of(&keeper).unwrap();
        assert_eq!(mode_of(&mut h, helper), "acceptEdits");
        h.server.agent_handoff(helper, "codex", false).unwrap();
        h.server.agent_handoff(helper, "claude", false).unwrap();
        assert_eq!(mode_of(&mut h, helper), "acceptEdits");
    }

    #[test]
    fn the_original_ceiling_survives_a_handoff_that_cannot_express_it() {
        let mut h = Harness::with_store("delegate-handoff-ceiling");
        let parent = h.new_agent();
        set_mode(&mut h, parent, "auto");
        let req = request(&h, parent, "fake-agent", None);
        let (helper, _) = spawn(&mut h, req);
        h.pump("helper finished", |s| s.panes[&helper].reply.is_some());
        assert_eq!(mode_of(&mut h, helper), "auto");
        h.server.agent_handoff(helper, "codex", false).unwrap();
        assert_eq!(mode_of(&mut h, helper), "default");
        h.server.agent_handoff(helper, "claude", false).unwrap();
        assert_eq!(mode_of(&mut h, helper), "auto");
        // A restart on the lower leg keeps it too, and never rises above it.
        h.server.agent_handoff(helper, "codex", false).unwrap();
        let keeper = h.server.agent_mut(helper).unwrap().id.clone();
        let mut h = h.restart();
        let helper = h.server.pane_of(&keeper).unwrap();
        assert_eq!(mode_of(&mut h, helper), "default");
        h.server.agent_handoff(helper, "claude", false).unwrap();
        assert_eq!(mode_of(&mut h, helper), "auto");
        let policy = h
            .server
            .agent_mut(helper)
            .unwrap()
            .links
            .delegation
            .clone()
            .unwrap();
        assert_eq!(policy.ceiling(), PermissionLevel::Auto);
    }

    #[test]
    fn constraining_never_raises_the_level_above_the_ceiling() {
        use super::{Delegation, PermissionLevel as L};
        let h = Harness::new("delegate-constrain");
        let preset = h.server.cfg.preset("fake-agent").unwrap().clone();
        for ceiling in [L::ReadOnly, L::Ask, L::AcceptEdits, L::Auto, L::Bypass] {
            let mut policy = Delegation {
                parent: None,
                title: None,
                read_only: false,
                permission: L::Bypass,
                max: Some(ceiling),
            };
            let mut spec = h
                .server
                .agent_spec(&preset, "claude".into(), Some(h.dir.clone()), None);
            let _ = policy.constrain(&mut spec, None);
            assert!(policy.permission <= ceiling);
            assert_eq!(policy.ceiling(), ceiling);
        }
    }

    #[test]
    fn an_acp_helper_under_an_elevated_ceiling_still_asks_for_tool_actions() {
        for parent_mode in ["acceptEdits", "auto", "bypassPermissions"] {
            let mut h = Harness::new(&format!("delegate-acp-asks-{parent_mode}"));
            let parent = h.new_agent();
            set_mode(&mut h, parent, parent_mode);
            h.server
                .cfg
                .presets
                .push(fake_acp_preset(&h.dir.join("fake.log")));
            let mut req = request(&h, parent, "fake-acp", None);
            req.task = Some("hang".into());
            let (helper, _) = spawn(&mut h, req);
            assert_eq!(mode_of(&mut h, helper), "acceptEdits");
            // Only edits inside the folder run unasked; a command waits for
            // an answer however high the ceiling is.
            h.pump("the command asks", |s| {
                !s.panes[&helper].agent.as_ref().unwrap().pending.is_empty()
            });
            assert!(h.server.panes[&helper].reply.is_none());
        }
    }

    #[test]
    fn an_acp_delegate_requires_and_verifies_the_configured_approval_mode() {
        let mut h = Harness::new("delegate-acp-mode");
        let parent = h.new_agent();
        let mut preset = fake_acp_preset(&h.dir.join("fake-acp.log"));
        preset.acp_delegate_mode = None;
        h.server.cfg.presets.push(preset);
        let req = SpawnReq {
            from: Some(parent),
            token: Some(h.server.panes[&parent].token.clone()),
            preset: Some("fake-acp".into()),
            task: Some("review the examples".into()),
            ..Default::default()
        };
        let denied = h.server.request(Request::Spawn(req.clone()));
        assert!(
            denied["error"]
                .as_str()
                .unwrap()
                .contains("verified acp_delegate_mode")
        );
        h.server
            .cfg
            .presets
            .iter_mut()
            .find(|p| p.name == "fake-acp")
            .unwrap()
            .acp_delegate_mode = Some("unavailable".into());
        let launched = h.server.request(Request::Spawn(req));
        assert_eq!(launched["ok"], true, "{launched}");
        h.pump("parent sees refusal", |server| {
            server.delegate_updates(parent, 0)["updates"][0]["status"] == "failed"
        });
        let log = std::fs::read_to_string(h.dir.join("fake-acp.log")).unwrap();
        assert!(!log.contains("session/prompt"), "{log}");
    }

    #[test]
    fn helper_approval_is_in_the_parent_thread_without_running_it() {
        let mut h = Harness::new("delegate-approval");
        let parent = h.new_agent();
        let launched = h.server.request(Request::Spawn(SpawnReq {
            from: Some(parent),
            token: Some(h.server.panes[&parent].token.clone()),
            preset: Some("fake-agent".into()),
            task: Some("touch permitted.txt".into()),
            ..Default::default()
        }));
        assert_eq!(launched["ok"], true, "{launched}");
        h.pump("parent sees approval", |server| {
            server.delegate_updates(parent, 0)["updates"][0]["status"] == "needs approval"
        });
        let reply = h.server.request(Request::DelegateUpdates {
            from: parent,
            token: h.server.panes[&parent].token.clone(),
            after: 0,
        });
        let id = reply["updates"][0]["id"].as_u64().unwrap();
        assert_eq!(h.server.delegate_updates(parent, id)["updates"], json!([]));
        assert_eq!(
            h.server.delegate_updates(parent, u64::MAX)["updates"],
            json!([])
        );
        assert!(h.server.panes[&parent].reply.is_none());
        assert!(!h.server.agent_mut(parent).unwrap().busy);

        let helper = launched["pane"]["id"].as_u64().unwrap() as PaneId;
        let request = h.server.agent_mut(helper).unwrap().pending[0]
            .meta
            .request_id
            .clone();
        h.server
            .agent_answer(helper, &request, None, AgentDecision::Allow, None, None)
            .unwrap();
        h.pump("approved helper finished", |s| {
            s.panes[&helper].reply.is_some()
        });
        assert!(h.dir.join("permitted.txt").is_file());
    }

    #[test]
    fn watcher_runs_do_not_receive_or_start_perch_delegates() {
        let mut h = Harness::new("delegate-watcher");
        let preset = h.server.cfg.preset("fake-agent").unwrap().clone();
        let spec = h
            .server
            .agent_spec(&preset, "claude".into(), Some(h.dir.clone()), None);
        let parent = h
            .server
            .spawn_watcher_agent(&preset.name, spec, (24, 80), "check the examples", vec![])
            .unwrap();
        h.pump("watcher finishes", |s| s.panes[&parent].reply.is_some());
        let reply = h.server.request(Request::Spawn(SpawnReq {
            from: Some(parent),
            token: Some(h.server.panes[&parent].token.clone()),
            preset: Some("fake-codex".into()),
            task: Some("summarize the examples".into()),
            ..Default::default()
        }));
        assert!(
            reply["error"]
                .as_str()
                .unwrap()
                .contains("configured sub-agent budget")
        );
        assert_eq!(h.server.panes.len(), 1);
        let log = std::fs::read_to_string(h.dir.join("fake.log")).unwrap();
        assert!(!log.contains("--mcp-config"), "{log}");
        assert!(!log.contains("PERCH_SOCKET"), "{log}");
    }

    #[test]
    fn delegation_suggests_another_preset_at_a_known_limit() {
        let mut h = Harness::new("delegate-limited");
        let parent = h.new_agent();
        let limited = h.new_codex(None);
        h.server
            .agent_mut(limited)
            .unwrap()
            .limit_event("test limit", None);
        let reply = h.server.request(Request::Spawn(SpawnReq {
            from: Some(parent),
            token: Some(h.server.panes[&parent].token.clone()),
            preset: Some("fake-codex".into()),
            task: Some("summarize".into()),
            ..Default::default()
        }));
        assert_eq!(reply["ok"], false);
        let error = reply["error"].as_str().unwrap();
        assert!(
            error.contains("usage limit") && error.contains("fake-agent"),
            "{error}"
        );
        assert_eq!(h.server.panes.len(), 2);
    }
}
