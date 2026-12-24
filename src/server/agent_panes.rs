//! The daemon side of structured agent panes: spawning, events, prompts and
//! per-client event delivery. The agent protocol itself is in `agent.rs`.

use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use serde_json::value::RawValue;
use serde_json::{Map, Value, json};

use crate::config::Preset;
use crate::layout::PaneId;
use crate::proto::{
    AgentCursor, AgentDecision, AgentMeters, AgentPlan, AgentState, PaneToken, RingKind, ServerMsg,
};
use crate::transport;

use super::ClientId;
use super::agent::{self, AgentPane, AgentSpec, Line, PromptImage, Typed};
use super::files::AgentFolder;
use super::profiles::{Binding, Profile};
use super::session::Session;
use super::state::Server;
use super::store;

/// Events per `agent_events` frame, and their size.
const BATCH_EVENTS: usize = 256;
const BATCH_BYTES: usize = 512 * 1024;

pub(super) use crate::now_ms;

/// A pane made again from the store (see `Server::rebuild_agent`).
pub(super) struct Rebuilt {
    pub pane: PaneId,
    /// It is parked at a usage limit (#31).
    pub parked: bool,
    /// A turn ran when the daemon stopped, and never ended.
    interrupted: bool,
    /// Events to say once the pane is placed: a mode that fell back, an
    /// untrusted folder.
    pub notes: Vec<Value>,
}

/// A thread title: 1 to 256 UTF-8 bytes, no control characters.
fn valid_title(title: &str) -> bool {
    !title.is_empty()
        && title.len() <= 256
        && !title.chars().any(|c| c.is_control() || is_format_char(c))
}

/// Invisible format characters (Unicode category Cf) that reorder or hide
/// text, such as the bidi overrides. The joiners that emoji need stay allowed.
fn is_format_char(c: char) -> bool {
    matches!(c,
        '\u{AD}' | '\u{61C}' | '\u{180E}' | '\u{200B}' | '\u{200E}' | '\u{200F}'
        | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}'
        | '\u{2066}'..='\u{206F}' | '\u{FEFF}')
}

/// Drop notices that the thread already ends with: a daemon restart adds its
/// notes only when the last events of the thread are not those same notes.
fn coalesce_restart_events(events: Vec<Value>, tail: &[(u64, Arc<str>)]) -> Vec<Value> {
    let is_note = |event: &Value| matches!(event["kind"].as_str(), Some("notice" | "mode"));
    let key = |event: &Value| {
        (
            event["kind"].clone(),
            event["level"].clone(),
            event["text"].clone(),
            event["from"].clone(),
            event["to"].clone(),
        )
    };
    let mut trailing = Vec::new();
    for (_, json) in tail.iter().rev() {
        match serde_json::from_str::<Value>(json) {
            Ok(event) if is_note(&event) => trailing.push(key(&event)),
            _ => break,
        }
    }
    events
        .into_iter()
        .filter(|event| !is_note(event) || !trailing.contains(&key(event)))
        .collect()
}

fn pending_attention(pending: &agent::Pending) -> String {
    let meta = &pending.meta;
    if !meta.questions.is_empty() {
        return "Claude is waiting for your answers".into();
    }
    format!(
        "{}: {}",
        meta.tool_name,
        agent::summary(&meta.tool_name, &meta.input)
    )
}

/// The first words of a thread's first message, when `head` starts at the
/// thread's first event.
fn first_message_title(head: &[(u64, Arc<str>)]) -> Option<String> {
    head.first().filter(|(id, _)| *id == 1)?;
    head.iter()
        .filter_map(|(_, json)| serde_json::from_str::<Value>(json).ok())
        .find(|event| event["kind"] == "user")
        .and_then(|event| super::titles::fallback(event["text"].as_str()?))
}

/// What the last finished turn in `tail` said, as its ring put it.
fn last_turn_message(tail: &[(u64, Arc<str>)]) -> Option<String> {
    let end = tail.iter().rev().find_map(|(_, json)| {
        serde_json::from_str::<Value>(json)
            .ok()
            .filter(|e| e["kind"] == "turn_end")
    })?;
    let text = end["text"].as_str().unwrap_or("").trim();
    let text = agent::clip(text.lines().last().unwrap_or(""), 200);
    Some(match end["is_error"] == true {
        true => format!("turn failed: {text}"),
        false if end["stopped"] == true => "stopped".into(),
        false if text.is_empty() => "done".into(),
        false => text,
    })
}

const INTERRUPTED: &str = "perch restarted while this turn ran: it was interrupted, not \
     finished. Send a prompt to continue.";

/// Whether the newest turn in `tail` was cut off by a restart. `running`:
/// the stored meters still count a turn.
fn interrupted_turn(tail: &[(u64, Arc<str>)], running: bool) -> bool {
    for (_, json) in tail.iter().rev() {
        let Ok(event) = serde_json::from_str::<Value>(json) else {
            continue;
        };
        match event["kind"].as_str() {
            Some("turn_end") => return false,
            Some("notice") if event["interrupted"] == true => return true,
            Some("user" | "room_user" | "delegate_prompt") if event["steer"] != true => break,
            _ => {}
        }
    }
    running
}

/// A question or permission request that closed without an answer.
fn lost_request(event: &Value) -> bool {
    event["kind"] == "decision" && event["behavior"] == "lost"
}

/// Why the first prompt of a new task with files did not go out (#181).
pub(super) enum NewTaskFail {
    /// The files could not be placed: none were, and their ids still work.
    Files(String),
    /// The files were placed (their ids are used up), the prompt failed.
    Prompt(String),
}

/// What goes along with a prompt's words.
#[derive(Default)]
pub(super) struct Extra {
    pub(super) images: Vec<PromptImage>,
    /// Fields for its `user` event, when the thread shows other words than
    /// the agent reads.
    pub(super) shown: Option<Map<String, Value>>,
}

impl Server {
    /// The agent spec for a preset, with `cwd` and an optional model override.
    pub(super) fn agent_spec(
        &self,
        preset: &Preset,
        provider: String,
        cwd: Option<PathBuf>,
        model: Option<String>,
    ) -> AgentSpec {
        AgentSpec {
            program: if preset.command.is_empty() {
                vec![provider.clone()]
            } else {
                preset.command.clone()
            },
            cwd,
            env: preset.env.clone().into_iter().collect(),
            model: model.or_else(|| preset.model.clone()),
            effort: None,
            permission_mode: preset
                .permission_mode
                .clone()
                .unwrap_or_else(|| "default".into()),
            chosen_mode: false,
            project_settings: false,
            chat_folder: false,
            provider,
        }
    }

    /// A stored spec brought up to date from preset `preset_name` as it is
    /// now: the command and env (never stored) and the permission mode come
    /// from it, the model too when it sets one (else the pane's own model
    /// stays, checked again). With the preset gone the command stays as
    /// stored and the mode becomes the stricter of the stored one and
    /// `default`, so a looser mode never outlives its preset.
    pub(super) fn refresh_spec(&self, preset_name: &str, mut spec: AgentSpec) -> AgentSpec {
        let preset = self
            .cfg
            .preset(preset_name)
            .filter(|p| p.agent.as_deref() == Some(spec.provider.as_str()));
        match preset {
            Some(preset) => {
                let current = self.agent_spec(preset, spec.provider.clone(), None, None);
                spec.program = current.program;
                spec.env = current.env;
                spec.permission_mode = current.permission_mode;
                spec.chosen_mode = false;
                if current.model.is_some() {
                    spec.model = current.model;
                }
            }
            None => {
                spec.permission_mode = agent::stricter_mode(&spec.provider, &spec.permission_mode);
                spec.chosen_mode = false;
            }
        }
        spec
    }

    /// A stored agent's spec after a daemon restart: `refresh_spec`, except
    /// that a mode a client picked (`chosen_mode`, #137) comes back while the
    /// preset is still there and the provider still has that mode. A parked
    /// leg after a handoff takes `refresh_spec` alone.
    pub(super) fn restored_spec(&self, preset_name: &str, spec: AgentSpec) -> AgentSpec {
        let chosen = spec.chosen_mode.then(|| spec.permission_mode.clone());
        let mut spec = self.refresh_spec(preset_name, spec);
        let preset_there = self
            .cfg
            .preset(preset_name)
            .is_some_and(|p| p.agent.as_deref() == Some(spec.provider.as_str()));
        if let Some(mode) = chosen
            && preset_there
            && agent::provider_modes(&spec.provider).contains(&mode.as_str())
        {
            spec.permission_mode = mode;
            spec.chosen_mode = true;
        }
        spec
    }

    /// Whether thread `id` was started by a watcher or a schedule.
    pub(super) fn automation_agent(&self, id: &str) -> bool {
        self.watcher_agent(id)
            || self
                .schedules
                .runs
                .iter()
                .any(|run| run.agent.as_deref() == Some(id))
    }

    /// The notice a thread restored in Auto or Bypass starts with: the mode a
    /// person picked comes back after a daemon restart, never silently.
    pub(super) fn restored_mode_notice(mode: &str) -> Value {
        // Bypass in red, like its badge.
        let (level, text) = if mode == "bypassPermissions" {
            (
                "error",
                "Restored in Bypass after a daemon restart: every tool runs without asking. Switch the mode to stop it.",
            )
        } else {
            (
                "warn",
                "Restored in Auto after a daemon restart: Claude decides which tools need asking. Switch the mode to stop it.",
            )
        };
        json!({"kind": "notice", "level": level, "mode": mode, "text": text})
    }

    /// Whether the folder `spec` runs in is trusted, read fresh from disk.
    pub(super) fn folder_trusted(&mut self, spec: &AgentSpec) -> bool {
        if self.cfg.agents.trust_all_folders {
            return spec.workdir().is_some();
        }
        self.trust.reload();
        spec.workdir().is_some_and(|dir| self.trust.contains(&dir))
    }

    /// Decide before a start whether `spec` loads its folder's settings and
    /// whether it runs in a chat folder perch made (#140): that one counts as
    /// trusted, but its settings load only once the person trusts it.
    pub(super) fn decide_folder_trust(&mut self, spec: &mut AgentSpec) {
        spec.project_settings = self.folder_trusted(spec);
        spec.chat_folder = spec.workdir().is_some_and(|dir| self.chat_folder(&dir));
    }

    /// The notice an agent in an untrusted folder starts with. Short: the web
    /// client shows a banner with a "Trust folder" button as well.
    pub(super) fn untrusted_notice(spec: &AgentSpec) -> Value {
        let dir = spec
            .workdir()
            .map_or_else(|| "this folder".into(), |d| d.display().to_string());
        let what = if spec.provider == "codex" {
            "Codex runs read-only, without its project config"
        } else if spec.provider == "acp" {
            "perch refuses the agent's file writes and asks for every edit"
        } else {
            "its project settings are not loaded"
        };
        json!({
            "kind": "notice",
            "level": "warn",
            "text": format!("{dir} is not trusted in perch: {what}. /trust trusts it."),
        })
    }

    /// Trust the folder agent pane `pane` runs in. The agent restarts at once
    /// (resuming its session) to load the settings when it is idle; otherwise
    /// it loads them on its next start.
    pub(super) fn trust_folder(&mut self, pane: PaneId) -> Result<(), String> {
        let dir = self
            .active_agent_mut(pane)?
            .spec
            .workdir()
            .ok_or("the agent has no folder")?;
        let dir = self.trust.trust(&dir)?;
        self.apply_trusted_folder(pane, &dir)
    }

    fn apply_trusted_folder(&mut self, pane: PaneId, dir: &Path) -> Result<(), String> {
        let agent = self.agent_mut(pane)?;
        let restart = agent.running() && !agent.busy && agent.pending.is_empty();
        let text = if restart {
            format!(
                "Trusted {}; restarting to load its project settings.",
                dir.display()
            )
        } else if agent.running() {
            format!(
                "Trusted {}; this agent loads its project settings when it next starts.",
                dir.display()
            )
        } else {
            agent.spec.project_settings = true;
            format!(
                "Trusted {}; the next prompt starts the agent with its project settings.",
                dir.display()
            )
        };
        self.agent_emit(
            pane,
            vec![json!({"kind": "notice", "level": "info", "text": text})],
        );
        if restart {
            self.agent_mut(pane)?.kill();
            self.ensure_running(pane)?;
        }
        self.publish_state();
        Ok(())
    }

    pub(super) fn pane_folder_identity(&self, pane: PaneId) -> Result<(PathBuf, String), String> {
        let session = self.panes.get(&pane).ok_or("the pane is closed")?;
        let source = match session.agent.as_ref() {
            Some(agent) => agent.spec.workdir().ok_or("the agent has no folder")?,
            // OSC 7 is pane output. Resolve the kernel's cwd link instead.
            None => {
                let pid = session.pid().ok_or("the terminal is closed")?;
                PathBuf::from(format!("/proc/{pid}/cwd"))
            }
        };
        let info = std::fs::metadata(&source).map_err(|_| "the folder could not be verified")?;
        let dir = source
            .canonicalize()
            .map_err(|_| "the folder could not be resolved")?;
        let resolved =
            std::fs::symlink_metadata(&dir).map_err(|_| "the folder could not be verified")?;
        if !info.is_dir()
            || dir.to_str().is_none()
            || (info.dev(), info.ino()) != (resolved.dev(), resolved.ino())
        {
            return Err("the folder could not be verified".into());
        }
        Ok((dir, format!("{}:{}", info.dev(), info.ino())))
    }

    pub(super) fn pane_folder_trust(
        &mut self,
        pane: PaneId,
        expected: &Path,
        expected_identity: &str,
        trusted: bool,
    ) -> Result<(), String> {
        let (dir, identity) = self.pane_folder_identity(pane)?;
        if expected != dir || expected_identity != identity {
            return Err("the pane's folder has changed".into());
        }
        if trusted {
            let structured = self.panes[&pane].agent.is_some();
            if structured {
                self.active_agent_mut(pane)?;
            }
            self.trust.trust_resolved(&dir)?;
            if structured {
                return self.apply_trusted_folder(pane, &dir);
            }
        } else {
            self.trust.untrust_resolved(&dir)?;
        }
        self.publish_state();
        Ok(())
    }

    pub(super) fn agent_rename(
        &mut self,
        pane: PaneId,
        expected: &str,
        title: &str,
    ) -> Result<(), String> {
        let title = title.trim();
        if !valid_title(title) {
            return Err(
                "use a title of 1 to 256 bytes (not characters: an emoji takes 4) without control or direction characters"
                    .into(),
            );
        }
        let agent = self.agent_mut(pane)?;
        if agent.id != expected {
            return Err("this pane now belongs to another thread".into());
        }
        let mut links = agent.links.clone();
        links.custom_title = Some(title.to_owned());
        let json = serde_json::to_string(&links).map_err(|err| err.to_string())?;
        if let Some(store) = self.store.as_mut()
            && !store.set_links(expected, &json)
        {
            return Err("could not save the thread title".into());
        }
        self.agent_mut(pane)?.links = links;
        self.publish_state();
        Ok(())
    }

    /// Switch agent pane `pane` to permission mode `mode` (#62). The caller
    /// made sure the client is full scope and outside every pane. Claude
    /// takes it mid-run (`set_permission_mode`, from the next tool call on);
    /// Bypass and Codex's modes need a new process, so the agent restarts
    /// (resuming its session) when it is idle and they are refused mid-turn.
    /// The mode is stored and comes back after a daemon restart (#137).
    pub fn agent_set_mode(
        &mut self,
        pane: PaneId,
        mode: &str,
        confirm_bypass: bool,
    ) -> Result<(), String> {
        let agent = self.active_agent_mut(pane)?;
        let provider = agent.spec.provider.clone();
        if agent.links.home && mode != "default" {
            return Err("Home uses default permissions.".into());
        }
        // A Codex pet's mode comes from its thread at every start and turn
        // (`codex_pet_cap`): one picked here would not last.
        if let Some(binding) = agent.profile.as_ref().filter(|_| provider == "codex") {
            return Err(format!(
                "@{} runs in its thread's mode: change the thread's mode instead",
                binding.handle
            ));
        }
        let from = agent.spec.permission_mode.clone();
        if from == mode {
            return Ok(());
        }
        let mut spec = agent.spec.clone();
        spec.choose_mode(mode, confirm_bypass)?;
        // Bypass is a launch flag both ways: entering it starts a process
        // with it, and leaving it starts one without it, since only a new
        // process surely runs without (#62).
        let leaving_bypass = from == "bypassPermissions";
        let restart = provider == "codex" || mode == "bypassPermissions" || leaving_bypass;
        let idle = !agent.busy && agent.pending.is_empty();
        let mut relaunch = restart && agent.running();
        if agent.running() && restart && !idle {
            if !leaving_bypass {
                return Err(format!(
                    "{} starts between turns: wait for this turn to end or stop it first",
                    agent::mode_label(&provider, mode)
                ));
            }
            // Leaving Bypass can't wait: ask Claude to stop bypassing now,
            // and restart without it when the turn ends.
            agent.set_permission_mode(mode)?;
            agent.relaunch = true;
            relaunch = false;
        } else if agent.running() && !restart {
            agent.set_permission_mode(mode)?;
        }
        agent.spec = spec;
        // A helper keeps the level a person picked by hand. Only a full-scope
        // client outside every pane reaches this, so it also raises the
        // helper's ceiling: explicit consent. Agent paths stay clamped.
        if let (Some(policy), Some(level)) = (
            agent.links.delegation.as_mut(),
            super::delegation::PermissionLevel::parse(mode),
        ) {
            policy.choose(level);
        }
        agent.memory.drop_candidate();
        let id = agent.id.clone();
        let watcher_managed = agent.links.watcher_managed;
        // A watcher's or a schedule's pane switched by hand keeps the mode
        // for this daemon only: after a restart it runs in its preset's
        // again. Opting automations into Auto or Bypass is #183's.
        let picked = !(watcher_managed || self.automation_agent(&id));
        if let Some(store) = self.store.as_mut() {
            store.set_mode(&id, mode, picked);
        }
        self.save_links(pane);
        self.agent_emit(
            pane,
            vec![json!({"kind": "mode", "from": from, "to": mode})],
        );
        if relaunch {
            self.agent_mut(pane)?.kill();
            self.ensure_running(pane)?;
        }
        self.publish_state();
        Ok(())
    }

    /// Switch agent pane `pane` to `model` and `effort` (#77); `None` is the
    /// provider's default. The caller made sure the client is full scope and
    /// outside every pane. Codex takes both with each `turn/start`, so the
    /// next turn uses them. Claude reads them at launch: an idle agent
    /// restarts at once, resuming its session, and a busy one when its turn
    /// ends, so the next turn runs on them either way. Running background
    /// tasks count as busy (#134): their results reach only the old process.
    pub fn agent_set_model(
        &mut self,
        pane: PaneId,
        model: Option<String>,
        effort: Option<String>,
    ) -> Result<(), String> {
        let model = model.filter(|m| !m.is_empty());
        let effort = effort.filter(|e| !e.is_empty());
        let agent = self.active_agent_mut(pane)?;
        if agent.spec.model == model && agent.spec.effort == effort {
            return Ok(());
        }
        // A profile's session runs on the profile's model, set at each start.
        if agent.profile_meta.is_some() && agent.spec.model != model {
            return Err("this agent runs on its profile's model: change it in the profile".into());
        }
        let mut spec = agent.spec.clone();
        spec.model = model;
        spec.effort = effort;
        spec.validate()?;
        let claude = spec.provider != "codex";
        let running = agent.running();
        let idle = agent.can_restart();
        let background = agent.background_tasks > 0;
        let event = json!({
            "kind": "model",
            "from": agent.spec.model,
            "to": spec.model,
            "from_effort": agent.spec.effort,
            "effort": spec.effort,
        });
        agent.spec = spec;
        // The reported model belongs to the old process.
        agent.model = None;
        let relaunch_now = claude && running && idle;
        if claude && running && !idle {
            agent.relaunch = true;
        }
        let id = agent.id.clone();
        let (model, effort) = (agent.spec.model.clone(), agent.spec.effort.clone());
        if let Some(store) = self.store.as_mut() {
            store.set_model(&id, model.as_deref(), effort.as_deref());
        }
        let mut events = vec![event];
        // A restart would orphan them, and the agent would never hear back.
        if claude && running && background {
            events.push(json!({
                "kind": "notice",
                "level": "info",
                "text": "The new model starts once the agent's background tasks end.",
            }));
        }
        self.agent_emit(pane, events);
        if relaunch_now {
            self.agent_mut(pane)?.kill();
            self.ensure_running(pane)?;
        }
        self.publish_state();
        Ok(())
    }

    /// The preset a `new_agent` command means: the named one, else the first
    /// agent preset of the provider, else plain `claude` in default mode.
    pub(super) fn resolve_agent(
        &self,
        provider: Option<String>,
        preset: Option<String>,
        cwd: Option<PathBuf>,
        model: Option<String>,
    ) -> Result<(String, AgentSpec), String> {
        let provider = provider.unwrap_or_else(|| "claude".into());
        let chosen = match &preset {
            Some(name) => {
                let found = self
                    .cfg
                    .preset(name)
                    .ok_or_else(|| format!("no preset named '{name}'"))?;
                if found.agent.as_deref() != Some(provider.as_str()) {
                    return Err(format!("preset '{name}' is not a {provider} agent preset"));
                }
                found.clone()
            }
            None => {
                let ours = |p: &&Preset| p.agent.as_deref() == Some(provider.as_str());
                match self.cfg.presets.iter().filter(ours).find(|p| !p.disabled) {
                    Some(found) => found.clone(),
                    // Every preset of it switched off in Providers (#76):
                    // no made-up default either.
                    None if self.cfg.presets.iter().any(|p| ours(&p)) => {
                        return Err(format!("every {provider} preset is switched off"));
                    }
                    None => Preset {
                        name: format!("{provider}-agent"),
                        command: vec![provider.clone()],
                        agent: Some(provider.clone()),
                        ..Preset::default()
                    },
                }
            }
        };
        let spec = self.agent_spec(&chosen, provider, cwd, model);
        Ok((chosen.name, spec))
    }

    /// Where files for this agent pane go and come from (#28).
    pub(super) fn agent_folder(&self, pane: PaneId) -> Option<AgentFolder> {
        let agent = self.panes.get(&pane)?.agent.as_ref()?;
        Some(AgentFolder {
            dir: agent.spec.workdir(),
            agent: agent.id.clone(),
            scratch: self.scratch_real_dir(&agent.id),
        })
    }

    /// Only ordinary agent panes with delegation enabled get pane credentials.
    /// Profiles have their own tool list and never receive the MCP server.
    pub(super) fn agent_env(
        &self,
        pane: PaneId,
        parent: Option<PaneId>,
        token: Option<&PaneToken>,
    ) -> Vec<(String, String)> {
        let mut env = vec![
            ("PERCH_ENV".into(), self.env.clone()),
            ("PERCH".into(), "1".into()),
            ("PERCH_PANE".into(), pane.to_string()),
        ];
        if let Some(parent) = parent {
            env.push(("PERCH_PARENT".into(), parent.to_string()));
        }
        if self.cfg.agents.enabled
            && let Some(token) = token
        {
            env.extend([
                ("PERCH_SOCKET".into(), self.socket.display().to_string()),
                ("PERCH_PANE_TOKEN".into(), token.expose().into()),
                (
                    "PERCH_MCP_ASK".into(),
                    if self.cfg.agents.ask_before_spawn {
                        "1"
                    } else {
                        "0"
                    }
                    .into(),
                ),
            ]);
        }
        env
    }

    /// Start a structured agent pane. `task` becomes its first prompt.
    pub(super) fn spawn_structured(
        &mut self,
        label: &str,
        spec: AgentSpec,
        rows: u16,
        cols: u16,
        parent: Option<PaneId>,
        task: Option<&str>,
    ) -> Result<PaneId, String> {
        let mut spec = spec;
        spec.validate()?;
        self.decide_folder_trust(&mut spec);
        let agent = AgentPane::new(agent::new_agent_id()?, spec);
        self.spawn_and_prompt(label, agent, (rows, cols), parent, task)
    }

    pub(super) fn spawn_watcher_agent(
        &mut self,
        label: &str,
        mut spec: AgentSpec,
        size: (u16, u16),
        task: &str,
        run_args: Vec<String>,
    ) -> Result<PaneId, String> {
        spec.validate()?;
        self.decide_folder_trust(&mut spec);
        let mut agent = AgentPane::new(agent::new_agent_id()?, spec);
        agent.links.watcher_managed = true;
        agent.run_args = run_args;
        self.spawn_and_prompt(label, agent, size, None, Some(task))
    }

    pub(super) fn spawn_prepared_delegate(
        &mut self,
        prepared: super::delegation::Prepared,
        size: (u16, u16),
        parent: Option<PaneId>,
        task: Option<&str>,
    ) -> Result<(PaneId, Option<String>), String> {
        let super::delegation::Prepared {
            preset,
            mut spec,
            policy,
            acp_mode,
            mode_note,
        } = prepared;
        self.decide_folder_trust(&mut spec);
        let mut agent = AgentPane::new(agent::new_agent_id()?, spec);
        agent.links.delegation = Some(policy);
        agent.acp_delegate_mode = acp_mode;
        let id = self.spawn_and_prompt(&preset, agent, size, parent, task)?;
        Ok((id, mode_note))
    }

    pub(super) fn spawn_and_prompt(
        &mut self,
        label: &str,
        mut agent: AgentPane,
        size: (u16, u16),
        parent: Option<PaneId>,
        task: Option<&str>,
    ) -> Result<PaneId, String> {
        agent.preset = label.to_string();
        let id = self.spawn_structured_agent(label, agent, size, parent, None, Vec::new())?;
        if let Some(task) = task.filter(|t| !t.trim().is_empty())
            && let Err(error) = self.agent_prompt(id, task)
        {
            if let Some(mut pane) = self.panes.remove(&id) {
                if let (Some(agent), Some(store)) = (pane.agent.as_ref(), self.store.as_mut()) {
                    store.close_agent(&agent.id, now_ms());
                }
                pane.kill();
            }
            self.unwatch(id);
            return Err(error);
        }
        Ok(id)
    }

    /// Start `agent` as a new pane of preset `label` and record it. Its spec is
    /// already checked; `profile` is the one its binding names.
    pub(super) fn spawn_structured_agent(
        &mut self,
        label: &str,
        mut agent: AgentPane,
        (rows, cols): (u16, u16),
        parent: Option<PaneId>,
        profile: Option<&Profile>,
        mut fork_events: Vec<Value>,
    ) -> Result<PaneId, String> {
        if (agent.profile.is_some() || agent.codex_fork.is_some()) && self.store.is_none() {
            return Err("agent history storage is required for this session".into());
        }
        let untrusted = agent
            .spec
            .untrusted()
            .then(|| Self::untrusted_notice(&agent.spec));
        let id = self.next_pane();
        let token = PaneToken::generate().map_err(|e| format!("pane token: {e}"))?;
        let created_ms = self.wall_ms();
        agent.links.last_activity_ms = Some(created_ms);
        agent.continue_at = self.cfg.agents.continue_at();
        let runtime = self.prompt_dir();
        let mut env = self.agent_env(
            id,
            parent,
            (agent.profile.is_none() && !agent.links.watcher_managed).then_some(&token),
        );
        let (allocation, warning) = self.worktree_environment(agent.spec.cwd.as_deref(), &mut env);
        let preview = super::ports::new_cap(&mut env)?;
        agent.mcp = self.mcp_launch(&agent)?;
        self.arm_scratch(&mut agent);
        agent.start_with_profile(
            id,
            &env,
            self.events.clone(),
            profile.map(|p| (p, runtime.as_path())),
        )?;
        if let Some(store) = self.store.as_mut() {
            match &agent.profile {
                None if agent.codex_fork.is_some() => {
                    let bodies: Vec<_> = fork_events
                        .iter_mut()
                        .enumerate()
                        .map(|(index, event)| {
                            event["id"] = Value::from(index as u64 + 1);
                            event["ts"] = Value::from(created_ms);
                            event["provider"] = Value::from("codex");
                            event["fork_history"] = Value::Bool(true);
                            event.to_string()
                        })
                        .collect();
                    let rows: Vec<_> = fork_events
                        .iter()
                        .zip(&bodies)
                        .map(|(event, body)| store::Row {
                            id: event["id"].as_u64().unwrap(),
                            ts: created_ms,
                            kind: event["kind"].as_str().unwrap(),
                            body,
                        })
                        .collect();
                    if !store.add_codex_fork(&agent, label, created_ms, &rows) {
                        agent.kill();
                        self.claim_pane_id(id);
                        return Err("the fork history could not be saved".into());
                    }
                }
                None if agent.links.home
                    || agent.links.delegation.is_some()
                    || agent.links.watcher_managed =>
                {
                    let saved = serde_json::to_string(&agent.links).is_ok_and(|links| {
                        store.add_scoped_agent(&agent.id, label, &agent.spec, &links, created_ms)
                    });
                    if !saved {
                        agent.kill();
                        self.claim_pane_id(id);
                        return Err("agent policy could not be saved".into());
                    }
                }
                None => store.add_agent(&agent.id, label, &agent.spec, created_ms),
                Some(binding) => {
                    let saved = binding
                        .to_json()
                        .zip(serde_json::to_string(&agent.links).ok())
                        .is_some_and(|(json, links)| {
                            let (id, spec) = (&agent.id, &agent.spec);
                            store.add_profile_agent(id, label, spec, &json, &links, created_ms)
                        });
                    if !saved {
                        agent.kill();
                        // Events from the terminated process may already be queued for this ID.
                        self.claim_pane_id(id);
                        return Err("the profile session could not be saved".into());
                    }
                }
            }
        }
        let mut session = Session::agent(id, label, agent, rows, cols, self.cfg.scrollback, token);
        session.parent = parent;
        session.worktree_env = allocation;
        session.preview = Some(preview);
        session.label = Self::agent_title(&session);
        self.claim_pane_id(id);
        self.panes.insert(id, session);
        if !fork_events.is_empty() {
            self.render_agent_events(id, fork_events, false);
        }
        let warning = warning.map(Self::warn_notice);
        self.agent_emit(id, untrusted.into_iter().chain(warning).collect());
        Ok(id)
    }

    /// A profile session is titled with the profile's name.
    fn agent_title(session: &Session) -> Option<String> {
        Self::profile_title(session).or_else(|| {
            session
                .agent
                .as_ref()?
                .links
                .delegation
                .as_ref()?
                .title
                .clone()
        })
    }

    fn profile_title(session: &Session) -> Option<String> {
        let agent = session.agent.as_deref()?;
        Some(agent.profile_meta.as_ref()?.name.clone())
    }

    /// Use `store` and bring back the agent panes that were open when the
    /// daemon last stopped. Their processes died with it, so open permission
    /// requests are marked lost; an agent that was waiting on one is started
    /// again right away with `--resume`, the others on their next prompt.
    pub fn restore_agents(&mut self, mut store: store::Store) {
        let agents = store.open_agents();
        self.model_reports = store
            .model_reports()
            .into_iter()
            .filter_map(|(preset, body)| Some((preset, serde_json::from_str(&body).ok()?)))
            .collect();
        self.store = Some(store);
        self.load_watchers();
        for stored in agents {
            if let Err(error) = self.restore_agent(stored) {
                eprintln!("perch: could not restore an agent pane: {error}");
            }
        }
        let bindings: Vec<_> = self
            .panes
            .iter()
            .filter_map(|(&pane, session)| {
                let child = session.agent.as_ref()?;
                let parent = self.pane_of(child.links.delegation.as_ref()?.parent.as_deref()?)?;
                (parent != pane).then_some((pane, parent))
            })
            .collect();
        for (pane, parent) in bindings {
            self.panes.get_mut(&pane).unwrap().parent = Some(parent);
        }
        self.load_schedules();
    }

    fn restore_agent(&mut self, stored: store::StoredAgent) -> Result<(), String> {
        let (rows, cols) = (40, 120);
        let lost: Vec<Value> = stored
            .pending
            .iter()
            .map(|r| json!({"kind": "decision", "request_id": r, "behavior": "lost"}))
            .collect();
        let resumable = stored.session_id.is_some();
        let stored_id = stored.id.clone();
        let rebuilt = self.rebuild_agent(stored, (rows, cols))?;
        let id = rebuilt.pane;
        let area = ratatui::layout::Rect::new(0, 0, cols + 2, rows + 2);
        let agent = self.panes[&id].agent.as_ref().unwrap();
        let archived = agent.links.archived;
        if !archived {
            let host = agent.profile.as_ref().and_then(|binding| {
                self.panes.iter().find_map(|(&pane, session)| {
                    let thread = session.agent.as_ref()?;
                    (thread.id == binding.thread).then_some(pane)
                })
            });
            if let Some((host, workspace)) =
                host.and_then(|host| self.ws_of(host).map(|workspace| (host, workspace)))
            {
                self.panes.get_mut(&id).unwrap().parent = Some(host);
                self.continue_split(workspace, host, id);
            } else {
                self.add_workspace(id, None, area);
            }
            self.restore_worktree(id);
            if self.focused.is_none() {
                self.focused = Some(id);
            }
        }
        let any_lost = !lost.is_empty();
        let interrupted = rebuilt.interrupted && !archived && !any_lost && !rebuilt.parked;
        // Nothing left in the queue goes out by itself after a restart (#80);
        // a parked thread's does, once it resumes.
        if !rebuilt.parked
            && let Ok(agent) = self.agent_mut(id)
            && !agent.queue.is_empty()
        {
            agent.queue_held = true;
            agent.queue_restored = true;
        }
        let text = if archived {
            "This thread stays archived until you restore it."
        } else if any_lost {
            "perch restarted while a permission request was open; it is lost. Send a prompt to continue."
        } else if rebuilt.parked {
            "perch restarted; this session stays parked at its usage limit."
        } else if interrupted {
            INTERRUPTED
        } else {
            "perch restarted; the next prompt resumes this session."
        };
        let mut events = lost;
        let mut notice = json!({"kind": "notice", "level": "warn", "text": text});
        if interrupted {
            // Still said after the next restart.
            notice["interrupted"] = true.into();
        }
        events.push(notice);
        events.extend(rebuilt.notes);
        // Restarts must not stack the same notices again (#283).
        let trailing = self
            .store
            .as_mut()
            .map(|s| s.tail(&stored_id, 8))
            .unwrap_or_default();
        let events = coalesce_restart_events(events, &trailing);
        if !events.is_empty() {
            self.agent_emit(id, events);
        }
        if archived {
            return Ok(());
        }
        if any_lost {
            let p = self.panes.get_mut(&id).unwrap();
            p.set_ring(
                RingKind::Attention,
                "permission request lost on restart".into(),
            );
            if resumable {
                self.ensure_running(id)?;
            }
        } else if rebuilt.parked {
            let p = self.panes.get_mut(&id).unwrap();
            p.set_ring(RingKind::Attention, "parked at a usage limit".into());
        } else if interrupted {
            let p = self.panes.get_mut(&id).unwrap();
            p.set_ring(
                RingKind::Attention,
                "turn interrupted by a perch restart".into(),
            );
        }
        Ok(())
    }

    /// Make a pane of a stored agent again, without a process and not yet in
    /// a workspace.
    pub(super) fn rebuild_agent(
        &mut self,
        stored: store::StoredAgent,
        (rows, cols): (u16, u16),
    ) -> Result<Rebuilt, String> {
        let mut spec = stored.spec;
        let (stored_mode, stored_provider) = (spec.permission_mode.clone(), spec.provider.clone());
        // After a handoff (#55) the current provider runs from another preset
        // than the pane's label, and other providers are parked.
        let (preset_name, parked) = stored
            .legs
            .as_deref()
            .map(super::handoff::parse_legs)
            .unwrap_or_default();
        let binding = stored.profile.as_deref().and_then(Binding::from_json);
        if stored.profile.is_some() && binding.is_none() {
            return Err("a stored profile session cannot be read".into());
        }
        let preset_name = preset_name.unwrap_or_else(|| stored.label.clone());
        let mut links: agent::brief::Links = stored
            .links
            .as_deref()
            .and_then(|json| serde_json::from_str(json).ok())
            .unwrap_or_default();
        links.watcher_managed |= self.watcher_agent(&stored.id);
        let model = spec.model.clone();
        // Re-read the preset without losing the helper's permission ceiling.
        spec = self.restored_spec(&preset_name, spec);
        // Auto model picked it once, before launch: never switched (#159).
        if links.model_route.is_some() && spec.provider == "claude" {
            spec.model.clone_from(&model);
        }
        let mut acp_mode = None;
        if let Some(policy) = &mut links.delegation {
            use super::delegation::PermissionLevel;
            let preset = self
                .cfg
                .preset(&preset_name)
                .filter(|preset| preset.agent.as_deref() == Some(spec.provider.as_str()));
            // The stored level is what the helper is meant to run at, even
            // where its provider runs lower. Without the preset, the
            // stricter mode it falls back to wins.
            if preset.is_none() {
                let restored = PermissionLevel::parse(&spec.permission_mode)
                    .unwrap_or(PermissionLevel::ReadOnly);
                policy.permission = policy.permission.min(restored);
            }
            spec.model = model;
            acp_mode = policy.constrain(&mut spec, preset)?;
        }
        spec.validate()?;
        self.decide_folder_trust(&mut spec);
        if links.home {
            spec.project_settings = false;
            spec.permission_mode = "default".into();
        }
        let untrusted = spec.untrusted().then(|| Self::untrusted_notice(&spec));
        let id = self.next_pane();
        let token = PaneToken::generate().map_err(|e| format!("pane token: {e}"))?;
        let mut agent = AgentPane::new(stored.id.clone(), spec);
        agent.preset = preset_name;
        agent.parked = parked;
        agent.acp_delegate_mode = acp_mode;
        if let Some(binding) = binding {
            let mut meta = binding.metadata(&self.profile_dir);
            meta.provider = Some(agent.spec.provider.clone());
            agent.profile_meta = Some(meta);
            agent.profile = Some(binding);
        }
        agent.continue_at = self.cfg.agents.continue_at();
        agent.links = links;
        agent
            .links
            .last_activity_ms
            .get_or_insert(stored.last_activity_ms);
        // Process generations (and so Codex request ids) never repeat those
        // of the daemon before, so a stale answer can't meet a new request.
        agent.generation = now_ms();
        agent.session_id = stored
            .session_id
            .clone()
            .filter(|s| agent::valid_session_id(s));
        if let Some(point) = stored.codex_fork.as_deref() {
            let point: agent::CodexForkPoint =
                serde_json::from_str(point).map_err(|_| "invalid stored Codex fork")?;
            if !agent::valid_session_id(&point.thread) || !agent::valid_session_id(&point.turn) {
                return Err("invalid stored Codex fork".into());
            }
            agent.strict_codex_resume = true;
            if stored.session_id.is_none() && agent.spec.provider == "codex" {
                agent.codex_fork = Some(point);
            }
        }
        let tail = self
            .store
            .as_mut()
            .map(|s| s.tail(&stored.id, agent::MEMORY_EVENTS))
            .unwrap_or_default();
        agent.meters = stored
            .meters
            .as_deref()
            .and_then(|json| serde_json::from_str::<AgentMeters>(json).ok())
            .map(|mut meters| {
                meters.sanitize();
                meters
            })
            .unwrap_or_default();
        agent.saved_meters = agent.meters.clone();
        agent.plan = stored
            .plan
            .as_deref()
            .and_then(|json| serde_json::from_str::<AgentPlan>(json).ok())
            .and_then(agent::plan::keep);
        agent.saved_plan = agent.plan.clone();
        super::queue::restore(&mut agent, stored.queue.as_deref(), now_ms());
        let interrupted = interrupted_turn(&tail, agent.meters.turn_started_ms.is_some());
        // A turn the old daemon never saw end counts up to its last event.
        let last_seen = tail
            .last()
            .and_then(|(_, json)| serde_json::from_str::<Value>(json).ok())
            .and_then(|event| event["ts"].as_u64());
        if let Some(start) = agent.meters.turn_started_ms {
            agent.meters.end_turn(last_seen.unwrap_or(start));
        }
        if agent.profile.is_none() {
            agent.unseen = super::rooms::Unseen::from_tail(&tail);
        }
        // Stored before spawned and sent threads were named: from the first
        // message, when the log still starts with the thread's first event.
        if self.cfg.agents.auto_title
            && agent.profile.is_none()
            && agent.links.title.is_none()
            && agent.links.custom_title.is_none()
            && let Some(store) = self.store.as_mut()
        {
            agent.links.title = first_message_title(&store.events_after(&stored.id, 0, 20));
            if agent.links.title.is_some()
                && let Ok(json) = serde_json::to_string(&agent.links)
            {
                store.set_links(&stored.id, &json);
            }
        }
        let last_message = last_turn_message(&tail);
        for (event, json) in tail {
            agent.remember(event, json);
        }
        agent.last_id = agent.last_id.max(stored.last_id);
        // Parked at a usage limit (#31): still parked, and resumed on time
        // when it was going to be, as long as it runs the same provider.
        agent.limit = stored
            .limit
            .as_deref()
            .and_then(|l| serde_json::from_str::<crate::proto::AgentLimit>(l).ok())
            .filter(|l| l.provider == agent.spec.provider);
        let parked = agent.limit.is_some();
        // A Codex pet's queued prompts were never sent: they wait for the
        // person, not for the next thread to open.
        let unsent = (agent.profile.is_some() && agent.spec.provider == "codex")
            .then_some(agent.queue.len())
            .filter(|n| *n > 0);
        if unsent.is_some() {
            agent.queue_held = true;
        }
        let mut session = Session::agent(
            id,
            &stored.label,
            agent,
            rows,
            cols,
            self.cfg.scrollback,
            token,
        );
        session.label = Self::agent_title(&session);
        // No process and no turn runs (#165): done, with the last turn's
        // words, until it is used again.
        session.state = AgentState::Done;
        session.last_message = last_message;
        self.claim_pane_id(id);
        self.panes.insert(id, session);
        let mut notes = Vec::new();
        // A mode that didn't come back (its preset is gone): say so.
        let mode = &self.panes[&id]
            .agent
            .as_deref()
            .unwrap()
            .spec
            .permission_mode;
        if *mode != stored_mode
            && agent::provider_modes(&stored_provider).contains(&stored_mode.as_str())
        {
            notes.push(json!({"kind": "mode", "from": stored_mode, "to": mode}));
        }
        // A picked Auto or Bypass comes back (#137), never silently.
        if agent::ELEVATED_MODES.contains(&mode.as_str()) {
            notes.push(Self::restored_mode_notice(mode));
        }
        notes.extend(untrusted);
        if let Some(n) = unsent {
            let what = if n == 1 { "prompt was" } else { "prompts were" };
            notes.push(json!({
                "kind": "notice",
                "level": "warn",
                "text": format!(
                    "{n} queued {what} not sent before perch restarted: they wait in the queue; send one to go on."
                ),
            }));
        }
        Ok(Rebuilt {
            pane: id,
            interrupted,
            parked,
            notes,
        })
    }

    pub(super) fn agent_mut(&mut self, pane: PaneId) -> Result<&mut AgentPane, String> {
        self.panes
            .get_mut(&pane)
            .ok_or_else(|| format!("no pane {pane}"))?
            .agent
            .as_deref_mut()
            .ok_or_else(|| format!("pane {pane} is not an agent pane"))
    }

    /// Whether the running profile session `pane` may take a turn with the
    /// process it has: `profile_check`, and when that asks for a new process,
    /// false only while one may start between turns. An error: no turn, now.
    pub(super) fn profile_holds(&mut self, pane: PaneId) -> Result<bool, String> {
        let idle = self.agent_mut(pane)?.can_restart();
        if self.profile_check(pane)? {
            return Ok(true);
        }
        if !idle {
            let handle = self.agent_mut(pane)?.profile.clone().unwrap().handle;
            return Err(format!(
                "@{handle}'s profile or its thread's mode changed: it takes effect once the \
                 running turn ends"
            ));
        }
        Ok(false)
    }

    /// Whether profile session `pane`'s process still fits: its profile still
    /// loads, runs on the session's provider and gives the same tools (kept
    /// within what the session started with) as when the process started,
    /// and a Codex pet's process opened its thread with what `codex_pet_spec`
    /// gives now: approval policy, sandbox and project settings. False: it must start again first. An error: no turn. A pane that
    /// is no profile session fits.
    pub(super) fn profile_check(&mut self, pane: PaneId) -> Result<bool, String> {
        let agent = self.agent_mut(pane)?;
        let Some(binding) = agent.profile.clone() else {
            return Ok(true);
        };
        let provider = agent.spec.provider.clone();
        let stored = agent.links.tool_limit.clone();
        let launched = agent.launched_tools.clone();
        let handle = &binding.handle;
        let mut profile = Profile::load(&self.profile_dir, handle)
            .map_err(|error| format!("@{handle} takes no turn: {error}"))?;
        if profile.provider() != provider {
            return Err(format!(
                "@{handle} now runs on {}, but this session started on {provider}: close it and \
                 mention @{handle} again for a new session on {}",
                profile.provider(),
                profile.provider()
            ));
        }
        if let Some(limit) = &stored {
            profile.keep_within(limit);
        }
        let same_policy = match self.codex_pet_spec(pane)? {
            Some((spec, cap)) => {
                let now = agent::codex_meet(agent::codex_launch_policy(&spec), cap);
                self.agent_mut(pane)?.codex_opened_with() == Some((now, spec.project_settings))
            }
            None => true,
        };
        Ok(same_policy && launched.as_ref() == Some(&profile.tools().map(<[_]>::to_vec)))
    }

    /// The approval policy and sandbox a Codex pet of `thread` may run with.
    /// Every start and every turn of a pet takes them from here, so no path
    /// runs one above its thread: its preset's mode, never above what the
    /// thread runs with. That is the thread's process as it opened, when it
    /// has one, and never above its mode with its folder trust read again.
    /// An error: the thread is closed, and a pet takes no turn without it.
    pub(super) fn codex_pet_cap(
        &mut self,
        preset: &str,
        thread: &str,
        handle: &str,
    ) -> Result<agent::CodexPolicy, String> {
        use super::delegation::{PermissionLevel, express};
        let host = self
            .thread_pane(thread)
            .and_then(|pane| self.panes.get(&pane)?.agent.as_deref())
            .ok_or_else(|| {
                format!("@{handle}'s thread is closed: it takes no turn until the thread is back")
            })?;
        let live = host.codex_opened_with().map(|(pair, _)| pair);
        let mut spec = host.spec.clone();
        self.decide_folder_trust(&mut spec);
        let fresh = if spec.provider == "codex" {
            agent::codex_launch_policy(&spec)
        } else {
            agent::codex_policy(express("codex", PermissionLevel::of(&spec)))
        };
        let cap = live.map_or(fresh, |live| agent::codex_meet(live, fresh));
        let own = self
            .cfg
            .preset(preset)
            .filter(|p| p.agent.as_deref() == Some("codex"))
            .and_then(|p| p.permission_mode.as_deref())
            .unwrap_or("default");
        Ok(agent::codex_meet(agent::codex_policy(own), cap))
    }

    /// What Codex pet `pane` must run with now: its spec, folder trust read
    /// again, in the mode that shows `codex_pet_cap`, and that ceiling. None:
    /// no Codex pet.
    fn codex_pet_spec(
        &mut self,
        pane: PaneId,
    ) -> Result<Option<(AgentSpec, agent::CodexPolicy)>, String> {
        let agent = self.agent_mut(pane)?;
        let Some(binding) = agent.profile.clone() else {
            return Ok(None);
        };
        if agent.spec.provider != "codex" {
            return Ok(None);
        }
        let mut spec = agent.spec.clone();
        let preset = agent.preset.clone();
        let cap = self.codex_pet_cap(&preset, &binding.thread, &binding.handle)?;
        spec.permission_mode = agent::codex_mode_of(cap).into();
        self.decide_folder_trust(&mut spec);
        Ok(Some((spec, cap)))
    }

    /// Whether `pane` is a Codex pet.
    pub(super) fn codex_pet(&self, pane: PaneId) -> bool {
        self.panes
            .get(&pane)
            .and_then(|p| p.agent.as_deref())
            .is_some_and(|a| a.profile.is_some() && a.spec.provider == "codex")
    }

    /// Start the agent again if its process is gone, resuming its session.
    pub(super) fn ensure_running(&mut self, pane: PaneId) -> Result<(), String> {
        self.active_agent_mut(pane)?;
        // A running profile session takes a turn only while its profile
        // still gives what its process started with: a narrowed one
        // restarts with the new limits first.
        if self.agent_mut(pane)?.running() && !self.profile_holds(pane)? {
            self.agent_mut(pane)?.kill();
        }
        if self.agent_mut(pane)?.running() {
            return Ok(());
        }
        // A Codex pet starts with what it may run with now.
        let pet = self
            .codex_pet_spec(pane)?
            .map(|(spec, cap)| (spec.permission_mode, cap));
        let p = &self.panes[&pane];
        let agent = p.agent.as_deref().unwrap();
        let mut env = self.agent_env(
            pane,
            p.parent,
            (agent.profile.is_none() && !agent.links.watcher_managed).then_some(&p.token),
        );
        let events = self.events.clone();
        let mut spec = agent.spec.clone();
        let binding = agent.profile.clone();
        let preset_name = agent.preset.clone();
        self.decide_folder_trust(&mut spec);
        if let Some((mode, _)) = &pet {
            spec.permission_mode.clone_from(mode);
        }
        let (allocation, warning) = self.worktree_environment(spec.cwd.as_deref(), &mut env);
        // A restart keeps the pane's preview path, so a dev server's base still holds.
        let preview = match self.panes.get(&pane).and_then(|p| p.preview.clone()) {
            Some(cap) => cap,
            None => super::ports::new_cap(&mut Vec::new())?,
        };
        super::ports::push_env(&mut env, &preview);
        // A profile is read again at every start, so an edit applies, and one
        // that is gone or broken stops the session from starting.
        let mut held_back = false;
        let profile = match binding {
            Some(binding) => {
                let mut profile = Profile::load(&self.profile_dir, &binding.handle)?;
                let limit = self.panes[&pane].agent.as_deref().unwrap();
                // A session never resumes on another provider: its history,
                // limits and session id are the first one's.
                if profile.provider() != limit.spec.provider {
                    return Err(format!(
                        "@{} now runs on {}, but this session started on {}: close it and \
                         mention @{} again for a new session on {}",
                        binding.handle,
                        profile.provider(),
                        limit.spec.provider,
                        binding.handle,
                        profile.provider()
                    ));
                }
                if limit.session_id.is_some() && !limit.links.tool_limit_known {
                    return Err(format!(
                        "the tools this @{} session started with are not recorded; \
                         mention the profile in a new thread",
                        binding.handle
                    ));
                }
                if let Some(limit) = &limit.links.tool_limit {
                    held_back = profile.keep_within(limit);
                }
                // Checked before the narrowed list is saved: one the provider
                // can't run must not replace the one that started.
                profile.check_launch(&binding.handle)?;
                if !limit.links.tool_limit_known
                    || limit.links.tool_limit.as_deref() != profile.tools()
                {
                    let mut links = limit.links.clone();
                    links.tool_limit = profile.tools().map(<[_]>::to_vec);
                    links.tool_limit_known = true;
                    let encoded =
                        serde_json::to_string(&links).map_err(|error| error.to_string())?;
                    if !self
                        .store
                        .as_mut()
                        .is_some_and(|store| store.set_links(&limit.id, &encoded))
                    {
                        return Err("could not save the profile's tool limit".into());
                    }
                    self.agent_mut(pane)?.links = links;
                }
                let preset_model = self.cfg.preset(&preset_name).and_then(|p| p.model.clone());
                Some((profile, binding, preset_model))
            }
            None => None,
        };
        let runtime = self.prompt_dir();
        let mcp = self.mcp_launch(self.panes[&pane].agent.as_deref().unwrap())?;
        let scratch = self.scratch_for(&self.panes[&pane].agent.as_deref().unwrap().id);
        let provider = spec.provider.clone();
        let profile_meta = profile.as_ref().map(|(profile, binding, _)| {
            let mut meta = profile.meta(&self.profile_dir, binding);
            meta.provider = Some(provider);
            meta
        });
        let agent = self.agent_mut(pane)?;
        agent.spec.project_settings = spec.project_settings;
        agent.spec.chat_folder = spec.chat_folder;
        agent.codex_cap = pet.as_ref().map(|(_, cap)| *cap);
        if let Some((mode, _)) = pet {
            agent.spec.permission_mode = mode;
        }
        agent.mcp = mcp;
        (agent.scratch, agent.scratch_max) = scratch;
        if let Some((profile, _, preset_model)) = &profile {
            let mut spec = agent.spec.clone();
            spec.model = profile.model.clone().or_else(|| preset_model.clone());
            spec.validate()?;
            agent.spec = spec;
            agent.profile_meta = profile_meta;
        }
        let resumed = agent.session_id.clone();
        agent.relaunch = false;
        agent.room = None;
        agent.start_with_profile(
            pane,
            &env,
            events,
            profile.as_ref().map(|(p, ..)| (p, runtime.as_path())),
        )?;
        let session = self.panes.get_mut(&pane).unwrap();
        session.worktree_env = allocation;
        session.preview = Some(preview);
        let text = match resumed {
            Some(session) => format!("restarted, resuming session {session}"),
            None => "restarted".into(),
        };
        let mut events = vec![json!({"kind": "notice", "level": "info", "text": text})];
        events.extend(warning.map(Self::warn_notice));
        if held_back {
            events.push(Self::warn_notice(
                "this session keeps the tool limit it previously ran with; \
                 mention the profile in a new thread for its new tools"
                    .into(),
            ));
        }
        self.agent_emit(pane, events);
        Ok(())
    }

    fn warn_notice(text: String) -> Value {
        json!({"kind": "notice", "level": "warn", "text": text})
    }

    /// Profiles and Claude in Auto or Bypass take prompts from outside panes.
    pub(super) fn check_in_pane_prompt(&self, pane: PaneId) -> Result<(), String> {
        let Some(agent) = self.panes.get(&pane).and_then(|p| p.agent.as_deref()) else {
            return Ok(());
        };
        if agent.profile.is_some() {
            return Err(format!(
                "pane {pane} is a profile session: only a client outside perch's panes may prompt it"
            ));
        }
        let spec = &agent.spec;
        if spec.provider == "codex"
            || !agent::ELEVATED_MODES.contains(&spec.permission_mode.as_str())
        {
            return Ok(());
        }
        Err(format!(
            "pane {pane} runs in {}: only a client outside perch's panes may prompt it",
            agent::mode_label(&spec.provider, &spec.permission_mode)
        ))
    }

    /// A prompt from anywhere but a room. It stops the room's agents from
    /// handing over to each other until the user speaks again (#36).
    pub fn agent_prompt(&mut self, pane: PaneId, text: &str) -> Result<(), String> {
        self.room_stop(pane);
        self.send_agent_prompt(pane, text, None, None, false, Extra::default())
    }

    /// `perch send` from a shell outside every pane: the user's words, so
    /// the room replies the agent has not seen go along (#161), but nothing
    /// else changes from `agent_prompt`.
    pub(super) fn outside_agent_prompt(&mut self, pane: PaneId, text: &str) -> Result<(), String> {
        self.room_stop(pane);
        self.send_agent_prompt(pane, text, None, None, true, Extra::default())
    }

    pub(super) fn user_agent_prompt(&mut self, pane: PaneId, text: &str) -> Result<(), String> {
        self.user_agent_prompt_with_title(pane, text, text)
    }

    pub(super) fn user_agent_prompt_with_title(
        &mut self,
        pane: PaneId,
        prompt: &str,
        title_input: &str,
    ) -> Result<(), String> {
        self.room_stop(pane);
        self.send_agent_prompt(
            pane,
            prompt,
            Some(true),
            Some(title_input),
            true,
            Extra::default(),
        )
    }

    /// A handoff brief a person sends on: it gets the folder's memory, but an
    /// agent wrote it, so nothing in it is saved.
    pub(super) fn brief_agent_prompt(&mut self, pane: PaneId, text: &str) -> Result<(), String> {
        self.room_stop(pane);
        self.send_agent_prompt(pane, text, Some(false), None, false, Extra::default())
    }

    /// Start or add to a turn, leaving the room as it is.
    pub(super) fn send_prompt(&mut self, pane: PaneId, text: &str) -> Result<(), String> {
        self.send_agent_prompt(pane, text, None, None, false, Extra::default())
    }

    /// `send_prompt` for a prompt a room wrapped in marks and notes: the
    /// agent reads `text`, the thread shows `shown` (`shown`, and `handover`
    /// for words another agent wrote) on its `user` event.
    pub(super) fn send_prompt_shown(
        &mut self,
        pane: PaneId,
        text: &str,
        shown: Map<String, Value>,
    ) -> Result<(), String> {
        let extra = Extra {
            images: Vec::new(),
            shown: Some(shown),
        };
        self.send_agent_prompt(pane, text, None, None, false, extra)
    }

    /// The first prompt of a new task with files (#181): they move from the
    /// staging folder into the agent's uploads folder, the prompt names their
    /// paths as the thread composer does, and images go along as images.
    pub(super) fn new_task_files(
        &mut self,
        pane: PaneId,
        device: Option<&str>,
        ids: &[String],
        text: Option<&str>,
    ) -> Result<(), NewTaskFail> {
        let folder = self
            .agent_folder(pane)
            .ok_or(NewTaskFail::Files("not an agent pane".into()))?;
        let dir = folder
            .dir
            .ok_or(NewTaskFail::Files("this agent has no folder".into()))?;
        let placed = self
            .staging
            .place(device, ids, &dir, &folder.agent)
            .map_err(NewTaskFail::Files)?;
        let words = text.unwrap_or("").trim_end();
        let note = std::iter::once("Attached files:".to_string())
            .chain(placed.iter().map(|p| format!("- {}", p.path.display())))
            .collect::<Vec<_>>()
            .join("\n");
        let prompt = match words.trim().is_empty() {
            true => note,
            false => format!("{words}\n\n{note}"),
        };
        let images = placed
            .into_iter()
            .filter_map(|p| {
                p.image.map(|mime| PromptImage {
                    path: p.path,
                    mime,
                    data: p.data.map(Arc::new),
                })
            })
            .collect();
        let title = if words.trim().is_empty() {
            prompt.as_str()
        } else {
            words
        };
        let title = title.to_owned();
        self.room_stop(pane);
        let extra = Extra {
            images,
            shown: None,
        };
        self.send_agent_prompt(pane, &prompt, Some(true), Some(&title), true, extra)
            .map_err(NewTaskFail::Prompt)
    }

    /// `person`: sent by a client outside panes; true when the words are theirs.
    /// `replies`: the user sent it, so unseen room replies go along (#161).
    pub(super) fn send_agent_prompt(
        &mut self,
        pane: PaneId,
        text: &str,
        person: Option<bool>,
        title_input: Option<&str>,
        replies: bool,
        extra: Extra,
    ) -> Result<(), String> {
        let Extra { images, shown } = extra;
        self.active_agent_mut(pane)?.queued_now = None;
        if text.trim().is_empty() {
            return Err("empty prompt".into());
        }
        self.brief_before_prompt(pane)?;
        // Codex holds no prompt of a pet's: one that can't go out as a turn
        // now (the pet works, or its thread is still opening) waits in
        // perch's queue, which sends it past the check of every turn once
        // the pet is free (`queue_next`), as this send would have gone.
        let pet = self.codex_pet(pane);
        if !(pet && self.agent_mut(pane)?.busy) {
            self.ensure_running(pane)?;
        }
        let agent = self.agent_mut(pane)?;
        if pet && (agent.busy || !agent.codex_ready()) {
            if !images.is_empty() {
                return Err("this pet is not free: send the files once it is".into());
            }
            // A prompt ends the park (#31), as it does going out directly.
            if agent.limit.take().is_some() {
                self.save_limit(pane);
            }
            let agent = self.agent_mut(pane)?;
            let id = agent.next_queued;
            let send = super::queue::QueuedSend {
                person,
                title: title_input.map(str::to_string),
                replies,
                shown,
                ..Default::default()
            };
            agent.queue_sends.insert(id, send);
            let queued = self.agent_queue(
                pane,
                crate::proto::QueueAction::Add,
                None,
                Some(text.to_string()),
                None,
            );
            let agent = self.agent_mut(pane)?;
            match &queued {
                Ok(()) => agent.queued_now = Some(id),
                Err(_) => drop(agent.queue_sends.remove(&id)),
            }
            return queued;
        }
        if self.agent_mut(pane)?.codex_fork.is_some() {
            return Err("wait for Codex to confirm the fork before sending a prompt".into());
        }
        let (context, folder) = if person.is_some() {
            self.memory_context(pane, text)
        } else {
            Default::default()
        };
        let agent = self.agent_mut(pane)?;
        let parked = agent.limit.is_some();
        // A side chat's first prompt carries its note (#234).
        let mut sent_context = match &agent.side_context {
            Some(side) => format!("{side}{context}"),
            None => context.clone(),
        };
        // Where its scratch folder is, once after each start (#113).
        let note = agent.scratch.is_some() && !agent.scratch_told && !text.starts_with('/');
        if note {
            sent_context.insert_str(0, super::scratch::PROMPT_NOTE);
        }
        let mut event = agent.prompt_with_images(text, &sent_context, replies, images)?;
        // The words a person reads, for the title too.
        let words = shown
            .as_ref()
            .and_then(|s| s.get("shown")?.as_str())
            .unwrap_or(text)
            .to_string();
        if let (Some(fields), Some(event)) = (shown, event.as_object_mut()) {
            event.extend(fields);
        }
        agent.side_context = None;
        agent.scratch_told |= note;
        if let Some(own_words) = person {
            self.memory_track(pane, folder, context, text, own_words);
        }
        if parked && let Some(store) = self.store.as_mut() {
            // A prompt ends the parking (#31).
            let id = &self.panes[&pane].agent.as_deref().unwrap().id;
            store.set_limit(id, None);
        }
        match title_input {
            Some(input) => self.start_thread_title(pane, input),
            None => self.first_words_title(pane, &words),
        }
        let p = self.panes.get_mut(&pane).unwrap();
        p.ring = None;
        p.state = AgentState::Working;
        p.working = true;
        self.agent_emit(pane, vec![event]);
        if self.is_home(pane) && person == Some(true) {
            self.home.directed(pane);
        }
        self.publish_state();
        Ok(())
    }

    pub fn agent_interrupt(&mut self, pane: PaneId) -> Result<(), String> {
        self.room_stop(pane);
        if self.active_agent_mut(pane)?.codex_pet_starting() {
            // Stopped while it starts: the process goes, its prompt stays queued.
            self.pet_start_failed(pane, "Stopped while Codex started.");
            return Ok(());
        }
        let agent = self.active_agent_mut(pane)?;
        agent.interrupt()?;
        let lost: Vec<Value> = agent
            .acp_take_lost()
            .into_iter()
            .map(|key| json!({"kind": "decision", "request_id": key, "behavior": "lost"}))
            .collect();
        if !lost.is_empty() {
            self.agent_emit(pane, lost);
        }
        // A stop also holds the queue: the next prompt waits for the user (#80).
        self.queue_hold(pane);
        self.brief_stopped(pane);
        Ok(())
    }

    /// Answer a request as a client that showed its whole input (tests).
    #[cfg(test)]
    pub fn agent_answer(
        &mut self,
        pane: PaneId,
        request_id: &str,
        tool_use_id: Option<&str>,
        decision: AgentDecision,
        suggestion: Option<usize>,
        message: Option<&str>,
    ) -> Result<(), String> {
        self.answer_request(
            pane,
            request_id,
            tool_use_id,
            decision,
            suggestion,
            message,
            true,
        )
    }

    /// Answer an open permission request. The caller checked the scope and
    /// that the client runs outside every pane. `full_view`: the client showed
    /// the whole input.
    #[allow(clippy::too_many_arguments)]
    pub fn answer_request(
        &mut self,
        pane: PaneId,
        request_id: &str,
        tool_use_id: Option<&str>,
        decision: AgentDecision,
        suggestion: Option<usize>,
        message: Option<&str>,
        full_view: bool,
    ) -> Result<(), String> {
        let agent = self.agent_mut(pane)?;
        let event = agent.answer(
            request_id,
            tool_use_id,
            decision,
            suggestion,
            message,
            full_view,
        )?;
        self.finish_answer(pane, event);
        Ok(())
    }

    pub(super) fn answer_question(
        &mut self,
        pane: PaneId,
        agent_id: &str,
        request_id: &str,
        event: u64,
        selections: Option<&[Vec<usize>]>,
        other: &[Option<String>],
    ) -> Result<(), String> {
        let agent = self.agent_mut(pane)?;
        if agent.id != agent_id {
            return Err("the thread changed before the question was answered".into());
        }
        let decision = agent.answer_question(request_id, event, selections, other)?;
        self.finish_answer(pane, decision);
        Ok(())
    }

    fn finish_answer(&mut self, pane: PaneId, event: Value) {
        let agent = self.panes[&pane].agent.as_ref().unwrap();
        let next = agent.pending.first().map(pending_attention);
        self.agent_emit(pane, vec![event]);
        let p = self.panes.get_mut(&pane).unwrap();
        match next {
            Some(message) => p.set_ring(RingKind::Attention, message),
            None => {
                p.ring = None;
                p.state = AgentState::Working;
                p.working = true;
            }
        }
        self.publish_state();
    }

    /// `/allow [n]`, `/deny [n] [reason]` and `/always [n] N` typed in the
    /// terminal view answer open request number `n` (printed with each
    /// request); `n` may be left out only while exactly one request is open.
    /// `/trust` trusts the agent's folder. Anything else is a prompt.
    fn typed_answer(
        &mut self,
        pane: PaneId,
        text: &str,
        outside: bool,
    ) -> Option<Result<(), String>> {
        let text = text.trim();
        if text == "/trust" {
            if !outside {
                return Some(Err(super::state::IN_PANE.into()));
            }
            return Some(self.trust_folder(pane));
        }
        if text == "/resume" {
            if !outside {
                return Some(Err(super::state::IN_PANE.into()));
            }
            return Some(self.agent_resume(pane, false));
        }
        let (word, rest) = text.split_once(' ').unwrap_or((text, ""));
        if word == "/handoff" {
            if !outside {
                return Some(Err(super::state::IN_PANE.into()));
            }
            return Some(self.agent_handoff(pane, rest.trim(), false));
        }
        let decision = match word {
            "/allow" => AgentDecision::Allow,
            "/deny" => AgentDecision::Deny,
            "/always" => AgentDecision::Always,
            _ => return None,
        };
        if !outside {
            return Some(Err(super::state::IN_PANE.into()));
        }
        let open: Vec<(u64, String)> = self
            .agent_mut(pane)
            .ok()?
            .pending
            .iter()
            .map(|p| (p.meta.number, p.meta.request_id.clone()))
            .collect();
        Some(self.typed_decision(pane, decision, rest.trim(), &open))
    }

    fn typed_decision(
        &mut self,
        pane: PaneId,
        decision: AgentDecision,
        rest: &str,
        open: &[(u64, String)],
    ) -> Result<(), String> {
        if open.is_empty() {
            return Err("no open permission request".into());
        }
        let (first, after) = rest.split_once(' ').unwrap_or((rest, ""));
        let numbers: Vec<u64> = rest
            .split_whitespace()
            .map_while(|w| w.parse().ok())
            .collect();
        let only = || match open {
            [(_, request)] => Ok(request.clone()),
            _ => Err(format!(
                "{} requests are open: answer one by its number, e.g. /allow {}",
                open.len(),
                open[0].0
            )),
        };
        let by_number = |n: u64| {
            open.iter()
                .find(|(number, _)| *number == n)
                .map(|(_, request)| request.clone())
                .ok_or_else(|| format!("no open request number {n}"))
        };
        let (request, suggestion, message) = match decision {
            AgentDecision::Always => match numbers.as_slice() {
                [n] if rest.split_whitespace().count() == 1 => (only()?, Some(*n), None),
                [request, n] if rest.split_whitespace().count() == 2 => {
                    (by_number(*request)?, Some(*n), None)
                }
                _ => return Err("usage: /always [request] N (a numbered suggestion)".into()),
            },
            AgentDecision::Allow => match rest {
                "" => (only()?, None, None),
                _ => match first.parse::<u64>() {
                    Ok(n) if after.trim().is_empty() => (by_number(n)?, None, None),
                    _ => return Err("usage: /allow [request]".into()),
                },
            },
            AgentDecision::Deny => {
                let numbered = first
                    .parse::<u64>()
                    .ok()
                    .filter(|n| open.iter().any(|(number, _)| number == n));
                match numbered {
                    Some(n) => (by_number(n)?, None, Some(after.trim())),
                    None => (only()?, None, Some(rest)),
                }
            }
        };
        let suggestion = match suggestion {
            Some(0) => return Err("suggestions are numbered from 1".into()),
            Some(n) => Some(n as usize - 1),
            None => None,
        };
        // The terminal printed the whole input only when it was short enough.
        let full_view = self
            .agent_mut(pane)?
            .pending
            .iter()
            .find(|p| p.meta.request_id == request)
            .is_some_and(|p| agent::terminal_input(&p.input).is_some());
        self.answer_request(
            pane, &request, None, decision, suggestion, message, full_view,
        )
    }

    /// Keys typed into an agent pane from a terminal client.
    /// `outside`: the client runs outside every pane and may answer.
    pub(super) fn agent_typed(&mut self, pane: PaneId, bytes: &[u8], outside: bool) {
        if !outside && let Err(error) = self.check_in_pane_prompt(pane) {
            self.agent_emit(
                pane,
                vec![json!({"kind": "notice", "level": "error", "text": error})],
            );
            return;
        }
        let Ok(agent) = self.active_agent_mut(pane) else {
            return;
        };
        for typed in agent.editor.feed(bytes) {
            let result = match typed {
                Typed::Prompt(text) => match self.typed_answer(pane, &text, outside) {
                    Some(result) => result,
                    None => self.client_prompt(pane, &text, outside),
                },
                Typed::Interrupt => self.agent_interrupt(pane),
            };
            if let Err(error) = result {
                self.agent_emit(
                    pane,
                    vec![json!({"kind": "notice", "level": "error", "text": error})],
                );
            }
        }
        self.agent_emit(pane, Vec::new());
    }

    /// Number, keep and render events, then redraw the prompt line.
    pub(super) fn agent_emit(&mut self, pane: PaneId, events: Vec<Value>) {
        self.home_events(pane, &events);
        self.render_agent_events(pane, events, true);
    }

    fn render_agent_events(&mut self, pane: PaneId, events: Vec<Value>, save: bool) {
        let activity_ms = self.wall_ms();
        let Some(p) = self.panes.get_mut(&pane) else {
            return;
        };
        let cols = p.size.1;
        let Some(agent) = p.agent.as_deref_mut() else {
            return;
        };
        let mut screen = String::new();
        let mut rows: Vec<(u64, u64, String, Arc<str>)> = Vec::with_capacity(events.len());
        let mut opened: Vec<(String, u64)> = Vec::new();
        let mut closed: Vec<String> = Vec::new();
        let mut activity = false;
        for mut event in events {
            let id = agent.last_id + 1;
            let ts = if save {
                now_ms()
            } else {
                event["ts"].as_u64().unwrap_or(activity_ms)
            };
            if save && let Some(object) = event.as_object_mut() {
                object.insert("id".into(), id.into());
                object.insert("ts".into(), ts.into());
                // Which provider produced it: a thread can move between them.
                object
                    .entry("provider")
                    .or_insert_with(|| agent.spec.provider.clone().into());
                if let Some(model) = agent.model.as_ref().or(agent.spec.model.as_ref()) {
                    object
                        .entry("model")
                        .or_insert_with(|| model.clone().into());
                }
            }
            if event["kind"] == "limit"
                && let Some(limit) = agent.limit.as_mut()
            {
                limit.event = id;
            }
            if event["kind"] == "compaction"
                && let Some(compaction) = agent.meters.compaction.as_mut()
            {
                compaction.event = id;
            }
            if event["kind"] == "brief"
                && event["state"] == "ready"
                && let Some(agent::Brief {
                    phase: agent::BriefPhase::Ready { event, .. },
                    ..
                }) = agent.brief.as_mut()
            {
                *event = id;
            }
            // The reply `perch read --reply` and the MCP `read_agent` print:
            // the last turn's final text, none while a turn runs or after one
            // that failed or stopped. A steer stays in the running turn, and
            // a handoff brief is not an answer.
            let brief = agent.brief_writing();
            match event["kind"].as_str() {
                Some("user" | "room_user" | "delegate_prompt")
                    if event["steer"] != true && !brief =>
                {
                    agent.links.changed_lines = None;
                    agent.links.finished_ms = None;
                    agent.turn_text = None;
                    p.reply = None;
                }
                Some("text") => {
                    if let Some(text) = event["text"].as_str().filter(|t| !t.trim().is_empty()) {
                        agent.turn_text = Some(text.to_string());
                    }
                }
                Some("turn_end") => {
                    if event["fork_history"] != true {
                        agent.links.finished_ms = Some(ts);
                    }
                    agent.meters.end_turn(ts);
                    activity = true;
                    let text = agent.turn_text.take();
                    if !brief {
                        let finished = event["is_error"] != true
                            && matches!(
                                event["subtype"].as_str(),
                                Some("success" | "completed" | "end_turn")
                            );
                        let own = event["text"].as_str().filter(|t| !t.trim().is_empty());
                        // A fork's copied turns are not its own answers.
                        let copied = event["fork_history"] == true;
                        p.reply = own
                            .map(String::from)
                            .or(text)
                            .filter(|_| finished && !copied);
                    }
                }
                _ => {}
            }
            activity |= event["kind"] == "user" || event["kind"] == "room_user";
            let request = event["request_id"].as_str().unwrap_or("").to_string();
            if event["kind"] == "permission"
                && let Some(pending) = agent
                    .pending
                    .iter_mut()
                    .find(|p| p.meta.request_id == request)
            {
                pending.meta.event = id;
                opened.push((request, id));
            } else if event["kind"] == "decision" {
                closed.push(request);
            }
            let json: Arc<str> = event.to_string().into();
            let kind = event["kind"].as_str().unwrap_or("").to_string();
            rows.push((id, ts, kind, json.clone()));
            agent.remember(id, json);
            let text = agent::render(&event);
            if !text.is_empty() {
                screen.push_str("\r\x1b[2K");
                screen.push_str(&text);
                screen.push_str("\r\n");
            }
        }
        // A turn runs exactly while the agent is busy: this also starts the
        // next queued one and ends one whose process was stopped.
        if agent.busy {
            agent.meters.begin_turn(now_ms());
        } else {
            agent.meters.end_turn(now_ms());
        }
        screen.push_str(&agent.editor.line(cols));
        if save && let Some(store) = self.store.as_mut() {
            let rows: Vec<store::Row> = rows
                .iter()
                .map(|(id, ts, kind, body)| store::Row {
                    id: *id,
                    ts: *ts,
                    kind,
                    body,
                })
                .collect();
            let opened: Vec<(&str, u64)> = opened.iter().map(|(r, e)| (r.as_str(), *e)).collect();
            let closed: Vec<&str> = closed.iter().map(String::as_str).collect();
            store.append(&agent.id, &rows, &opened, &closed);
        }
        if activity {
            agent.links.last_activity_ms = Some(activity_ms);
            self.save_links(pane);
        }
        self.save_meters(pane);
        self.output(pane, screen.into_bytes());
    }

    /// Write the agent's meters to the store when they changed.
    pub(super) fn save_meters(&mut self, pane: PaneId) {
        let Some(agent) = self
            .panes
            .get_mut(&pane)
            .and_then(|p| p.agent.as_deref_mut())
        else {
            return;
        };
        if agent.plan != agent.saved_plan {
            agent.saved_plan = agent.plan.clone();
            if let Some(store) = self.store.as_mut() {
                let json = agent
                    .plan
                    .as_ref()
                    .and_then(|plan| serde_json::to_string(plan).ok());
                store.set_plan(&agent.id, json.as_deref());
            }
        }
        if agent.meters == agent.saved_meters {
            return;
        }
        agent.saved_meters = agent.meters.clone();
        if let Some(store) = self.store.as_mut()
            && let Ok(json) = serde_json::to_string(&agent.meters)
        {
            store.set_meters(&agent.id, &json);
        }
    }

    /// A line from the agent process.
    pub fn agent_line(&mut self, pane: PaneId, generation: u64, line: Line) {
        let Ok(agent) = self.agent_mut(pane) else {
            return;
        };
        if agent.generation != generation {
            return;
        }
        agent.line_handled();
        if let Line::Json(message) = &line
            && agent.profile.is_some()
            && !agent.profile_session_matches(message)
        {
            agent.kill();
            agent.generation += 1;
            let generation = agent.generation;
            self.agent_emit(
                pane,
                vec![json!({
                    "kind": "notice", "level": "error",
                    "text": "Claude reported a different or missing profile session ID.",
                })],
            );
            self.agent_exited(pane, generation);
            return;
        }
        let before = (agent.busy, agent.pending.len(), agent.session_id.clone());
        let was_ready = agent.codex_ready();
        let had_models = agent.reported_models.is_some();
        let queued = agent.queue.len();
        let meters = agent.meters.clone();
        let plan = agent.plan.clone();
        let subagents = agent.subagents.list();
        let mut events = match line {
            Line::Json(message) => {
                let mut events = agent.ingest(message);
                agent.meters.sanitize();
                events.extend(agent.brief_turn(&events));
                events
            }
            Line::Invalid => Vec::new(),
            Line::Oversize => {
                let mut events = vec![json!({
                    "kind": "notice",
                    "level": "warn",
                    "text": format!("dropped an agent message over {} bytes", agent::MAX_LINE),
                })];
                // The dropped line may be the fork's reply; nothing else comes.
                if agent.codex_fork.is_some() {
                    agent.codex_abort(
                        "Codex could not confirm the fork; no prompt was sent.",
                        &mut events,
                    );
                }
                events
            }
        };
        // A pet's start failed: one way out (`pet_start_failed`).
        let failed = events
            .iter()
            .find(|e| e["kind"] == agent::PET_START_FAILED)
            .map(|e| e["why"].as_str().unwrap_or_default().to_string());
        if let Some(why) = failed {
            events.retain(|e| e["kind"] != agent::PET_START_FAILED);
            self.agent_emit(pane, events);
            self.pet_start_failed(pane, &why);
            return;
        }
        // The provider's models (#174), kept for pickers after the pane goes.
        let reported = match &agent.reported_models {
            Some(models) if !had_models && !agent.preset.is_empty() => {
                Some((agent.preset.clone(), models.clone()))
            }
            _ => None,
        };
        let new_fork =
            agent.codex_fork.is_some() && before.2.is_none() && agent.session_id.is_some();
        let mut replacement = None;
        if new_fork {
            let id = agent.id.clone();
            let session = agent.session_id.clone().unwrap();
            let saved = self
                .store
                .as_mut()
                .is_some_and(|store| store.finish_codex_fork(&id, &session));
            let agent = self.agent_mut(pane).unwrap();
            agent.codex_fork_saved(saved, &mut events);
            if saved {
                replacement = agent.fork_replacement.take();
            }
        }
        if let Some((preset, models)) = reported {
            // Kept so a fresh home composer names the default after a
            // restart; written only when the list changed.
            if self.model_reports.get(&preset) != Some(&models) {
                if let (Some(store), Ok(body)) =
                    (self.store.as_mut(), serde_json::to_string(&models))
                {
                    store.save_model_report(&preset, &body);
                }
                self.model_reports.insert(preset, models);
            }
        }
        let agent = self.agent_mut(pane).unwrap();
        let after = (agent.busy, agent.pending.len(), agent.session_id.clone());
        let session =
            (!new_fork && before.2 != after.2).then(|| (agent.id.clone(), after.2.clone()));
        // A new todo list (#46) goes out and to the store like the meters.
        let metered = agent.meters != meters || agent.plan != plan;
        // Sub-agents (#121) go out with the next refresh: an agent starting
        // them line after line costs no state broadcast for each.
        let listed = agent.subagents.list() != subagents;
        if events.is_empty() && before == after {
            // Only the numbers moved: nothing to record or draw. They go out
            // with the next refresh, so a flood of usage lines costs no
            // state broadcast or store write per line.
            self.meters_dirty |= metered || listed;
            self.usage_take(pane);
            return;
        }
        if let (Some((agent, session)), Some(store)) = (session, self.store.as_mut()) {
            store.set_session(&agent, session.as_deref());
        }
        self.agent_emit(pane, events.clone());
        self.memory_finished(pane, &events);
        self.meters_dirty |= listed;
        self.agent_state(pane, &events, before != after || metered);
        if let Some(text) = replacement
            && let Err(error) = self.user_agent_prompt(pane, &text)
        {
            self.agent_emit(
                pane,
                vec![json!({"kind": "notice", "level": "error", "text": error})],
            );
        }
        self.room_turn(pane, &events);
        self.delegate_observe(pane, &events);
        if events.iter().any(|e| e["kind"] == "limit") {
            self.auto_fallback(pane);
            // Not handed over: parked until the limit resets (#31).
            if self.agent_mut(pane).is_ok_and(|a| a.limit.is_some()) {
                self.park(pane);
            }
        }
        self.run_observe(pane, &events);
        self.watch_observe(pane, &events);
        self.pr_observe(pane, &events);
        self.relaunch_when_idle(pane);
        self.brief_when_idle(pane);
        if queued != self.agent_mut(pane).map_or(0, |a| a.queue.len()) {
            // A refused steer came back to the queue.
            self.queue_saved(pane);
        }
        if events
            .iter()
            .any(|e| e["kind"] == "turn_end" && (e["is_error"] == true || e["stopped"] == true))
        {
            // A failing turn holds the queue: the rest would fail the same way.
            // A stopped one does too: the next prompt waits for the user (#80).
            self.queue_hold(pane);
        } else if events.iter().any(|e| e["kind"] == "turn_end")
            || (!was_ready && self.agent_mut(pane).is_ok_and(|a| a.codex_ready()))
        {
            // A Codex pet's queued prompt waited for its thread to open, too.
            self.queue_next(pane);
        }
        // After the queue: a person's prompts go before a helper wake (#240).
        self.helpers_due(pane);
        // Last: a used reset resumes parked agents, this one among them.
        self.usage_take(pane);
    }

    /// Restart an agent that left Bypass mid-turn or switched models once
    /// that turn and its background tasks are over.
    fn relaunch_when_idle(&mut self, pane: PaneId) {
        let Ok(agent) = self.agent_mut(pane) else {
            return;
        };
        if !agent.relaunch || !agent.can_restart() || !agent.running() {
            return;
        }
        agent.kill();
        if let Err(error) = self.ensure_running(pane) {
            self.agent_emit(
                pane,
                vec![json!({"kind": "notice", "level": "error", "text": error})],
            );
        }
        self.publish_state();
    }

    /// Map agent events onto the pane's state and rings, like hooks do for
    /// terminal panes.
    pub(super) fn agent_state(&mut self, pane: PaneId, events: &[Value], mut changed: bool) {
        let Some(p) = self.panes.get_mut(&pane) else {
            return;
        };
        let agent = p.agent.as_deref().unwrap();
        let mut ring = None;
        let mut failed = false;
        let mut stopped = false;
        if let Some(limit) = events.iter().find(|e| e["kind"] == "limit") {
            let provider = limit["provider"].as_str().unwrap_or("the agent");
            ring = Some((
                RingKind::Attention,
                format!(
                    "{} hit its usage limit: continue on another provider?",
                    super::handoff::provider_name(provider)
                ),
            ));
        } else if let Some(first) = agent.pending.first() {
            if events.iter().any(|e| e["kind"] == "permission") {
                ring = Some((RingKind::Attention, pending_attention(first)));
            } else if events.iter().any(lost_request) {
                p.set_ring(RingKind::Attention, pending_attention(first));
                changed = true;
            }
        } else if let Some(brief) = events.iter().find(|e| e["kind"] == "brief") {
            if brief["reason"] == "stopped" {
                stopped = true;
            } else {
                ring = Some(match brief["state"].as_str() {
                    Some("ready") => (RingKind::Done, "handoff brief ready".into()),
                    _ => (
                        RingKind::Attention,
                        format!(
                            "no handoff brief: {}",
                            brief["reason"].as_str().unwrap_or("failed")
                        ),
                    ),
                });
            }
        } else if let Some(end) = events.iter().rev().find(|e| e["kind"] == "turn_end") {
            let text = end["text"].as_str().unwrap_or("").trim();
            let text = agent::clip(text.lines().last().unwrap_or(""), 200);
            if end["is_error"] == true {
                ring = Some((RingKind::Attention, format!("turn failed: {text}")));
                failed = true;
            } else if end["stopped"] == true {
                stopped = true;
            } else {
                ring = Some((
                    RingKind::Done,
                    if text.is_empty() { "done".into() } else { text },
                ));
            }
        } else if agent.busy && p.state != AgentState::Working {
            if events.iter().any(lost_request) {
                p.ring = None;
            }
            p.state = AgentState::Working;
            p.working = true;
            changed = true;
        }
        if stopped {
            p.set_stopped();
            changed = true;
        }
        if let Some((kind, message)) = &ring {
            if failed {
                p.set_failed(message.clone());
            } else {
                p.set_ring(*kind, message.clone());
            }
            changed = true;
        }
        if changed {
            self.publish_state();
        }
        if ring.is_some() {
            self.fire(pane);
        }
    }

    /// The agent process ended. Open requests can't be answered any more.
    pub fn agent_exited(&mut self, pane: PaneId, generation: u64) {
        let Ok(agent) = self.agent_mut(pane) else {
            return;
        };
        if agent.generation != generation {
            return;
        }
        agent.memory.drop_candidate();
        agent.room = None;
        agent.fork_replacement = None;
        let starting = agent.codex_pet_starting();
        let (code, stderr) = agent.reap();
        let mut events: Vec<Value> = agent
            .pending
            .drain(..)
            .map(|p| json!({"kind": "decision", "request_id": p.meta.request_id, "behavior": "lost"}))
            .collect();
        let mut text = match code {
            Some(code) => format!("{} exited with {code}", agent.spec.provider),
            None => format!("{} was stopped", agent.spec.provider),
        };
        if code != Some(0) && !stderr.is_empty() {
            text.push_str(": ");
            text.push_str(&stderr);
        }
        if starting {
            // It ended before its thread opened.
            self.agent_emit(pane, events);
            self.pet_start_failed(pane, &format!("{text}."));
            self.brief_failed(pane, "the agent stopped");
            return;
        }
        text.push_str(". The next prompt starts it again.");
        events.push(json!({"kind": "notice", "level": "warn", "text": text}));
        self.agent_emit(pane, events);
        self.brief_failed(pane, "the agent stopped");
        let p = self.panes.get_mut(&pane).unwrap();
        p.working = false;
        p.state = AgentState::Exited;
        if code != Some(0) {
            p.set_failed("agent exited".into());
            p.state = AgentState::Exited;
        }
        self.publish_state();
        if code != Some(0) {
            self.fire(pane);
        }
    }

    /// Delete the history of one agent pane (`Some`) or of every agent: the
    /// store's events, the memory tail and the pane's screen. Open agents stay
    /// open and their ids go on; subscribers start over.
    pub fn agents_purge(&mut self, pane: Option<PaneId>) -> Result<Value, String> {
        let panes: Vec<PaneId> = match pane {
            Some(pane) => {
                self.agent_mut(pane)?;
                vec![pane]
            }
            None => self
                .panes
                .iter()
                .filter(|(_, p)| p.agent.is_some())
                .map(|(&id, _)| id)
                .collect(),
        };
        let mut deleted = 0;
        if let Some(store) = self.store.as_mut() {
            match pane {
                Some(pane) => {
                    let id = self.panes[&pane].agent.as_ref().unwrap().id.clone();
                    deleted = store.purge(Some(&id))?;
                }
                None => deleted = store.purge(None)?,
            }
        }
        // Run summaries are agent output too (#26).
        match pane {
            Some(pane) => {
                let id = self.panes[&pane].agent.as_ref().unwrap().id.clone();
                self.runs_forget(Some(&[id]));
            }
            None => self.runs_forget(None),
        }
        let purged: Option<Vec<String>> =
            pane.map(|pane| vec![self.panes[&pane].agent.as_ref().unwrap().id.clone()]);
        self.watch_forget(purged.as_deref());
        self.proposals_forget_all(purged.as_deref());
        // Secret requests and answer files (#184).
        self.secrets_forget_all(purged.as_deref());
        // Scratch files are agent output too (#113).
        self.scratch_purge(&panes, pane.is_none());
        for &pane in &panes {
            self.agent_mut(pane)?.forget();
            // Clear the screen and its scrollback before the notice.
            self.output(pane, b"\x1b[H\x1b[2J\x1b[3J".to_vec());
            self.agent_emit(
                pane,
                vec![json!({"kind": "notice", "level": "info", "text": "History purged."})],
            );
            for client in self.clients.values_mut() {
                client.agent_reset(pane);
            }
        }
        self.publish_state();
        Ok(json!({"ok": true, "panes": panes, "deleted_events": deleted}))
    }

    pub fn agent_subscribe(&mut self, client: ClientId, cursors: Vec<AgentCursor>) {
        let now = Instant::now();
        let mut refused = Vec::new();
        for cursor in cursors {
            let Some(agent) = self.panes.get(&cursor.id).and_then(|p| p.agent.as_deref()) else {
                continue;
            };
            let resume = cursor.after.filter(|&after| {
                cursor.agent.as_deref() == Some(agent.id.as_str()) && after <= agent.last_id
            });
            let (sent, reset) = match resume {
                Some(after) => (after, false),
                None => (0, true),
            };
            // Starting over, or from before what memory holds, replays history
            // (from the store): limited per connection.
            let replay = reset || agent.in_memory(sent, 1).is_none();
            let Some(c) = self.clients.get_mut(&client) else {
                return;
            };
            if replay && !c.allow_replay(now) {
                refused.push(cursor.id);
                continue;
            }
            c.agent_subscribe(cursor.id, sent, reset);
        }
        if !refused.is_empty() {
            self.send_to(
                client,
                ServerMsg::AgentRefused {
                    panes: refused,
                    message: "too many agent subscriptions that replay history, try again in a \
                              few seconds"
                        .into(),
                },
            );
        }
    }

    pub fn agent_unsubscribe(&mut self, client: ClientId, panes: Vec<PaneId>) {
        if let Some(c) = self.clients.get_mut(&client) {
            for pane in panes {
                c.agent_unsubscribe(pane);
            }
        }
    }

    /// Events after `after`, at most one batch. `reset` when the client's
    /// cursor is older than what is kept and the batch starts over.
    fn agent_batch(&mut self, pane: PaneId, after: u64) -> Option<(Vec<Arc<str>>, u64, bool)> {
        let agent = self.panes.get(&pane)?.agent.as_deref()?;
        let (events, reset) = match agent.in_memory(after, BATCH_EVENTS) {
            Some(events) => (events, false),
            None => {
                // Older than memory: from the store, else start over.
                let stored = match self.store.as_mut() {
                    Some(store) => store.events_after(&agent.id, after, BATCH_EVENTS),
                    None => Vec::new(),
                };
                match stored.first() {
                    Some((first, _)) => {
                        let gap = *first != after + 1;
                        (stored, gap)
                    }
                    None => {
                        let oldest = agent.oldest_in_memory()?;
                        (agent.in_memory(oldest - 1, BATCH_EVENTS)?, true)
                    }
                }
            }
        };
        let mut bytes = 0;
        let mut out = Vec::new();
        let mut last = after;
        for (id, json) in events {
            bytes += json.len();
            if !out.is_empty() && bytes > BATCH_BYTES {
                break;
            }
            last = id;
            out.push(json);
        }
        Some((out, last, reset))
    }

    /// Queue the next batch of events for every client that is behind.
    pub(super) fn flush_agents(&mut self) {
        let ids: Vec<ClientId> = self.clients.keys().copied().collect();
        for client in ids {
            let behind = {
                let panes = &self.panes;
                self.clients[&client].agents_behind(|pane| {
                    panes
                        .get(&pane)
                        .and_then(|p| p.agent.as_deref())
                        .map_or(0, |a| a.last_id)
                })
            };
            for (pane, sent, reset) in behind {
                let Some(agent_id) = self
                    .panes
                    .get(&pane)
                    .and_then(|p| p.agent.as_deref())
                    .map(|a| a.id.clone())
                else {
                    continue;
                };
                let Some((events, last, gap)) =
                    self.agent_batch(pane, if reset { 0 } else { sent })
                else {
                    continue;
                };
                let events: Vec<Box<RawValue>> = events
                    .iter()
                    .filter_map(|json| RawValue::from_string(json.to_string()).ok())
                    .collect();
                let message = ServerMsg::AgentEvents {
                    pane,
                    agent: agent_id,
                    reset: reset || gap,
                    events,
                };
                let Ok(frame) = transport::encode_server(&message) else {
                    continue;
                };
                let c = self.clients.get_mut(&client).unwrap();
                c.agent_batch(pane, frame, last);
                c.dispatch();
            }
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use std::cell::RefCell;
    use std::os::unix::net::UnixStream;
    use std::path::Path;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{self, Receiver};
    use std::time::{Duration, Instant};

    use super::super::ServerEvent;
    use super::super::claude::ClaudeFiles;
    use super::super::client::{Client, Packet};
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    use crate::config::Config;
    use crate::proto::{Area, Command, Request};

    pub const FAKE: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/server/testdata/fake-claude.py"
    );
    pub const FAKE_CODEX: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/server/testdata/fake-codex.py"
    );

    pub const FAKE_ACP: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/server/testdata/fake-acp.py"
    );

    pub fn fake_acp_preset(log: &Path) -> Preset {
        Preset {
            name: "fake-acp".into(),
            command: vec![FAKE_ACP.into(), "acp".into()],
            agent: Some("acp".into()),
            acp_delegate_mode: Some("default".into()),
            permission_mode: Some("default".into()),
            env: [("FAKE_CLAUDE_LOG".to_string(), log.display().to_string())].into(),
            ..Preset::default()
        }
    }

    pub fn fake_codex_preset(log: &Path) -> Preset {
        Preset {
            name: "fake-codex".into(),
            command: vec![FAKE_CODEX.into()],
            agent: Some("codex".into()),
            permission_mode: Some("default".into()),
            env: [("FAKE_CLAUDE_LOG".to_string(), log.display().to_string())].into(),
            ..Preset::default()
        }
    }

    /// The default config without its real agents: whatever picks "the first
    /// preset of a provider" gets a fake, so no test reaches a model.
    fn fake_config(dir: &Path) -> Config {
        let mut cfg = Config::default();
        cfg.presets.retain(|p| p.agent.is_none());
        cfg.presets.push(fake_preset(&dir.join("fake.log")));
        cfg.presets.push(fake_codex_preset(&dir.join("fake.log")));
        // Tests that want generated titles turn them on.
        cfg.agents.auto_title = false;
        cfg
    }

    /// Every line the fake agents logged in `dir`. Whole lines only: a
    /// process may be in the middle of writing one.
    pub fn lines_at(dir: &Path) -> Vec<Value> {
        let text = std::fs::read_to_string(dir.join("fake.log")).unwrap_or_default();
        let whole = &text[..text.rfind('\n').map_or(0, |i| i + 1)];
        whole
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }

    /// What the fake agents logged in `dir` under `key`.
    pub fn log_at(dir: &Path, key: &str) -> Vec<Value> {
        lines_at(dir)
            .into_iter()
            .filter_map(|v| v.get(key).cloned())
            .collect()
    }

    pub struct Harness {
        pub server: Server,
        pub rx: Receiver<ServerEvent>,
        pub dir: PathBuf,
        clients: Vec<(UnixStream, Receiver<Packet>, Arc<AtomicBool>)>,
    }

    /// A fresh folder for one test, removed when the test's thread ends: pass
    /// or fail, and only after what the test owns (its server or daemon too)
    /// is gone. `PERCH_TEST_KEEP=1` keeps it. Call it on the test's thread.
    pub fn scratch(name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("perch-{name}-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        SCRATCHED.with_borrow_mut(|s| s.0.push(dir.clone()));
        dir
    }

    /// The scratch folders of one test thread.
    struct Scratched(Vec<PathBuf>);

    thread_local! {
        static SCRATCHED: RefCell<Scratched> = const { RefCell::new(Scratched(Vec::new())) };
    }

    impl Drop for Scratched {
        fn drop(&mut self) {
            if std::env::var_os("PERCH_TEST_KEEP").is_some() {
                return;
            }
            for dir in &self.0 {
                // A process the test just killed may still be writing here.
                let deadline = Instant::now() + Duration::from_secs(5);
                while let Err(error) = std::fs::remove_dir_all(dir) {
                    if error.kind() == std::io::ErrorKind::NotFound {
                        break;
                    }
                    if Instant::now() >= deadline {
                        eprintln!("could not remove {}: {error}", dir.display());
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
        }
    }

    #[test]
    fn a_scratch_folder_goes_with_its_test_even_when_it_fails() {
        let (tx, rx) = mpsc::channel();
        let test = std::thread::spawn(move || {
            let dir = scratch("cleanup");
            std::fs::create_dir(dir.join("nested")).unwrap();
            std::fs::write(dir.join("nested/file"), "x").unwrap();
            tx.send(dir).unwrap();
            // A failure, without the panic message.
            std::panic::resume_unwind(Box::new(()));
        });
        assert!(test.join().is_err());
        let dir = rx.recv().unwrap();
        assert_eq!(dir.exists(), std::env::var_os("PERCH_TEST_KEEP").is_some());
    }

    pub fn fake_preset(log: &Path) -> Preset {
        Preset {
            name: "fake-agent".into(),
            command: vec![FAKE.into()],
            agent: Some("claude".into()),
            permission_mode: Some("default".into()),
            env: [("FAKE_CLAUDE_LOG".to_string(), log.display().to_string())].into(),
            ..Preset::default()
        }
    }

    impl Harness {
        pub fn new(name: &str) -> Self {
            let dir = scratch(name);
            let (events, rx) = mpsc::sync_channel(1024);
            let cfg = fake_config(&dir);
            let server = Server::new(
                cfg,
                events,
                dir.join("test.sock"),
                "test".into(),
                ClaudeFiles {
                    settings: dir.join("settings.json"),
                    mcp: None,
                },
            );
            let mut h = Self {
                server,
                rx,
                dir,
                clients: Vec::new(),
            };
            h.trust_dir();
            h.server.profile_dir = h.dir.join("profiles");
            h.server.mode_defaults =
                super::super::mode_defaults::ModeDefaults::open(&h.dir, "test");
            // Outside the project folder, like the state folder is.
            h.server.scratch_root = scratch(&format!("{name}-state")).join("scratch/test");
            h
        }

        /// Most tests run agents in a trusted folder: their own dir.
        fn trust_dir(&mut self) {
            self.server.trust.trust(&self.dir).unwrap();
        }

        /// A harness whose server keeps agents in a store in its dir.
        pub fn with_store(name: &str) -> Self {
            let mut h = Self::new(name);
            h.open_store();
            h
        }

        fn open_store(&mut self) {
            let path = store::Store::path(&self.dir, "test");
            self.server
                .restore_agents(store::Store::open(&path).unwrap());
        }

        /// [`Self::with_store`] or [`Self::new`].
        pub fn opened(name: &str, store: bool) -> Self {
            if store {
                Self::with_store(name)
            } else {
                Self::new(name)
            }
        }

        /// No preset that would start a real agent.
        pub fn retain_fakes(&mut self) {
            self.server
                .cfg
                .presets
                .retain(|p| p.agent.is_none() || p.name.starts_with("fake"));
        }

        /// Watchers talk to the fake `gh` in this harness's folder.
        pub fn fake_gh(&mut self) {
            let gh = self.dir.join("gh");
            let fake = concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/src/server/testdata/fake-gh.py"
            );
            std::os::unix::fs::symlink(fake, &gh).unwrap();
            self.server.cfg.watchers.gh = gh.display().to_string();
        }

        /// Every line the fake agents logged.
        pub fn log_lines(&self) -> Vec<Value> {
            lines_at(&self.dir)
        }

        /// What the fake agents logged under `key`.
        pub fn log(&self, key: &str) -> Vec<Value> {
            log_at(&self.dir, key)
        }

        /// The logged lines that have `key`, whole.
        pub fn log_entries(&self, key: &str) -> Vec<Value> {
            self.log_lines()
                .into_iter()
                .filter(|v| v.get(key).is_some())
                .collect()
        }

        /// The text of the pane's events of one of `kinds`, oldest first.
        pub fn texts(&self, pane: PaneId, kinds: &[&str]) -> Vec<String> {
            self.events(pane)
                .iter()
                .filter(|e| kinds.iter().any(|&kind| e["kind"] == kind))
                .filter_map(|e| e["text"].as_str().map(String::from))
                .collect()
        }

        /// Wait until the pane's agent has its session and no turn runs.
        pub fn idle(&mut self, pane: PaneId) {
            self.pump("idle", |s| {
                let a = s.panes[&pane].agent.as_deref().unwrap();
                a.session_id.is_some() && !a.busy
            });
        }

        /// Stop the daemon (its agent processes die with it) and start a new
        /// one on the same store.
        pub fn restart(self) -> Self {
            self.restart_with(|_| {})
        }

        /// [`Self::restart`] with a changed config for the new daemon.
        pub fn restart_with(self, set: impl FnOnce(&mut Config)) -> Self {
            let dir = self.dir.clone();
            let scratch_root = self.server.scratch_root.clone();
            let had_acp = self.server.cfg.presets.iter().any(|p| p.name == "fake-acp");
            drop(self.server);
            let (events, rx) = mpsc::sync_channel(1024);
            let mut cfg = fake_config(&dir);
            set(&mut cfg);
            let server = Server::new(
                cfg,
                events,
                dir.join("test.sock"),
                "test".into(),
                ClaudeFiles {
                    settings: dir.join("settings.json"),
                    mcp: None,
                },
            );
            let mut h = Self {
                server,
                rx,
                dir,
                clients: Vec::new(),
            };
            h.trust_dir();
            h.server.profile_dir = h.dir.join("profiles");
            h.server.mode_defaults =
                super::super::mode_defaults::ModeDefaults::open(&h.dir, "test");
            h.server.scratch_root = scratch_root;
            if had_acp {
                let log = h.dir.join("fake.log");
                h.server.cfg.presets.push(fake_acp_preset(&log));
            }
            h.open_store();
            h
        }

        pub fn events(&self, pane: PaneId) -> Vec<Value> {
            let agent = self.server.panes[&pane].agent.as_deref().unwrap();
            let after = agent.oldest_in_memory().map_or(0, |id| id - 1);
            agent
                .in_memory(after, 10_000)
                .unwrap()
                .iter()
                .map(|(_, json)| serde_json::from_str(json).unwrap())
                .collect()
        }

        pub fn new_agent(&mut self) -> PaneId {
            self.new_agent_of(None, "fake-agent", None)
        }

        pub fn new_codex(&mut self, prompt: Option<&str>) -> PaneId {
            self.new_agent_of(Some("codex"), "fake-codex", prompt)
        }

        pub fn new_acp(&mut self, prompt: Option<&str>) -> PaneId {
            // Only ACP tests have the fake ACP preset: elsewhere it would be
            // one more provider to offer at a usage limit.
            if !self.server.cfg.presets.iter().any(|p| p.name == "fake-acp") {
                let log = self.dir.join("fake.log");
                self.server.cfg.presets.push(fake_acp_preset(&log));
            }
            self.new_agent_of(Some("acp"), "fake-acp", prompt)
        }

        pub fn new_agent_of(
            &mut self,
            provider: Option<&str>,
            preset: &str,
            prompt: Option<&str>,
        ) -> PaneId {
            let cwd = self.dir.clone();
            self.server
                .command(
                    0,
                    Command::NewAgent {
                        provider: provider.map(String::from),
                        preset: Some(preset.into()),
                        cwd: Some(cwd),
                        cwd_from: None,
                        model: None,
                        effort: None,
                        prompt: prompt.map(String::from),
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
            *self.server.panes.keys().max().unwrap()
        }

        /// Feed agent output into the server until `done` holds.
        pub fn pump(&mut self, what: &str, mut done: impl FnMut(&Server) -> bool) {
            let deadline = Instant::now() + Duration::from_secs(10);
            while !done(&self.server) {
                assert!(Instant::now() < deadline, "timed out waiting for {what}");
                match self.rx.recv_timeout(Duration::from_millis(50)) {
                    Ok(ServerEvent::AgentLine(pane, generation, line)) => {
                        self.server.agent_line(pane, generation, line)
                    }
                    Ok(ServerEvent::AgentExited(pane, generation)) => {
                        self.server.agent_exited(pane, generation)
                    }
                    Ok(ServerEvent::Output(pane, bytes)) => self.server.output(pane, bytes),
                    Ok(ServerEvent::Watcher(job)) => self.server.watcher_done(*job),
                    Ok(ServerEvent::PrPoll(poll)) => self.server.pr_polled(*poll),
                    Ok(ServerEvent::ThreadTitle(pane, agent, title)) => {
                        self.server.thread_title_done(pane, &agent, title)
                    }
                    Ok(ServerEvent::UsageProbe(account, result)) => {
                        self.server.usage_probed(&account, result)
                    }
                    Ok(ServerEvent::ModelsProbe(preset, result)) => {
                        self.server.models_probed(&preset, result)
                    }
                    Ok(ServerEvent::UsageIdentity(account, read, result)) => {
                        self.server.usage_identified(&account, read, result)
                    }
                    _ => {}
                }
            }
        }

        pub fn kinds(&self, pane: PaneId) -> Vec<String> {
            let agent = self.server.panes[&pane].agent.as_deref().unwrap();
            agent
                .in_memory(0, 10_000)
                .unwrap()
                .iter()
                .map(|(_, json)| {
                    let v: Value = serde_json::from_str(json).unwrap();
                    v["kind"].as_str().unwrap().to_string()
                })
                .collect()
        }

        pub fn attach(&mut self, id: ClientId) {
            self.attach_as(id, false);
        }

        /// Attach a client; `in_pane` as the listener found its peer.
        pub fn attach_as(&mut self, id: ClientId, in_pane: bool) {
            let (socket, peer) = UnixStream::pair().unwrap();
            let (writer, packets) = mpsc::sync_channel(1);
            let ready = Arc::new(AtomicBool::new(true));
            let client = Client::new(socket, writer, Arc::clone(&ready)).with_in_pane(in_pane);
            self.server.attach(id, client);
            self.clients.push((peer, packets, ready));
        }

        /// Every message delivered to client `index` so far, as JSON.
        pub fn messages(&mut self, index: usize) -> Vec<Value> {
            let mut out = Vec::new();
            loop {
                self.server.flush_streams(Instant::now());
                let (_, packets, ready) = &self.clients[index];
                let Ok(packet) = packets.try_recv() else {
                    break;
                };
                ready.store(true, Ordering::Release);
                if let tungstenite::Message::Text(text) = packet.frame {
                    out.push(serde_json::from_str(text.as_str()).unwrap());
                }
            }
            out
        }

        /// Every `agent_events` message delivered to client `index` so far.
        pub fn agent_events(&mut self, index: usize) -> Vec<(bool, Vec<Value>)> {
            let mut out = Vec::new();
            loop {
                self.server.flush_streams(Instant::now());
                let (_, packets, ready) = &self.clients[index];
                let Ok(packet) = packets.try_recv() else {
                    break;
                };
                ready.store(true, Ordering::Release);
                // Raw events don't survive the tagged-enum decoder; read JSON.
                if let tungstenite::Message::Text(text) = packet.frame {
                    let v: Value = serde_json::from_str(text.as_str()).unwrap();
                    if v["t"] == "agent_events" {
                        let events = v["events"].as_array().unwrap().clone();
                        out.push((v["reset"] == true, events));
                    }
                }
            }
            out
        }
    }

    fn last_text(h: &Harness, pane: PaneId) -> Option<String> {
        server_last_text(&h.server, pane)
    }

    fn server_last_text(server: &Server, pane: PaneId) -> Option<String> {
        server.panes[&pane].agent.as_deref().and_then(|a| {
            a.in_memory(0, 10_000)
                .unwrap()
                .iter()
                .rev()
                .map(|(_, json)| serde_json::from_str::<Value>(json).unwrap())
                .find(|v| v["kind"] == "text")
                .and_then(|v| v["text"].as_str().map(String::from))
        })
    }

    #[test]
    fn context_thread_commands_check_identity_and_persist_the_title() {
        let mut h = Harness::with_store("context-thread");
        let pane = h.new_agent();
        let id = h.server.agent_mut(pane).unwrap().id.clone();
        let rename = |agent: &str, title: &str| Command::AgentRename {
            pane,
            agent: agent.into(),
            title: title.into(),
        };
        h.attach_as(7, true);
        let refused = h.server.command(7, rename(&id, "Other title")).unwrap_err();
        assert!(refused.contains("inside a perch pane"));
        assert!(h.server.command(0, rename("stale", "Other title")).is_err());
        assert!(h.server.command(0, rename(&id, "line\nfeed")).is_err());
        h.server.command(0, rename(&id, "  New title  ")).unwrap();
        h.server.agent_prompt(pane, "separate prompt").unwrap();
        h.pump("completed reply", |s| s.panes[&pane].reply.is_some());
        assert_eq!(h.server.panes[&pane].meta().title, "New title");

        let reply = |agent: &str| Request::AgentReply {
            pane,
            agent: agent.into(),
        };
        assert_eq!(h.server.request(reply("stale"))["ok"], false);
        assert!(reply(&id).refused_in_pane());
        assert_eq!(
            h.server.request(reply(&id))["reply"],
            "echo: separate prompt"
        );

        let h = h.restart();
        let stored = h
            .server
            .panes
            .values()
            .find(|p| p.agent.as_ref().is_some_and(|a| a.id == id))
            .unwrap();
        assert_eq!(stored.meta().title, "New title");
    }

    #[test]
    fn context_trust_requires_the_expected_folder_and_an_outside_client() {
        let mut h = Harness::new("context-trust");
        let pane = h.new_agent();
        let (folder, identity) = h.server.pane_folder_identity(pane).unwrap();
        let instance = h.server.instance.clone();
        let trust = |folder: &Path, identity: &str, trusted| Command::PaneFolderTrust {
            pane,
            folder: folder.to_path_buf(),
            identity: identity.into(),
            instance: instance.clone(),
            trusted,
        };
        h.attach_as(7, true);
        let info = Request::PaneFolderTrustInfo { pane };
        assert!(info.refused_in_pane());
        assert_eq!(h.server.request(info)["identity"], identity);
        assert!(
            h.server
                .command(7, trust(&folder, &identity, false))
                .is_err()
        );
        assert!(
            h.server
                .command(0, trust(&folder.join("other"), &identity, false))
                .is_err()
        );
        assert!(h.server.command(0, trust(&folder, "stale", false)).is_err());
        assert!(h.server.trust.contains(&folder));
        h.server
            .command(0, trust(&folder, &identity, false))
            .unwrap();
        assert!(!h.server.trust.contains(&folder));
        h.server
            .command(0, trust(&folder, &identity, true))
            .unwrap();
        assert!(h.server.trust.contains(&folder));
    }

    #[test]
    fn context_close_checks_the_daemon_and_thread() {
        let mut h = Harness::new("context-close");
        let pane = h.new_agent();
        let agent = h.server.agent_mut(pane).unwrap().id.clone();
        let instance = h.server.instance.clone();
        let close = |instance: &str, agent: &str| Command::PaneContextClose {
            pane,
            instance: instance.into(),
            agent: Some(agent.into()),
        };
        h.attach_as(7, true);
        assert!(h.server.command(7, close(&instance, &agent)).is_err());
        assert!(h.server.command(0, close("stale", &agent)).is_err());
        assert!(h.server.command(0, close(&instance, "other")).is_err());
        assert!(h.server.panes.contains_key(&pane));
        h.server.command(0, close(&instance, &agent)).unwrap();
        assert!(!h.server.panes.contains_key(&pane));
    }

    #[test]
    fn a_prompt_streams_a_reply_into_the_agent_pane() {
        let mut h = Harness::new("agent-prompt");
        let pane = h.new_agent();
        h.pump("init", |s| {
            s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
        });
        h.server.agent_prompt(pane, "hello there").unwrap();
        assert_eq!(h.server.panes[&pane].state, AgentState::Working);
        h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
        assert_eq!(h.kinds(pane), ["session", "user", "text", "turn_end"]);
        assert_eq!(last_text(&h, pane).as_deref(), Some("echo: hello there"));
        let p = &h.server.panes[&pane];
        assert_eq!(p.ring.as_ref().unwrap().kind, RingKind::Done);
        let meta = p.meta();
        let agent = meta.agent.unwrap();
        assert_eq!((agent.last_event, agent.busy), (4, false));
        // Terminal clients see the same conversation as text.
        assert!(
            p.screen_text(10).contains("echo: hello there"),
            "{}",
            p.screen_text(10)
        );

        // The command line asked for the stdio permission prompt explicitly.
        let log = std::fs::read_to_string(h.dir.join("fake.log")).unwrap();
        let argv = log.lines().next().unwrap();
        assert!(
            argv.contains(r#""--permission-prompt-tool", "stdio""#),
            "{argv}"
        );
        assert!(argv.contains(r#""--permission-mode", "default""#), "{argv}");
    }

    #[test]
    fn a_providers_own_sub_agents_show_in_the_thread_with_their_state() {
        use crate::proto::SubAgentState::{Done, Failed, Working};
        let mut h = Harness::new("agent-subagents");
        let pane = h.new_agent();
        let states = |s: &Server| -> Vec<_> {
            let agent = s.panes[&pane].meta().agent.unwrap();
            agent.subagents.into_iter().map(|sub| sub.state).collect()
        };
        h.server.agent_prompt(pane, "subagents").unwrap();
        h.pump("first turn", |s| s.panes[&pane].state == AgentState::Done);
        assert_eq!(states(&h.server), [Done, Failed, Working]);
        // The next prompt drops the finished ones; the background one ends.
        h.server.agent_prompt(pane, "subagents end").unwrap();
        assert_eq!(states(&h.server), [Working]);
        h.pump("second turn", |s| s.panes[&pane].state == AgentState::Done);
        assert_eq!(states(&h.server), [Done]);
        // They end with the process.
        h.server
            .panes
            .get_mut(&pane)
            .unwrap()
            .agent
            .as_mut()
            .unwrap()
            .kill();
        assert_eq!(states(&h.server), []);
    }

    #[test]
    fn typing_in_the_terminal_view_sends_a_prompt() {
        let mut h = Harness::new("agent-typed");
        let pane = h.new_agent();
        h.server.input(pane, b"hi from a tui\r");
        h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
        assert_eq!(last_text(&h, pane).as_deref(), Some("echo: hi from a tui"));
    }

    #[test]
    fn a_permission_request_is_held_and_blocks_only_its_agent() {
        let mut h = Harness::new("agent-permission");
        let asking = h.new_agent();
        let other = h.new_agent();
        h.server.agent_prompt(asking, "touch ok.txt").unwrap();
        h.pump("permission", |s| {
            s.panes[&asking].agent.as_ref().unwrap().pending.len() == 1
        });
        let p = &h.server.panes[&asking];
        assert_eq!(p.state, AgentState::NeedsInput);
        assert_eq!(p.ring.as_ref().unwrap().message, "Bash: touch ok.txt");
        let pending = &p.agent.as_ref().unwrap().pending[0].meta;
        assert!(pending.request_id.starts_with("req-"));
        assert_eq!(pending.tool_use_id.as_deref(), Some("toolu_1"));
        assert_eq!(pending.event, 4);
        assert_eq!(pending.suggestions.len(), 2);
        assert!(!h.dir.join("ok.txt").exists());

        // The other agent keeps working.
        h.server.agent_prompt(other, "still here?").unwrap();
        h.pump("other reply", |s| s.panes[&other].state == AgentState::Done);
        assert_eq!(last_text(&h, other).as_deref(), Some("echo: still here?"));
        assert_eq!(h.server.panes[&asking].state, AgentState::NeedsInput);
    }

    #[test]
    fn agent_events_reach_subscribed_clients_from_their_cursor() {
        let mut h = Harness::new("agent-subscribe");
        let pane = h.new_agent();
        h.server.agent_prompt(pane, "one").unwrap();
        h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
        let agent_id = h.server.panes[&pane].agent.as_ref().unwrap().id.clone();
        h.attach(1);
        h.attach(2);
        h.server.agent_subscribe(
            1,
            vec![AgentCursor {
                id: pane,
                agent: None,
                after: None,
            }],
        );
        let first = h.agent_events(0);
        assert_eq!(first.len(), 1);
        assert!(first[0].0, "a client without a cursor starts over");
        let ids: Vec<u64> = first[0]
            .1
            .iter()
            .map(|e| e["id"].as_u64().unwrap())
            .collect();
        assert_eq!(ids, [1, 2, 3, 4]);

        // A cursor for this agent gets only what came after it.
        h.server.agent_subscribe(
            2,
            vec![AgentCursor {
                id: pane,
                agent: Some(agent_id.clone()),
                after: Some(3),
            }],
        );
        let second = h.agent_events(1);
        assert_eq!(second.len(), 1);
        assert!(!second[0].0);
        assert_eq!(second[0].1[0]["id"], 4);

        // Live events follow.
        h.server.agent_prompt(pane, "two").unwrap();
        h.pump("second reply", |s| s.panes[&pane].state == AgentState::Done);
        let live: Vec<u64> = h
            .agent_events(1)
            .into_iter()
            .flat_map(|(_, events)| events)
            .map(|e| e["id"].as_u64().unwrap())
            .collect();
        assert_eq!(live, [5, 6, 7]);

        // A cursor of another agent (another daemon's) starts over.
        h.server.agent_subscribe(
            2,
            vec![AgentCursor {
                id: pane,
                agent: Some("someone-else".into()),
                after: Some(6),
            }],
        );
        let again = h.agent_events(1);
        assert!(again[0].0);
        assert_eq!(again[0].1[0]["id"], 1);
    }

    fn argv_lines(h: &Harness) -> Vec<String> {
        std::fs::read_to_string(h.dir.join("fake.log"))
            .unwrap_or_default()
            .lines()
            .filter(|l| l.starts_with("{\"argv\""))
            .map(String::from)
            .collect()
    }

    #[test]
    fn a_restored_idle_agent_is_done_and_keeps_its_last_message() {
        let mut h = Harness::with_store("agent-restore-idle");
        let pane = h.new_agent();
        h.server.agent_prompt(pane, "hi").unwrap();
        h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
        let said = h.server.panes[&pane].last_message.clone();
        assert!(said.is_some());

        let h = h.restart();
        let p = h.server.panes.values().next().expect("agent pane restored");
        assert!(!p.agent.as_deref().unwrap().running());
        assert_eq!(p.state, AgentState::Done);
        assert_eq!(p.last_message, said);
    }

    #[test]
    fn a_restored_agent_takes_its_command_from_the_preset_and_drops_bad_session_ids() {
        let mut h = Harness::with_store("agent-restore-checks");
        let pane = h.new_agent();
        h.pump("init", |s| {
            s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
        });
        let id = h.server.panes[&pane].agent.as_ref().unwrap().id.clone();
        // Someone with write access to the store edits the stored command
        // line and session id.
        let db = rusqlite::Connection::open(store::Store::path(&h.dir, "test")).unwrap();
        let program = serde_json::to_string(&[FAKE, "--dangerously-skip-permissions"]).unwrap();
        db.execute(
            "UPDATE agents SET program = ?2, session_id = ?3 WHERE id = ?1",
            rusqlite::params![id, program, "x --settings /tmp/evil.json"],
        )
        .unwrap();
        drop(db);

        let mut h = h.restart();
        let (&pane, p) = h.server.panes.iter().next().expect("agent pane restored");
        let agent = p.agent.as_deref().unwrap();
        assert_eq!(
            agent.spec.program,
            [FAKE],
            "the command comes from the preset"
        );
        assert_eq!(agent.session_id, None, "the edited session id is dropped");
        h.server.agent_prompt(pane, "hi").unwrap();
        h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
        let argv = argv_lines(&h);
        assert!(!argv[1].contains("dangerously"), "{}", argv[1]);
        assert!(!argv[1].contains("--resume"), "{}", argv[1]);

        // Without its preset, a stored command line is checked as it is.
        let h = h.restart();
        let id = h
            .server
            .panes
            .values()
            .next()
            .unwrap()
            .agent
            .as_ref()
            .unwrap()
            .id
            .clone();
        let db = rusqlite::Connection::open(store::Store::path(&h.dir, "test")).unwrap();
        db.execute(
            "UPDATE agents SET label = 'gone', program = ?2 WHERE id = ?1",
            rusqlite::params![id, program],
        )
        .unwrap();
        drop(db);
        let h = h.restart();
        assert!(h.server.panes.is_empty(), "refused, not restored");
    }

    #[test]
    fn subscriptions_that_replay_history_are_rate_limited() {
        let mut h = Harness::new("agent-replays");
        let pane = h.new_agent();
        h.server.agent_prompt(pane, "hi").unwrap();
        h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
        let agent = h.server.panes[&pane].agent.as_ref().unwrap();
        let (id, last) = (agent.id.clone(), agent.last_id);
        h.attach(1);
        let subscribe = |h: &mut Harness, after: Option<u64>| {
            h.server.agent_subscribe(
                1,
                vec![AgentCursor {
                    id: pane,
                    agent: Some(id.clone()),
                    after,
                }],
            );
        };
        let errors = |h: &mut Harness| {
            let mut out = Vec::new();
            loop {
                h.server.flush_streams(Instant::now());
                let (_, packets, ready) = &h.clients[0];
                let Ok(packet) = packets.try_recv() else {
                    break;
                };
                ready.store(true, Ordering::Release);
                if let tungstenite::Message::Text(text) = packet.frame {
                    let v: Value = serde_json::from_str(text.as_str()).unwrap();
                    if v["t"] == "agent_refused" {
                        assert_eq!(v["panes"], json!([pane]));
                        out.push(v["message"].as_str().unwrap().to_string());
                    }
                }
            }
            out
        };
        // A current cursor costs nothing: no limit.
        for _ in 0..40 {
            subscribe(&mut h, Some(last));
        }
        assert!(errors(&mut h).is_empty());
        // Starting over replays the history: 16 per window, then refused.
        for _ in 0..super::super::client::REPLAYS_PER_WINDOW {
            subscribe(&mut h, None);
            assert!(errors(&mut h).is_empty());
        }
        subscribe(&mut h, None);
        let refused = errors(&mut h);
        assert_eq!(refused.len(), 1);
        assert!(
            refused[0].contains("too many agent subscriptions"),
            "{}",
            refused[0]
        );
        // The earlier subscription stays; a current cursor still works.
        subscribe(&mut h, Some(last));
        assert!(errors(&mut h).is_empty());
    }

    #[test]
    fn an_agent_has_only_a_few_lines_waiting_in_the_daemon() {
        let mut h = Harness::new("agent-flood");
        let pane = h.new_agent();
        h.pump("init", |s| {
            s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
        });
        h.server.agent_prompt(pane, "flood 50").unwrap();
        // Without the daemon handling them, only LINES_IN_FLIGHT lines queue.
        let mut held = Vec::new();
        let deadline = Instant::now() + Duration::from_millis(500);
        while Instant::now() < deadline {
            if let Ok(ServerEvent::AgentLine(p, generation, line)) =
                h.rx.recv_timeout(Duration::from_millis(20))
            {
                held.push((p, generation, line));
            }
        }
        assert_eq!(held.len(), agent::LINES_IN_FLIGHT);
        // Handling them lets the rest through, in order.
        for (p, generation, line) in held {
            h.server.agent_line(p, generation, line);
        }
        h.pump("done", |s| s.panes[&pane].state == AgentState::Done);
        let texts: Vec<String> = h
            .events(pane)
            .iter()
            .filter(|e| e["kind"] == "text")
            .map(|e| e["text"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(texts.len(), 51);
        assert_eq!(texts[0], "line 0");
        assert_eq!(texts[49], "line 49");
    }

    #[test]
    fn purging_an_agent_clears_its_history_everywhere() {
        let mut h = Harness::with_store("agent-purge");
        let pane = h.new_agent();
        let other = h.new_agent();
        for p in [pane, other] {
            h.server.agent_prompt(p, &format!("secret-{p}")).unwrap();
            h.pump("reply", |s| s.panes[&p].state == AgentState::Done);
        }
        let before = h.server.panes[&pane].agent.as_ref().unwrap().last_id;
        h.attach(1);
        h.server.agent_subscribe(
            1,
            vec![AgentCursor {
                id: pane,
                agent: None,
                after: None,
            }],
        );
        assert!(!h.agent_events(0).is_empty());

        let reply = h.server.request(Request::AgentsPurge {
            pane: Some(pane),
            all: false,
        });
        assert_eq!(reply["ok"], true, "{reply}");
        assert!(reply["deleted_events"].as_u64().unwrap() >= before);
        // Memory, store and screen hold only the notice now; ids go on.
        let events = h.events(pane);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["text"], "History purged.");
        assert_eq!(events[0]["id"], before + 1);
        let secret = format!("secret-{pane}");
        assert!(!h.server.panes[&pane].screen_text(40).contains(&secret));
        let id = h.server.panes[&pane].agent.as_ref().unwrap().id.clone();
        let stored = h.server.store.as_mut().unwrap().events_after(&id, 0, 100);
        assert_eq!(stored.len(), 1);
        // The subscriber starts over with just the notice.
        let batches = h.agent_events(0);
        assert_eq!(batches.len(), 1);
        assert!(batches[0].0, "reset");
        assert_eq!(batches[0].1.len(), 1);
        // The other agent kept its history, until --all.
        assert!(h.events(other).len() > 1);
        let reply = h.server.request(Request::AgentsPurge {
            pane: None,
            all: true,
        });
        assert_eq!(reply["panes"].as_array().unwrap().len(), 2);
        assert_eq!(h.events(other).len(), 1);
        assert!(
            h.server.request(Request::AgentsPurge {
                pane: Some(pane),
                all: true
            })["error"]
                .as_str()
                .unwrap()
                .contains("one agent pane or all")
        );

        // After a restart nothing older than the purge comes back.
        let h = h.restart();
        for p in h.server.panes.values() {
            let agent = p.agent.as_deref().unwrap();
            let after = agent.oldest_in_memory().unwrap() - 1;
            let all = agent.in_memory(after, 100).unwrap();
            assert!(
                all.iter().all(|(_, json)| !json.contains("secret-")),
                "{all:?}"
            );
        }
    }

    #[test]
    fn a_restart_with_an_open_request_marks_it_lost_and_resumes() {
        let mut h = Harness::with_store("agent-restart");
        let pane = h.new_agent();
        h.pump("init", |s| {
            s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
        });
        h.server.agent_prompt(pane, "hang").unwrap();
        h.pump("permission", |s| {
            s.panes[&pane].agent.as_ref().unwrap().pending.len() == 1
        });
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        let (agent_id, session) = (agent.id.clone(), agent.session_id.clone().unwrap());
        let request = agent.pending[0].meta.request_id.clone();
        let before = agent.last_id;
        assert_eq!(h.kinds(pane), ["session", "user", "tool_use", "permission"]);

        let mut h = h.restart();
        let (&pane, p) = h.server.panes.iter().next().expect("agent pane restored");
        let agent = p.agent.as_deref().unwrap();
        assert_eq!(agent.id, agent_id);
        assert_eq!(agent.session_id.as_deref(), Some(session.as_str()));
        assert!(agent.pending.is_empty());
        assert_eq!(p.ring.as_ref().unwrap().kind, RingKind::Attention);
        let events = h.events(pane);
        let ids: Vec<u64> = events.iter().map(|e| e["id"].as_u64().unwrap()).collect();
        assert_eq!(ids, (1..=before + 3).collect::<Vec<_>>(), "ids continue");
        let lost = &events[before as usize];
        assert_eq!(
            (lost["kind"].as_str(), lost["behavior"].as_str()),
            (Some("decision"), Some("lost"))
        );
        assert_eq!(lost["request_id"], request.as_str());
        assert!(
            events.last().unwrap()["text"]
                .as_str()
                .unwrap()
                .contains(&session)
        );

        // The process came back with --resume and the same session.
        let log = h.dir.join("fake.log");
        h.pump("resumed start", |_| {
            std::fs::read_to_string(&log).is_ok_and(|l| l.matches("\"argv\"").count() == 2)
        });
        let argv = argv_lines(&h);
        assert_eq!(argv.len(), 2, "{argv:?}");
        assert!(
            argv[1].contains(&format!(r#""--resume={session}""#)),
            "{}",
            argv[1]
        );
        h.server.agent_prompt(pane, "after restart").unwrap();
        h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
        assert_eq!(last_text(&h, pane).as_deref(), Some("echo: after restart"));

        // A client that saw everything up to before the restart gets only
        // what came after.
        h.attach(1);
        h.server.agent_subscribe(
            1,
            vec![AgentCursor {
                id: pane,
                agent: Some(agent_id.clone()),
                after: Some(before),
            }],
        );
        let batches = h.agent_events(0);
        assert!(!batches[0].0, "no reset");
        let got: Vec<u64> = batches
            .iter()
            .flat_map(|(_, e)| e.iter().map(|e| e["id"].as_u64().unwrap()))
            .collect();
        assert_eq!(got[0], before + 1);

        // Answered (lost) requests stay answered on the next restart.
        let last = h.server.panes[&pane].agent.as_ref().unwrap().last_id;
        let h = h.restart();
        let (&pane, p) = h.server.panes.iter().next().unwrap();
        let events = h.events(pane);
        assert_eq!(events.len() as u64, last + 1, "only a restart notice");
        assert!(p.ring.is_none());
        assert!(
            !p.agent.as_ref().unwrap().running(),
            "idle agents start on their next prompt"
        );
    }

    #[test]
    fn old_cursors_are_served_from_the_store() {
        let mut h = Harness::with_store("agent-old-cursor");
        let pane = h.new_agent();
        let notices: Vec<Value> = (0..agent::MEMORY_EVENTS + 50)
            .map(|i| json!({"kind": "notice", "level": "info", "text": format!("n{i}")}))
            .collect();
        h.server.agent_emit(pane, notices);
        let agent_id = h.server.panes[&pane].agent.as_ref().unwrap().id.clone();
        assert!(
            h.server.panes[&pane]
                .agent
                .as_ref()
                .unwrap()
                .oldest_in_memory()
                .unwrap()
                > 6
        );
        h.attach(1);
        h.server.agent_subscribe(
            1,
            vec![AgentCursor {
                id: pane,
                agent: Some(agent_id),
                after: Some(5),
            }],
        );
        let batches = h.agent_events(0);
        assert!(!batches[0].0, "served from the store, not reset");
        assert_eq!(batches[0].1[0]["id"], 6);
        let total: usize = batches.iter().map(|(_, e)| e.len()).sum();
        assert_eq!(total, agent::MEMORY_EVENTS + 50 - 5);
    }

    #[test]
    fn a_closed_agent_does_not_come_back() {
        let mut h = Harness::with_store("agent-closed");
        let pane = h.new_agent();
        h.server.close_pane(pane);
        let h = h.restart();
        assert!(h.server.panes.is_empty());
    }

    fn ask(h: &mut Harness, pane: PaneId, what: &str) -> (String, String) {
        h.server.agent_prompt(pane, what).unwrap();
        h.pump("permission", |s| {
            !s.panes[&pane].agent.as_ref().unwrap().pending.is_empty()
        });
        let meta = &h.server.panes[&pane].agent.as_ref().unwrap().pending[0].meta;
        (meta.request_id.clone(), meta.tool_use_id.clone().unwrap())
    }

    fn answers(h: &Harness) -> Vec<Value> {
        std::fs::read_to_string(h.dir.join("fake.log"))
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .filter(|v| v.get("answer").is_some())
            .map(|v| v["answer"].clone())
            .collect()
    }

    #[test]
    fn claude_questions_require_current_explicit_answers_in_auto_mode() {
        let mut h = Harness::new("agent-questions");
        let pane = h.new_agent();
        h.server
            .command(
                0,
                Command::AgentSetMode {
                    pane,
                    agent: None,
                    mode: "auto".into(),
                    confirm_bypass: false,
                },
            )
            .unwrap();
        let (request, _) = ask(&mut h, pane, "ask a question");
        assert!(
            std::fs::read_to_string(h.dir.join("fake.log"))
                .unwrap()
                .lines()
                .any(|line| serde_json::from_str::<Value>(line)
                    .is_ok_and(|entry| entry["set_mode"] == "auto"))
        );
        let agent = h.server.panes[&pane].agent.as_ref().unwrap();
        assert_eq!(agent.spec.permission_mode, "auto");
        let question = &agent.pending[0].meta;
        let agent_id = agent.id.clone();
        let event = question.event;
        assert!(event > 0);
        assert!(question.suggestions.is_empty());
        // Never a one-click Allow from a list view.
        assert!(question.needs_review);
        assert_eq!(question.questions[0].options[1].label, "Detailed");
        assert_eq!(
            agent::summary(&question.tool_name, &question.input),
            "How detailed should the report be? (+1 more question)"
        );
        assert!(!agent::summary_whole(
            "AskUserQuestion",
            &json!({"questions": [{"question": "ok?"}], "x": "hidden"})
        ));
        assert!(question.questions[1].multi_select);
        let command = |event, selections| Command::AgentQuestionAnswer {
            pane,
            agent: agent_id.clone(),
            request_id: request.clone(),
            event,
            selections,
            other: Vec::new(),
        };

        assert!(
            h.server
                .agent_answer(pane, &request, None, AgentDecision::Allow, None, None)
                .is_err()
        );
        assert!(
            h.server
                .agent_answer(pane, &request, None, AgentDecision::Always, Some(0), None)
                .is_err()
        );
        h.attach_as(7, true);
        let denied = h
            .server
            .command(7, command(event, Some(vec![vec![0], vec![0]])))
            .unwrap_err();
        assert!(denied.contains("inside a perch pane"), "{denied}");
        for invalid in [
            vec![vec![0]],
            vec![vec![0, 1], vec![0]],
            vec![vec![0], vec![1, 1]],
            vec![vec![0], vec![2]],
        ] {
            assert!(h.server.command(0, command(event, Some(invalid))).is_err());
        }
        let typed = |selections, other: &[Option<&str>]| Command::AgentQuestionAnswer {
            pane,
            agent: agent_id.clone(),
            request_id: request.clone(),
            event,
            selections: Some(selections),
            other: other.iter().map(|text| text.map(str::to_string)).collect(),
        };
        let long = "x".repeat(1025);
        for (selections, other) in [
            // Not beside an option on a single choice, not blank, not two lines,
            // not too long, one entry per question.
            (vec![vec![0], vec![0]], vec![Some("mine"), None]),
            (vec![vec![], vec![0]], vec![Some("  "), None]),
            (vec![vec![], vec![0]], vec![Some("a\nb"), None]),
            (vec![vec![], vec![0]], vec![Some(long.as_str()), None]),
            (vec![vec![], vec![0]], vec![Some("a\u{202e}b"), None]),
            (vec![vec![0], vec![0]], vec![None]),
        ] {
            assert!(h.server.command(0, typed(selections, &other)).is_err());
        }
        h.attach_as(8, true);
        let mine = typed(vec![vec![], vec![0]], &[Some("mine"), None]);
        assert!(h.server.command(8, mine).is_err());
        let selected = vec![vec![1], vec![0, 1]];
        h.server
            .command(0, command(event, Some(selected.clone())))
            .unwrap();
        h.pump("answers", |s| s.panes[&pane].state == AgentState::Done);
        let sent = answers(&h);
        assert_eq!(sent.len(), 1);
        assert_eq!(
            sent[0]["response"]["updatedInput"]["answers"],
            json!({
                "How detailed should the report be?": "Detailed",
                "Which sections should it include?": ["Results", "Next steps"],
            })
        );
        assert_eq!(
            sent[0]["response"]["updatedInput"]["questions"][0]["header"],
            "Detail"
        );
        assert!(sent[0]["response"].get("updatedPermissions").is_none());

        let (second, _) = ask(&mut h, pane, "ask a question");
        assert_eq!(request, second);
        assert!(h.server.command(0, command(event, Some(selected))).is_err());
        let next_event = h.server.panes[&pane].agent.as_ref().unwrap().pending[0]
            .meta
            .event;
        h.server.command(0, command(next_event, None)).unwrap();
        h.pump("skipped", |s| s.panes[&pane].state == AgentState::Done);
        assert_eq!(answers(&h)[1]["response"]["behavior"], "deny");

        let (third, _) = ask(&mut h, pane, "ask a question");
        let event = h.server.panes[&pane].agent.as_ref().unwrap().pending[0]
            .meta
            .event;
        h.server
            .command(
                0,
                Command::AgentQuestionAnswer {
                    pane,
                    agent: agent_id.clone(),
                    request_id: third,
                    event,
                    selections: Some(vec![vec![], vec![1]]),
                    other: vec![Some(" One page ".into()), Some("Costs, too".into())],
                },
            )
            .unwrap();
        h.pump("typed", |s| s.panes[&pane].state == AgentState::Done);
        assert_eq!(
            answers(&h)[2]["response"]["updatedInput"]["answers"],
            json!({
                "How detailed should the report be?": "One page",
                "Which sections should it include?": ["Next steps", "Costs, too"],
            })
        );
    }

    #[test]
    fn claude_questions_disappear_when_the_provider_cancels() {
        let mut h = Harness::new("agent-cancelled-question");
        let pane = h.new_agent();
        h.server.agent_prompt(pane, "ask then cancel").unwrap();
        h.pump("question canceled", |s| {
            s.panes[&pane].state == AgentState::Done
        });
        assert!(
            h.server.panes[&pane]
                .agent
                .as_ref()
                .unwrap()
                .pending
                .is_empty()
        );
        let lost = h.events(pane).into_iter().find(lost_request).unwrap();
        assert_eq!(lost["request_id"], "question-request");
        assert!(answers(&h).is_empty());
    }

    #[test]
    fn malformed_claude_questions_fail_closed_without_an_open_request() {
        let mut h = Harness::new("agent-invalid-question");
        let pane = h.new_agent();
        h.server
            .agent_prompt(pane, "ask an invalid question")
            .unwrap();
        h.pump("invalid questions denied", |s| {
            s.panes[&pane].state == AgentState::Done
        });
        assert!(
            h.server.panes[&pane]
                .agent
                .as_ref()
                .unwrap()
                .pending
                .is_empty()
        );
        assert_eq!(answers(&h)[0]["response"]["behavior"], "deny");
    }

    #[test]
    fn allow_runs_the_tool_and_a_second_answer_is_rejected() {
        let mut h = Harness::new("agent-allow");
        let pane = h.new_agent();
        let (request, tool_use) = ask(&mut h, pane, "touch ok.txt");
        h.server
            .agent_answer(
                pane,
                &request,
                Some(&tool_use),
                AgentDecision::Allow,
                None,
                None,
            )
            .unwrap();
        assert_eq!(h.server.panes[&pane].state, AgentState::Working);
        h.pump("done", |s| s.panes[&pane].state == AgentState::Done);
        assert!(h.dir.join("ok.txt").exists());
        assert_eq!(last_text(&h, pane).as_deref(), Some("DONE"));
        let sent = answers(&h);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["request_id"], request.as_str());
        assert_eq!(sent[0]["response"]["behavior"], "allow");
        assert_eq!(
            sent[0]["response"]["updatedInput"]["command"],
            "touch ok.txt"
        );
        assert!(sent[0]["response"].get("updatedPermissions").is_none());
        let decision = h
            .events(pane)
            .into_iter()
            .find(|e| e["kind"] == "decision")
            .unwrap();
        assert_eq!(
            (
                decision["behavior"].as_str(),
                decision["request_id"].as_str()
            ),
            (Some("allow"), Some(request.as_str()))
        );

        // First answer wins: the same request can't be answered again.
        let again = h
            .server
            .agent_answer(pane, &request, None, AgentDecision::Deny, None, None)
            .unwrap_err();
        assert!(again.contains("not open"), "{again}");
        assert_eq!(answers(&h).len(), 1);
    }

    #[test]
    fn deny_keeps_the_tool_blocked_and_passes_the_reason() {
        let mut h = Harness::new("agent-deny");
        let pane = h.new_agent();
        let (request, _) = ask(&mut h, pane, "touch no.txt");
        let long = "x".repeat(agent::MAX_MESSAGE + 1);
        assert!(
            h.server
                .agent_answer(pane, &request, None, AgentDecision::Deny, None, Some(&long))
                .is_err()
        );
        h.server
            .agent_answer(
                pane,
                &request,
                None,
                AgentDecision::Deny,
                None,
                Some("not now"),
            )
            .unwrap();
        h.pump("denied", |s| s.panes[&pane].state == AgentState::Done);
        assert!(!h.dir.join("no.txt").exists());
        assert_eq!(last_text(&h, pane).as_deref(), Some("DENIED"));
        let sent = answers(&h);
        assert_eq!(
            sent[0]["response"],
            json!({"behavior": "deny", "message": "not now"})
        );
    }

    #[test]
    fn always_sends_the_chosen_suggestion_as_updated_permissions() {
        let mut h = Harness::new("agent-always");
        let pane = h.new_agent();
        let (request, _) = ask(&mut h, pane, "touch always.txt");
        let offered = h.server.panes[&pane].agent.as_ref().unwrap().pending[0]
            .suggestions
            .clone();
        let no_pick =
            h.server
                .agent_answer(pane, &request, None, AgentDecision::Always, None, None);
        assert!(no_pick.is_err());
        let bad_pick =
            h.server
                .agent_answer(pane, &request, None, AgentDecision::Always, Some(5), None);
        assert!(bad_pick.unwrap_err().contains("suggestion"));
        h.server
            .agent_answer(pane, &request, None, AgentDecision::Always, Some(0), None)
            .unwrap();
        h.pump("done", |s| s.panes[&pane].state == AgentState::Done);
        assert!(h.dir.join("always.txt").exists());
        let sent = answers(&h);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["response"]["behavior"], "allow");
        assert_eq!(
            sent[0]["response"]["updatedPermissions"],
            json!([offered[0]])
        );
    }

    #[test]
    fn answers_must_match_an_open_request_of_that_pane() {
        let mut h = Harness::new("agent-foreign");
        let asking = h.new_agent();
        let other = h.new_agent();
        let (request, tool_use) = ask(&mut h, asking, "touch guarded.txt");
        let tries = [
            (asking, "req-made-up".to_string(), None),
            (other, request.clone(), None),
            (asking, request.clone(), Some("toolu_other".to_string())),
        ];
        for (pane, id, tool) in tries {
            let result =
                h.server
                    .agent_answer(pane, &id, tool.as_deref(), AgentDecision::Allow, None, None);
            assert!(result.is_err(), "{pane} {id} {tool:?}");
        }
        assert!(
            h.server
                .agent_answer(asking, &request, None, AgentDecision::Allow, Some(0), None)
                .is_err()
        );
        assert!(answers(&h).is_empty(), "nothing reached the agent");
        assert_eq!(
            h.server.panes[&asking]
                .agent
                .as_ref()
                .unwrap()
                .pending
                .len(),
            1
        );
        h.server
            .agent_answer(
                asking,
                &request,
                Some(&tool_use),
                AgentDecision::Allow,
                None,
                None,
            )
            .unwrap();
        h.pump("done", |s| s.panes[&asking].state == AgentState::Done);
        assert!(h.dir.join("guarded.txt").exists());
    }

    #[test]
    fn slash_commands_in_the_terminal_view_answer() {
        let mut h = Harness::new("agent-slash");
        let pane = h.new_agent();
        ask(&mut h, pane, "touch typed.txt");
        h.server.input(pane, b"/always 1\r");
        h.pump("done", |s| s.panes[&pane].state == AgentState::Done);
        assert!(h.dir.join("typed.txt").exists());
        assert_eq!(
            answers(&h)[0]["response"]["updatedPermissions"][0]["type"],
            "addRules"
        );
        h.server.input(pane, b"/allow\r");
        let last = h.events(pane).pop().unwrap();
        assert_eq!(
            (last["kind"].as_str(), last["level"].as_str()),
            (Some("notice"), Some("error"))
        );
    }

    fn last_error(h: &Harness, pane: PaneId) -> String {
        h.events(pane)
            .into_iter()
            .rev()
            .find(|e| e["level"] == "error")
            .map(|e| e["text"].as_str().unwrap().to_string())
            .unwrap_or_default()
    }

    #[test]
    fn with_several_requests_open_slash_answers_need_a_number() {
        let mut h = Harness::new("agent-slash-numbers");
        let pane = h.new_agent();
        ask(&mut h, pane, "touch first.txt");
        h.server.agent_prompt(pane, "touch second.txt").unwrap();
        h.pump("second request", |s| {
            s.panes[&pane].agent.as_ref().unwrap().pending.len() == 2
        });
        let numbers: Vec<u64> = h.server.panes[&pane]
            .agent
            .as_ref()
            .unwrap()
            .pending
            .iter()
            .map(|p| p.meta.number)
            .collect();
        assert_eq!(numbers, [1, 2]);

        // Which one? Not the oldest by default.
        h.server.input(pane, b"/allow\r");
        assert!(last_error(&h, pane).contains("2 requests are open"));
        h.server.input(pane, b"/always 1\r");
        assert!(last_error(&h, pane).contains("2 requests are open"));
        h.server.input(pane, b"/allow 7\r");
        assert!(last_error(&h, pane).contains("no open request number 7"));
        assert!(answers(&h).is_empty());

        h.server.input(pane, b"/allow 2\r");
        let second = h.dir.join("second.txt");
        h.pump("second.txt", |_| second.exists());
        let pending = &h.server.panes[&pane].agent.as_ref().unwrap().pending;
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].meta.number, 1);
        // One open again: the number may be left out, and a deny reason that
        // starts with a number is still a reason.
        h.server.input(pane, b"/deny 5 files is too many\r");
        let log = h.dir.join("fake.log");
        h.pump("denied", |_| {
            std::fs::read_to_string(&log)
                .unwrap_or_default()
                .matches("\"answer\"")
                .count()
                == 2
        });
        assert!(
            h.server.panes[&pane]
                .agent
                .as_ref()
                .unwrap()
                .pending
                .is_empty()
        );
        let sent = answers(&h);
        assert_eq!(
            sent[1]["response"],
            json!({"behavior": "deny", "message": "5 files is too many"})
        );
        assert!(!h.dir.join("first.txt").exists());
    }

    #[test]
    fn the_terminal_view_allows_only_what_it_printed_in_full() {
        let mut h = Harness::new("agent-slash-review");
        let pane = h.new_agent();
        // Two lines, printed in full: /allow works and the hidden line shows.
        ask(&mut h, pane, "multi shown.txt");
        let ring = h.server.panes[&pane].ring.as_ref().unwrap().message.clone();
        assert_eq!(ring, "Bash: touch shown.txt (+1 more line)");
        assert!(
            h.server.panes[&pane]
                .screen_text(30)
                .contains("echo second line")
        );
        h.server.input(pane, b"/allow\r");
        h.pump("done", |s| s.panes[&pane].state == AgentState::Done);
        assert!(h.dir.join("shown.txt").exists());

        // Too long for the terminal: refused there, a full view allows it.
        let (request, _) = ask(&mut h, pane, "big long.txt");
        h.server.input(pane, b"/allow\r");
        assert!(last_error(&h, pane).contains("review the whole input"));
        assert!(
            h.server
                .answer_request(
                    pane,
                    &request,
                    None,
                    AgentDecision::Allow,
                    None,
                    None,
                    false
                )
                .is_err(),
            "a client that showed only the summary can't allow it"
        );
        h.server
            .answer_request(pane, &request, None, AgentDecision::Allow, None, None, true)
            .unwrap();
        h.pump("done", |s| s.panes[&pane].state == AgentState::Done);
        assert!(h.dir.join("long.txt").exists());

        // Too long to review at all: perch denies it.
        h.server.agent_prompt(pane, "huge never.txt").unwrap();
        let log = h.dir.join("fake.log");
        let denied = |_: &Server| {
            std::fs::read_to_string(&log)
                .unwrap_or_default()
                .lines()
                .filter(|l| l.contains("\"answer\""))
                .count()
                == 3
        };
        h.pump("denied", denied);
        let sent = answers(&h);
        assert_eq!(sent[2]["response"]["behavior"], "deny");
        assert!(
            h.server.panes[&pane]
                .agent
                .as_ref()
                .unwrap()
                .pending
                .is_empty()
        );
        assert!(h.events(pane).iter().any(|e| {
            e["text"]
                .as_str()
                .is_some_and(|t| t.contains("too long to review"))
        }));
        assert!(!h.dir.join("never.txt").exists());
    }

    #[test]
    fn clients_inside_panes_cannot_answer_start_or_configure_agents() {
        let mut h = Harness::new("agent-in-pane");
        let pane = h.new_agent();
        let (request, _) = ask(&mut h, pane, "touch inside.txt");
        h.attach_as(7, true);
        let answer = Command::AgentAnswer {
            pane,
            request_id: request.clone(),
            tool_use_id: None,
            decision: AgentDecision::Allow,
            suggestion: None,
            message: None,
            full_view: true,
        };
        let refused = h.server.command(7, answer).unwrap_err();
        assert!(refused.contains("inside a perch pane"), "{refused}");
        let new_agent = Command::NewAgent {
            provider: None,
            preset: Some("fake-agent".into()),
            cwd: None,
            cwd_from: None,
            model: None,
            effort: None,
            prompt: None,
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
        };
        assert!(h.server.command(7, new_agent).is_err());
        assert_eq!(h.server.panes.len(), 1, "no agent was started");

        // Typing an answer into the agent pane is refused the same way, a
        // prompt still goes through.
        h.server.client_input(7, pane, b"/allow\r", Instant::now());
        let last = h.events(pane).pop().unwrap();
        assert!(
            last["text"]
                .as_str()
                .unwrap()
                .contains("inside a perch pane")
        );

        // Presets decide what agents run: config_set is refused too.
        let mut cfg = Config::default();
        cfg.presets.clear();
        h.server.config_set(7, cfg);
        assert!(h.server.cfg.preset("fake-agent").is_some());

        assert!(answers(&h).is_empty(), "nothing reached the agent");
        assert!(!h.dir.join("inside.txt").exists());

        // The same answer from a client outside every pane works.
        h.attach_as(8, false);
        h.server
            .command(
                8,
                Command::AgentAnswer {
                    pane,
                    request_id: request,
                    tool_use_id: None,
                    decision: AgentDecision::Allow,
                    suggestion: None,
                    message: None,
                    full_view: true,
                },
            )
            .unwrap();
        h.pump("done", |s| s.panes[&pane].state == AgentState::Done);
        assert!(h.dir.join("inside.txt").exists());
    }

    #[test]
    fn agent_panes_get_no_socket_or_pane_token_when_tools_are_disabled() {
        let mut h = Harness::new("agent-env");
        h.server.cfg.agents.enabled = false;
        let pane = h.new_agent();
        h.pump("init", |s| {
            s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
        });
        let log = std::fs::read_to_string(h.dir.join("fake.log")).unwrap();
        let env: Value = log
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .find(|v| v.get("env").is_some())
            .unwrap()["env"]
            .clone();
        assert!(env.get("PERCH_SOCKET").is_none(), "{env}");
        assert!(
            h.server
                .agent_env(pane, None, Some(&h.server.panes[&pane].token))
                .iter()
                .all(|(key, _)| key != "PERCH_PANE_TOKEN")
        );
        assert_eq!(env["PERCH_PANE"], pane.to_string());
        // Its own session: tools that daemonize are still traced to it.
        assert_eq!(env["SID"], env["PID"], "{env}");
    }

    #[test]
    fn agents_load_project_settings_only_in_trusted_folders() {
        let mut h = Harness::new("agent-trust");
        let list = h.dir.join("trusted-folders.json");
        h.server.trust = super::super::trust::TrustedFolders::open(list.clone());
        let pane = h.new_agent();
        h.pump("init", |s| {
            s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
        });
        let untrusted = r#""--setting-sources", "user", "--strict-mcp-config""#;
        assert!(
            argv_lines(&h)[0].contains(untrusted),
            "{:?}",
            argv_lines(&h)
        );
        let notice = &h.events(pane)[0];
        assert_eq!(notice["kind"], "notice");
        assert!(
            notice["text"]
                .as_str()
                .unwrap()
                .contains("is not trusted in perch")
        );
        assert!(h.server.panes[&pane].meta().agent.unwrap().untrusted);

        // Not from inside a pane.
        h.attach_as(7, true);
        let refused = h
            .server
            .command(7, Command::TrustFolder { pane })
            .unwrap_err();
        assert!(refused.contains("inside a perch pane"), "{refused}");
        h.server.input_as_client(7, pane, b"/trust\r");
        assert!(!list.exists(), "nothing was trusted");

        // From a full client outside: trusted, saved, and the idle agent
        // restarts with every setting source.
        h.attach_as(8, false);
        h.server.command(8, Command::TrustFolder { pane }).unwrap();
        assert!(list.exists());
        let log = h.dir.join("fake.log");
        h.pump("restart", |_| {
            std::fs::read_to_string(&log).is_ok_and(|l| l.matches("\"argv\"").count() == 2)
        });
        let argv = argv_lines(&h);
        assert!(!argv[1].contains("--setting-sources"), "{}", argv[1]);
        assert!(!h.server.panes[&pane].meta().agent.unwrap().untrusted);

        // A new agent in the same folder loads them too, and gets no notice.
        let second = h.new_agent();
        h.pump("second init", |s| {
            s.panes[&second]
                .agent
                .as_ref()
                .unwrap()
                .session_id
                .is_some()
        });
        assert!(!argv_lines(&h)[2].contains("--setting-sources"));
        assert_eq!(h.kinds(second), ["session"]);
    }

    #[test]
    fn trust_all_folders_loads_project_settings_without_a_banner() {
        let mut h = Harness::new("agent-trust-all");
        h.server.trust =
            super::super::trust::TrustedFolders::open(h.dir.join("trusted-folders.json"));
        assert!(!h.server.cfg.agents.trust_all_folders, "off by default");
        h.server.cfg.agents.trust_all_folders = true;
        let pane = h.new_agent();
        h.pump("init", |s| {
            s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
        });
        assert!(!argv_lines(&h)[0].contains("--setting-sources"));
        assert_eq!(h.kinds(pane), ["session"], "no notice");
        assert!(!h.server.panes[&pane].meta().agent.unwrap().untrusted);
        assert!(
            !h.dir.join("trusted-folders.json").exists(),
            "nothing saved"
        );
    }

    #[test]
    fn typing_trust_in_the_terminal_view_trusts_the_folder() {
        let mut h = Harness::new("agent-trust-typed");
        h.server.trust = Default::default();
        let pane = h.new_agent();
        assert!(!h.server.trust.contains(&h.dir));
        h.server.input(pane, b"/trust\r");
        let said: Vec<String> = h
            .events(pane)
            .iter()
            .filter_map(|e| e["text"].as_str().map(String::from))
            .collect();
        assert!(said.iter().any(|t| t.starts_with("Trusted")), "{said:?}");
        assert!(h.server.trust.contains(&h.dir));
    }

    /// What the fake app-server logged under `key` (requests, answers).
    fn codex_log(h: &Harness, key: &str) -> Vec<Value> {
        std::fs::read_to_string(h.dir.join("fake.log"))
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .filter(|v| v.get(key).is_some())
            .collect()
    }

    fn codex_request(h: &Harness, method: &str) -> Vec<Value> {
        codex_log(h, "request")
            .into_iter()
            .filter(|v| v["request"] == method)
            .map(|v| v["params"].clone())
            .collect()
    }

    fn codex_decisions(h: &Harness) -> Vec<String> {
        codex_log(h, "answer")
            .iter()
            .map(|v| {
                v["answer"]["result"]["decision"]
                    .as_str()
                    .unwrap()
                    .to_string()
            })
            .collect()
    }

    fn codex_ask(h: &mut Harness, pane: PaneId, what: &str) -> String {
        h.server.agent_prompt(pane, what).unwrap();
        h.pump("approval", |s| {
            !s.panes[&pane].agent.as_ref().unwrap().pending.is_empty()
        });
        let agent = h.server.panes[&pane].agent.as_ref().unwrap();
        agent.pending[0].meta.request_id.clone()
    }

    #[test]
    fn a_codex_pane_starts_a_thread_and_streams_a_turn() {
        let mut h = Harness::new("codex-prompt");
        // The first prompt waits for the thread, then goes out as a turn.
        let pane = h.new_codex(Some("hello"));
        h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
        assert_eq!(
            h.kinds(pane),
            ["user", "session", "reasoning", "text", "turn_end"]
        );
        assert_eq!(last_text(&h, pane).as_deref(), Some("echo: hello"));
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.meta().provider, "codex");
        assert_eq!(agent.model.as_deref(), Some("fake-codex-model"));
        assert!(agent.session_id.is_some());

        assert!(codex_log(&h, "schema_error").is_empty());
        let argv = &codex_log(&h, "argv")[0]["argv"];
        assert_eq!(argv[0], "app-server");
        assert_eq!(argv[1], "-c");
        let mcp: toml::Value = toml::from_str(argv[2].as_str().unwrap()).unwrap();
        assert_eq!(
            mcp["mcp_servers"]["perch"]["args"][1].as_str(),
            Some("--pane")
        );
        assert_eq!(
            codex_log(&h, "notification")[0]["notification"],
            "initialized"
        );
        let init = &codex_request(&h, "initialize")[0];
        assert_eq!(init["capabilities"]["experimentalApi"], false);
        let start = &codex_request(&h, "thread/start")[0];
        assert_eq!(start["approvalPolicy"], "on-request");
        assert_eq!(start["sandbox"], "workspace-write");
        assert_eq!(start["approvalsReviewer"], "user");
        assert_eq!(start["cwd"], h.dir.display().to_string());
        let turn = &codex_request(&h, "turn/start")[0];
        // With where the thread's scratch folder is, once (#113).
        assert_eq!(
            turn["input"][0]["text"],
            format!("{}hello", crate::server::scratch::PROMPT_NOTE)
        );
        assert_eq!(turn["threadId"], agent.session_id.clone().unwrap().as_str());

        // Typed into the terminal view, a line is a prompt too, and the
        // screen shows the reply like a Claude pane's.
        h.server.agent_typed(pane, b"again\r", true);
        h.pump("second reply", |s| {
            s.panes[&pane].agent.as_ref().unwrap().last_id >= 9
        });
        assert_eq!(last_text(&h, pane).as_deref(), Some("echo: again"));
        let screen = h.server.panes[&pane].screen_text(40);
        assert!(screen.contains("echo: again"), "{screen}");
    }

    #[test]
    fn codex_approvals_are_answered_with_codex_decisions() {
        let mut h = Harness::new("codex-approve");
        let pane = h.new_codex(None);

        // Allow: "accept", the command runs, a second answer is refused.
        let request = codex_ask(&mut h, pane, "touch ok.txt");
        let pending = &h.server.panes[&pane].agent.as_ref().unwrap().pending[0].meta;
        assert_eq!(pending.tool_name, "shell");
        assert_eq!(pending.input["command"], "/bin/sh -c 'touch ok.txt'");
        assert_eq!(pending.tool_use_id.as_deref(), Some("call_1"));
        assert_eq!(
            h.server.panes[&pane].ring.as_ref().unwrap().kind,
            RingKind::Attention
        );
        h.server
            .agent_answer(
                pane,
                &request,
                Some("call_1"),
                AgentDecision::Allow,
                None,
                None,
            )
            .unwrap();
        h.pump("done", |s| s.panes[&pane].state == AgentState::Done);
        assert!(h.dir.join("ok.txt").exists());
        let again = h
            .server
            .agent_answer(pane, &request, None, AgentDecision::Deny, None, None)
            .unwrap_err();
        assert!(again.contains("not open"), "{again}");

        // Deny: "decline", nothing runs, the tool result is an error.
        let request = codex_ask(&mut h, pane, "touch no.txt");
        h.server
            .agent_answer(pane, &request, None, AgentDecision::Deny, None, Some("no"))
            .unwrap();
        h.pump("denied", |s| s.panes[&pane].state == AgentState::Done);
        assert!(!h.dir.join("no.txt").exists());
        let events = h.events(pane);
        let result = events
            .iter()
            .rev()
            .find(|e| e["kind"] == "tool_result")
            .unwrap();
        assert_eq!(result["is_error"], true);

        // Always: the one offered suggestion, "acceptForSession".
        let request = codex_ask(&mut h, pane, "touch always.txt");
        h.server
            .agent_answer(pane, &request, None, AgentDecision::Always, Some(0), None)
            .unwrap();
        h.pump("always", |s| s.panes[&pane].state == AgentState::Done);
        assert!(h.dir.join("always.txt").exists());

        // A file change: its diff spans lines, so only the full view allows it.
        let request = codex_ask(&mut h, pane, "patch new.txt");
        let pending = &h.server.panes[&pane].agent.as_ref().unwrap().pending[0].meta;
        assert_eq!(pending.tool_name, "apply_patch");
        assert!(pending.needs_review);
        let refused = h
            .server
            .answer_request(
                pane,
                &request,
                None,
                AgentDecision::Allow,
                None,
                None,
                false,
            )
            .unwrap_err();
        assert!(refused.contains("review"), "{refused}");
        h.server
            .agent_answer(pane, &request, None, AgentDecision::Allow, None, None)
            .unwrap();
        h.pump("patched", |s| s.panes[&pane].state == AgentState::Done);
        assert!(h.dir.join("new.txt").exists());

        assert_eq!(
            codex_decisions(&h),
            ["accept", "decline", "acceptForSession", "accept"]
        );
        assert!(codex_log(&h, "schema_error").is_empty());
    }

    #[test]
    fn a_codex_thread_resumes_after_a_daemon_restart() {
        let mut h = Harness::with_store("codex-restart");
        let pane = h.new_codex(Some("first"));
        h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
        let thread = h.server.panes[&pane]
            .agent
            .as_ref()
            .unwrap()
            .session_id
            .clone()
            .unwrap();
        let request = codex_ask(&mut h, pane, "hang");

        let mut h = h.restart();
        let (&pane, _) = h.server.panes.iter().next().expect("agent pane restored");
        let events = h.events(pane);
        let completed = events.iter().find(|e| e["kind"] == "turn_end").unwrap();
        assert_eq!(
            completed["codex_turn"],
            json!({"thread": thread.as_str(), "turn": "turn_1"})
        );
        assert!(events.iter().any(|e| e["kind"] == "decision"
            && e["behavior"] == "lost"
            && e["request_id"] == request.as_str()));
        // Waiting on a request, it starts again at once and resumes the thread.
        h.pump("resumed", |s| {
            s.panes[&pane].agent.as_ref().unwrap().codex_ready()
        });
        let resumed = codex_request(&h, "thread/resume");
        assert_eq!(resumed.len(), 1);
        assert_eq!(resumed[0]["threadId"], thread.as_str());
        assert_eq!(resumed[0]["approvalPolicy"], "on-request");
        h.server.agent_prompt(pane, "after restart").unwrap();
        h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
        assert_eq!(last_text(&h, pane).as_deref(), Some("echo: after restart"));
        let turns = codex_request(&h, "turn/start");
        assert_eq!(turns.last().unwrap()["threadId"], thread.as_str());
    }

    #[test]
    fn a_codex_thread_that_cannot_resume_starts_over() {
        let mut h = Harness::new("codex-no-rollout");
        let pane = h.new_codex(None);
        h.pump("thread", |s| {
            s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
        });
        // No turn yet, so Codex has nothing to resume from.
        let agent = h
            .server
            .panes
            .get_mut(&pane)
            .unwrap()
            .agent
            .as_deref_mut()
            .unwrap();
        agent.kill();
        h.server.agent_prompt(pane, "hi").unwrap();
        h.pump("reply", |s| s.panes[&pane].state == AgentState::Done);
        let texts: Vec<String> = h
            .events(pane)
            .iter()
            .filter(|e| e["kind"] == "notice")
            .map(|e| e["text"].as_str().unwrap().to_string())
            .collect();
        assert!(
            texts.iter().any(|t| t.contains("could not resume")),
            "{texts:?}"
        );
        assert_eq!(codex_request(&h, "thread/start").len(), 2);
        assert_eq!(last_text(&h, pane).as_deref(), Some("echo: hi"));
    }

    #[test]
    fn codex_in_an_untrusted_folder_marks_it_untrusted() {
        let mut h = Harness::new("codex-untrusted");
        let other = scratch("codex-untrusted-cwd");
        let preset = h.server.cfg.preset("fake-codex").unwrap().clone();
        let spec = h
            .server
            .agent_spec(&preset, "codex".into(), Some(other.clone()), None);
        let pane = h
            .server
            .spawn_structured("fake-codex", spec, 24, 80, None, None)
            .unwrap();
        h.pump("thread", |s| {
            s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
        });
        // Not trusted in perch: read-only, whatever the mode.
        assert_eq!(codex_request(&h, "thread/start")[0]["sandbox"], "read-only");
        let argv = &codex_log(&h, "argv")[0]["argv"];
        assert_eq!(argv[1], "-c");
        let projects = argv[2].as_str().unwrap();
        assert!(
            projects.contains(&format!(
                "\"{}\"={{trust_level=\"untrusted\"}}",
                other.display()
            )),
            "{projects}"
        );
        assert!(
            h.server.panes[&pane]
                .agent
                .as_ref()
                .unwrap()
                .meta()
                .untrusted
        );
        let notice = &h.events(pane)[0];
        assert!(notice["text"].as_str().unwrap().contains("read-only"));
    }

    #[test]
    fn agent_panes_never_fall_back_to_home() {
        let mut h = Harness::new("agent-no-home");
        let file = h.dir.join("file.txt");
        std::fs::write(&file, "").unwrap();
        for provider in ["claude", "codex"] {
            let preset = if provider == "codex" {
                "fake-codex"
            } else {
                "fake-agent"
            };
            let new = |cwd: Option<PathBuf>| Command::NewAgent {
                provider: Some(provider.into()),
                preset: Some(preset.into()),
                cwd,
                cwd_from: None,
                model: None,
                effort: None,
                prompt: None,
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
            };
            let none = h.server.command(0, new(None)).unwrap_err();
            assert!(none.contains("needs a folder"), "{none}");
            let not_dir = h.server.command(0, new(Some(file.clone()))).unwrap_err();
            assert!(not_dir.contains("is not a folder"), "{not_dir}");
            let missing = h
                .server
                .command(0, new(Some(h.dir.join("gone"))))
                .unwrap_err();
            assert!(missing.contains("is not a folder"), "{missing}");
            // Relative paths would resolve against the daemon's own folder,
            // even one that exists there.
            for relative in [".", "src", "", "~/x"] {
                let err = h.server.command(0, new(Some(relative.into()))).unwrap_err();
                assert!(err.contains("full folder path"), "{relative:?}: {err}");
            }
        }
        assert!(h.server.panes.is_empty());
        assert!(codex_log(&h, "argv").is_empty(), "nothing was started");
    }

    #[test]
    fn codex_answering_with_other_thread_settings_is_stopped() {
        let mut h = Harness::new("codex-mismatch");
        let mut preset = h.server.cfg.preset("fake-codex").unwrap().clone();
        preset.env.insert(
            "FAKE_CODEX_THREAD".into(),
            r#"{"approvalsReviewer": "auto_review"}"#.into(),
        );
        let spec = h
            .server
            .agent_spec(&preset, "codex".into(), Some(h.dir.clone()), None);
        let pane = h
            .server
            .spawn_structured("fake-codex", spec, 24, 80, None, Some("hello"))
            .unwrap();
        h.pump("stopped", |s| {
            !s.panes[&pane].agent.as_ref().unwrap().running()
        });
        let events = h.events(pane);
        assert!(events.iter().any(|e| e["kind"] == "notice"
            && e["level"] == "error"
            && e["text"].as_str().unwrap().contains("auto_review")));
        assert!(
            codex_request(&h, "turn/start").is_empty(),
            "no prompt went out"
        );
        assert!(!h.server.panes[&pane].agent.as_ref().unwrap().codex_ready());
    }

    #[test]
    fn codex_prompts_wait_for_the_running_turn() {
        let mut h = Harness::new("codex-queue");
        let pane = h.new_codex(None);
        let request = codex_ask(&mut h, pane, "touch first.txt");
        h.server.agent_prompt(pane, "second").unwrap();
        assert_eq!(codex_request(&h, "turn/start").len(), 1, "held while busy");
        h.server
            .agent_answer(pane, &request, None, AgentDecision::Allow, None, None)
            .unwrap();
        h.pump("second", |s| {
            server_last_text(s, pane).as_deref() == Some("echo: second")
        });
        assert_eq!(codex_request(&h, "turn/start").len(), 2);
    }

    #[test]
    fn codex_ctrl_c_before_the_turn_id_still_interrupts() {
        let mut h = Harness::new("codex-early-interrupt");
        let pane = h.new_codex(None);
        h.pump("thread", |s| {
            s.panes[&pane].agent.as_ref().unwrap().codex_ready()
        });
        h.server.agent_prompt(pane, "hang").unwrap();
        // turn/start is out, its answer (with the turn id) not read yet.
        h.server.agent_interrupt(pane).unwrap();
        let log = h.dir.join("fake.log");
        h.pump("interrupt", |_| {
            std::fs::read_to_string(&log)
                .unwrap_or_default()
                .contains("\"turn/interrupt\"")
        });
        assert_eq!(codex_request(&h, "turn/interrupt")[0]["turnId"], "turn_1");
    }

    #[test]
    fn titles_are_limited_in_bytes_not_characters() {
        assert!(valid_title(&"a".repeat(256)));
        assert!(valid_title(&"あ".repeat(85)));
        assert!(!valid_title(&"あ".repeat(90)));
        assert!(!valid_title(&"😀".repeat(70)));
        assert!(!valid_title(""));
        assert!(!valid_title("a\u{7}b"));
        assert!(!valid_title("abc\u{202E}def"));
        assert!(!valid_title("a\u{200B}b"));
        assert!(valid_title("\u{1F468}\u{200D}\u{1F469}"));
    }

    #[test]
    fn restart_notices_do_not_stack() {
        let note = |text: &str| json!({"kind": "notice", "level": "warn", "text": text});
        let stored = |event: Value| (1, Arc::<str>::from(event.to_string()));
        let text = "perch restarted; the next prompt resumes this session.";
        // The thread already ends with that notice: nothing new.
        let tail = vec![
            stored(json!({"kind": "text", "text": "hi"})),
            stored(note(text)),
        ];
        assert!(coalesce_restart_events(vec![note(text)], &tail).is_empty());
        // Something real came after it, or the notice differs: it is added.
        let tail = vec![
            stored(note(text)),
            stored(json!({"kind": "text", "text": "hi"})),
        ];
        assert_eq!(coalesce_restart_events(vec![note(text)], &tail).len(), 1);
        let tail = vec![stored(note("other"))];
        assert_eq!(coalesce_restart_events(vec![note(text)], &tail).len(), 1);
        // Lost permission decisions are never dropped.
        let lost = json!({"kind": "decision", "behavior": "lost"});
        let tail = vec![stored(note(text))];
        assert_eq!(
            coalesce_restart_events(vec![lost, note(text)], &tail).len(),
            1
        );
    }

    #[test]
    fn repeated_daemon_restarts_leave_one_notice() {
        let mut h = Harness::with_store("restart-notices");
        let pane = h.new_agent();
        h.pump("init", |s| {
            s.panes[&pane].agent.as_ref().unwrap().session_id.is_some()
        });
        let mut h = h.restart();
        let mut h = {
            let (&pane, _) = h.server.panes.iter().next().unwrap();
            h.pump("idle", |s| s.panes[&pane].state == AgentState::Done);
            h.restart()
        };
        let (&pane, _) = h.server.panes.iter().next().unwrap();
        let count = h
            .events(pane)
            .iter()
            .filter(|e| {
                e["text"]
                    .as_str()
                    .is_some_and(|t| t.starts_with("perch restarted"))
            })
            .count();
        assert_eq!(count, 1);
        let _ = &mut h;
    }
}
