//! Auto or Bypass for schedules and watchers (#183).
//!
//! An automation starts its agents in its preset's mode (Ask) unless a person
//! lets it run in Auto or Bypass. Only `cmd{op:"automation_mode"}` raises it:
//! a command, so view devices are refused; never from inside a pane; and
//! there is no request, CLI or MCP tool for it. Bypass needs the client's
//! confirm, and so does either mode on a watcher whose events carry outside
//! text (GitHub, mail, webhooks, remote tasks, files), since that text then
//! steers an agent that doesn't ask. The mode is kept next to the spec, not
//! in it, so `schedule_save` and `watcher_save` (which the CLI and the web
//! form send) can't set it, and a save that changes what the automation does
//! puts it back to Ask.

use serde_json::json;
use sha2::{Digest, Sha256};

use super::agent::{self, AgentSpec};
use super::state::Server;
use crate::layout::PaneId;
use crate::proto::{AutomationKind, WatcherSource};

/// Check a mode a client asks an automation to run in. `provider`: its
/// preset's; `outside`: its events carry text from other people.
pub(super) fn check(
    provider: &str,
    mode: Option<&str>,
    confirm: bool,
    outside: bool,
) -> Result<Option<String>, String> {
    let Some(mode) = mode else {
        return Ok(None);
    };
    if !agent::ELEVATED_MODES.contains(&mode) {
        return Err(format!(
            "an automation runs in its preset's mode, Auto or Bypass, not '{}'",
            agent::plain(mode)
        ));
    }
    if !agent::provider_modes(provider).contains(&mode) {
        return Err(format!(
            "{provider} agents have no {} mode",
            agent::mode_label(provider, mode)
        ));
    }
    if mode == "bypassPermissions" && !confirm {
        return Err(
            "Bypass runs every tool without asking, unattended: it needs an explicit confirm"
                .into(),
        );
    }
    if outside && !confirm {
        return Err(format!(
            "this watcher's events carry text from other people, which would steer an agent in {} \
             that doesn't ask: it needs an explicit confirm",
            agent::mode_label(provider, mode)
        ));
    }
    Ok(Some(mode.to_string()))
}

/// Events of `source` carry text someone else wrote.
pub(super) fn outside(source: &WatcherSource) -> bool {
    !matches!(source, WatcherSource::Schedule { .. })
}

/// Start `spec` in the automation's mode, if a person picked one.
pub(super) fn apply(spec: &mut AgentSpec, mode: Option<&str>) -> Result<(), String> {
    match mode {
        // Confirmed when it was set.
        Some(mode) => spec.choose_mode(mode, true),
        None => Ok(()),
    }
}

/// How far a mode lets an agent go without asking.
pub(super) fn rank(mode: Option<&str>) -> u8 {
    match mode {
        Some("bypassPermissions") => 2,
        Some("auto") => 1,
        _ => 0,
    }
}

impl Server {
    /// What a confirmed mode was confirmed for besides the automation itself:
    /// its preset as resolved (program, arguments, environment, model), the
    /// MCP servers and the skills an agent gets. A change to any of them
    /// (Providers, MCP, a skill added) puts the automation back to Ask at its
    /// next start. A digest, so no secret is kept twice.
    pub(super) fn mode_print(&self, preset: &str) -> String {
        let skills = super::mcp_servers::skill_names(&self.cfg);
        let what = json!({
            "preset": self.cfg.preset(preset),
            "mcp": self.cfg.mcp,
            "skills": skills,
            "hidden": self.cfg.skills.hidden,
        });
        let digest = Sha256::digest(what.to_string().as_bytes());
        digest.iter().map(|b| format!("{b:02x}")).collect()
    }

    /// Agents of an automation parked at a usage limit go on in `mode` (its
    /// new one; `None`: its preset's) when that is lower than theirs, so a
    /// lowered or dropped mode also holds for a run resumed later. One that
    /// can't be lowered is stopped. Returns the stopped panes.
    pub(super) fn lower_parked(
        &mut self,
        panes: Vec<PaneId>,
        preset: &str,
        mode: Option<&str>,
    ) -> Vec<PaneId> {
        let mut stopped = Vec::new();
        for pane in panes {
            let Some(a) = self.panes.get(&pane).and_then(|p| p.agent.as_deref()) else {
                continue;
            };
            let (current, provider) = (a.spec.permission_mode.clone(), a.spec.provider.clone());
            if a.limit.is_none() || rank(mode) >= rank(Some(&current)) {
                continue;
            }
            let target = match mode {
                Some(mode) => Ok(mode.to_string()),
                None => self
                    .resolve_agent(Some(provider.clone()), Some(preset.into()), None, None)
                    .map(|(_, spec)| spec.permission_mode),
            };
            let lowered = target.and_then(|target| {
                if rank(Some(&target)) >= rank(Some(&current)) {
                    return Err(format!("its preset runs in {}", agent::plain(&target)));
                }
                self.agent_set_mode(pane, &target, false).map(|()| target)
            });
            let text = match lowered {
                Ok(target) => format!(
                    "Its automation's permission mode was lowered: this run goes on in {} after the usage limit.",
                    agent::mode_label(&provider, &target)
                ),
                Err(why) => {
                    if let Ok(a) = self.agent_mut(pane) {
                        a.limit = None;
                        a.kill();
                    }
                    self.save_limit(pane);
                    stopped.push(pane);
                    format!(
                        "Its automation's permission mode was lowered and this parked run couldn't follow ({}): perch stopped it.",
                        agent::clip(&why, 200)
                    )
                }
            };
            self.agent_emit(
                pane,
                vec![json!({"kind": "notice", "level": "warn", "text": text})],
            );
        }
        if !stopped.is_empty() {
            self.publish_state();
        }
        stopped
    }

    /// `cmd{op:"automation_mode"}`. The caller checked that the client runs
    /// outside every pane; commands need full scope.
    pub(super) fn automation_mode(
        &mut self,
        kind: AutomationKind,
        id: u64,
        rev: u64,
        mode: Option<String>,
        confirm: bool,
    ) -> Result<(), String> {
        match kind {
            AutomationKind::Schedule => self.schedule_mode(id, rev, mode.as_deref(), confirm),
            AutomationKind::Watcher => self.watcher_mode(id, rev, mode.as_deref(), confirm),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::agent_panes::tests::{Harness, fake_codex_preset};
    use super::super::remote::access;
    use crate::auth::Scope;
    use crate::layout::PaneId;
    use crate::proto::{ClientMsg, Command, Request, RunStatus, ScheduleSpec};

    use super::*;

    fn spec(h: &Harness, prompt: &str) -> ScheduleSpec {
        ScheduleSpec {
            id: None,
            once: None,
            thread: None,
            name: "nightly".into(),
            cron: "0 8 * * *".into(),
            preset: "fake-agent".into(),
            prompt: prompt.into(),
            cwd: h.dir.clone(),
            enabled: true,
            rev: 0,
        }
    }

    fn add(h: &mut Harness, prompt: &str) -> u64 {
        let spec = spec(h, prompt);
        h.server.schedule_save(spec).unwrap().spec.id.unwrap()
    }

    fn set(id: u64, rev: u64, mode: Option<&str>, confirm: bool) -> Command {
        Command::AutomationMode {
            kind: AutomationKind::Schedule,
            automation: id,
            rev,
            mode: mode.map(Into::into),
            confirm,
        }
    }

    fn meta(h: &Harness, id: u64) -> crate::proto::ScheduleMeta {
        h.server
            .schedule_metas()
            .into_iter()
            .find(|m| m.spec.id == Some(id))
            .unwrap()
    }

    fn rev(h: &Harness, id: u64) -> u64 {
        meta(h, id).spec.rev
    }

    /// The mode the agent of a run started now runs in.
    fn run_mode(h: &mut Harness, id: u64) -> String {
        // One run at a time: let the previous one finish first.
        h.pump("no run going", |s| {
            !s.schedules
                .runs
                .iter()
                .any(|r| r.schedule == id && r.status.holds_slot())
        });
        let run = h.server.schedule_run_now(id, None).unwrap();
        assert_eq!(run.status, RunStatus::Running, "{:?}", run.reason);
        let pane: PaneId = run.pane.unwrap();
        h.server.panes[&pane]
            .agent
            .as_deref()
            .unwrap()
            .spec
            .permission_mode
            .clone()
    }

    #[test]
    fn a_schedule_runs_in_auto_or_bypass_only_once_a_person_picks_it() {
        let mut h = Harness::new("auto-sched-pick");
        let id = add(&mut h, "FAKE-DO hello");
        assert_eq!(meta(&h, id).permission_mode, None);
        assert_eq!(run_mode(&mut h, id), "default");

        h.server
            .command(8, set(id, rev(&h, id), Some("auto"), false))
            .unwrap();
        assert_eq!(meta(&h, id).permission_mode.as_deref(), Some("auto"));
        assert_eq!(run_mode(&mut h, id), "auto");

        // Bypass needs the confirm.
        let refused = h
            .server
            .command(8, set(id, rev(&h, id), Some("bypassPermissions"), false))
            .unwrap_err();
        assert!(refused.contains("explicit confirm"), "{refused}");
        assert_eq!(meta(&h, id).permission_mode.as_deref(), Some("auto"));
        h.server
            .command(8, set(id, rev(&h, id), Some("bypassPermissions"), true))
            .unwrap();
        assert_eq!(run_mode(&mut h, id), "bypassPermissions");

        // Back to Ask needs no confirm.
        h.server
            .command(8, set(id, rev(&h, id), None, false))
            .unwrap();
        assert_eq!(meta(&h, id).permission_mode, None);
        assert_eq!(run_mode(&mut h, id), "default");
    }

    #[test]
    fn a_changed_mcp_list_puts_a_schedule_back_to_ask_at_its_next_run() {
        let mut h = Harness::new("auto-sched-print");
        let id = add(&mut h, "FAKE-DO hello");
        h.server
            .command(8, set(id, rev(&h, id), Some("bypassPermissions"), true))
            .unwrap();
        assert_eq!(run_mode(&mut h, id), "bypassPermissions");
        h.server.cfg.mcp.push(crate::config::McpServer {
            name: "docs".into(),
            command: vec!["/bin/true".into()],
            ..Default::default()
        });
        assert_eq!(run_mode(&mut h, id), "default");
        let m = meta(&h, id);
        assert_eq!(m.permission_mode, None);
        assert!(m.mode_dropped, "shown as put back to Ask");
        // Confirmed again for the new list, it holds.
        h.server
            .command(8, set(id, rev(&h, id), Some("auto"), false))
            .unwrap();
        assert_eq!(run_mode(&mut h, id), "auto");
    }

    #[test]
    fn odd_modes_stale_revisions_and_other_providers_are_refused() {
        let mut h = Harness::new("auto-sched-odd");
        let id = add(&mut h, "p");
        let r = rev(&h, id);
        for mode in ["acceptEdits", "plan", "default", "dangerously"] {
            let refused = h.server.command(8, set(id, r, Some(mode), true));
            assert!(refused.is_err(), "{mode}");
        }
        let stale = h
            .server
            .command(8, set(id, r - 1, Some("auto"), false))
            .unwrap_err();
        assert!(stale.contains("changed since"), "{stale}");
        assert!(
            h.server
                .command(8, set(99, 1, Some("auto"), false))
                .is_err()
        );
        // Codex has no Auto or Bypass of this kind.
        let log = h.dir.join("codex.log");
        h.server.cfg.presets.push(fake_codex_preset(&log));
        let mut codex = spec(&h, "p");
        codex.preset = "fake-codex".into();
        let codex = h.server.schedule_save(codex).unwrap().spec.id.unwrap();
        let refused = h
            .server
            .command(8, set(codex, rev(&h, codex), Some("auto"), true))
            .unwrap_err();
        assert!(refused.contains("no Auto mode"), "{refused}");
        assert_eq!(meta(&h, id).permission_mode, None);
    }

    #[test]
    fn only_an_attached_full_scope_client_outside_panes_can_set_it() {
        let mut h = Harness::new("auto-sched-gate");
        let id = add(&mut h, "p");
        h.attach_as(7, true);
        h.attach(8);
        // From inside a pane (an agent, `perch` run by its tools).
        let refused = h
            .server
            .command(7, set(id, rev(&h, id), Some("bypassPermissions"), true))
            .unwrap_err();
        assert!(refused.contains("inside"), "{refused}");
        assert_eq!(meta(&h, id).permission_mode, None);
        // A view device can't send commands at all.
        let cmd = ClientMsg::Cmd {
            id: 1,
            command: set(id, 1, Some("auto"), true),
        };
        assert!(Scope::View.check(access(&cmd)).is_err());
        assert!(Scope::Full.check(access(&cmd)).is_ok());
        // What the web client sends parses next to the frame's own `id`.
        let wire = json!({"t": "cmd", "id": 9, "op": "automation_mode", "kind": "schedule",
            "automation": id, "rev": 1, "mode": "auto", "confirm": true});
        let parsed: ClientMsg = serde_json::from_value(wire).unwrap();
        assert!(
            matches!(&parsed, ClientMsg::Cmd { id: 9, command: Command::AutomationMode {
                kind: AutomationKind::Schedule, automation, rev: 1, mode: Some(m), confirm: true,
            } } if *automation == id && m == "auto"),
            "{parsed:?}"
        );
        // There is no request for it: the legacy socket, `perch` and MCP
        // tools speak requests.
        let as_request = json!({"op": "automation_mode", "kind": "schedule", "automation": id,
            "rev": rev(&h, id), "mode": "bypassPermissions", "confirm": true});
        assert!(serde_json::from_value::<Request>(as_request).is_err());
        // A save can't carry it, whoever sends it: it is not in the spec.
        let mut body = serde_json::to_value(spec(&h, "p")).unwrap();
        body["permission_mode"] = "bypassPermissions".into();
        body["mode"] = "bypassPermissions".into();
        let save: Request =
            serde_json::from_value(json!({"op": "schedule_save", "schedule": body})).unwrap();
        let Request::ScheduleSave { schedule } = save else {
            unreachable!()
        };
        let made = h.server.schedule_save(schedule).unwrap();
        assert_eq!(made.permission_mode, None);
        assert_eq!(run_mode(&mut h, made.spec.id.unwrap()), "default");
        // The MCP tools offer nothing that sets it. The one schedule tool is
        // a proposal for the caller's own thread, with no mode in it (#183).
        let tools = crate::mcp::tool_names();
        assert!(
            tools.iter().all(
                |t| !t.contains("mode") && (!t.contains("schedule") || t == "propose_schedule")
            ),
            "{tools:?}"
        );
    }

    #[test]
    fn an_edit_that_changes_what_runs_puts_it_back_to_ask() {
        let mut h = Harness::new("auto-sched-edit");
        let id = add(&mut h, "p");
        let pick = |h: &mut Harness| {
            let r = rev(h, id);
            h.server
                .command(8, set(id, r, Some("bypassPermissions"), true))
                .unwrap();
        };
        pick(&mut h);
        // Name and the switch don't change what runs.
        let mut same = meta(&h, id).spec;
        same.name = "renamed".into();
        h.server.schedule_save(same).unwrap();
        let r = rev(&h, id);
        h.server.schedule_enable(id, false, r).unwrap();
        let r = rev(&h, id);
        h.server.schedule_enable(id, true, r).unwrap();
        let kept = meta(&h, id);
        assert_eq!(kept.permission_mode.as_deref(), Some("bypassPermissions"));
        assert!(!kept.mode_dropped);

        let other = h.dir.join("other");
        std::fs::create_dir(&other).unwrap();
        type Edit = Box<dyn Fn(&mut ScheduleSpec)>;
        let other2 = other.clone();
        let edits: Vec<Edit> = vec![
            Box::new(|s| s.prompt = "now push to main".into()),
            Box::new(|s| s.cron = "0 9 * * *".into()),
            Box::new(move |s| s.cwd = other2.clone()),
        ];
        for edit in edits {
            pick(&mut h);
            let mut changed = meta(&h, id).spec;
            edit(&mut changed);
            h.server.schedule_save(changed).unwrap();
            let after = meta(&h, id);
            assert_eq!(after.permission_mode, None, "{:?}", after.spec);
            assert!(after.mode_dropped);
            assert_eq!(run_mode(&mut h, id), "default");
        }
        // Picking it again clears the note.
        pick(&mut h);
        assert!(!meta(&h, id).mode_dropped);
    }

    #[test]
    fn the_mode_survives_a_restart() {
        let mut h = Harness::with_store("auto-sched-restart");
        let id = add(&mut h, "p");
        let r = rev(&h, id);
        h.server
            .command(8, set(id, r, Some("auto"), false))
            .unwrap();
        let mut h = h.restart();
        assert_eq!(meta(&h, id).permission_mode.as_deref(), Some("auto"));
        assert_eq!(run_mode(&mut h, id), "auto");
    }

    #[test]
    fn outside_text_needs_the_confirm_for_either_mode() {
        assert!(check("claude", Some("auto"), false, false).is_ok());
        let refused = check("claude", Some("auto"), false, true).unwrap_err();
        assert!(refused.contains("text from other people"), "{refused}");
        assert!(check("claude", Some("auto"), true, true).is_ok());
        assert!(check("claude", Some("bypassPermissions"), false, false).is_err());
        assert!(check("claude", None, false, true).unwrap().is_none());
        for source in [
            WatcherSource::GithubIssues { repo: "o/r".into() },
            WatcherSource::GithubReviewComments { repo: "o/r".into() },
            WatcherSource::GithubCi { repo: "o/r".into() },
            WatcherSource::Webhook,
            WatcherSource::Mail { dir: "/m".into() },
            WatcherSource::Files {
                dir: "/f".into(),
                pattern: None,
            },
        ] {
            assert!(outside(&source), "{source:?}");
        }
        assert!(!outside(&WatcherSource::Schedule {
            cron: "0 8 * * *".into()
        }));
    }
}
