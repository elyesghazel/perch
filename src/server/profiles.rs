//! Reusable Claude personas configured by the account that runs the daemon.

use sha2::{Digest, Sha256};
use std::fs::{DirBuilder, Metadata, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tempfile::NamedTempFile;

use crate::layout::{PaneId, inner};
use crate::proto::{AgentProfileMeta, ProfileFields};

use super::agent::{AgentPane, new_agent_id, validate_model};
use super::state::Server;

const MAX_PROFILE_BYTES: usize = 64 * 1024;
/// Most profiles listed for the composer, and so most perch creates.
pub(super) const MAX_PROFILES: usize = 64;

/// Preset arguments that could give a profile with a tool list more tools.
const WIDENING_FLAGS: &[&str] = &[
    "--tools",
    "--agent",
    "--agents",
    "--plugin-dir",
    "--plugin-url",
    "--channels",
    "--chrome",
];
const SESSION_FLAGS: &[&str] = &[
    "--continue",
    "--resume",
    "--session-id",
    "--fork-session",
    "--resume-session-at",
    "--no-session-persistence",
    "--cloud",
    "--teleport",
    "--attach",
    "--",
    "-c",
    "-r",
];

/// Claude requires an RFC 4122 UUID for a new conversation.
pub(super) fn new_session_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| format!("no random bytes: {error}"))?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

/// Where the daemon on `socket` keeps persona files.
pub(super) fn prompt_dir(socket: &Path) -> PathBuf {
    socket.with_extension("prompts")
}

/// Links an open profile session to the stable ID of its host thread.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Binding {
    /// The agent id of the thread it was mentioned in.
    pub thread: String,
    pub handle: String,
}

impl Binding {
    pub fn to_json(&self) -> Option<String> {
        serde_json::to_string(self).ok()
    }

    pub fn from_json(json: &str) -> Option<Self> {
        serde_json::from_str(json).ok()
    }

    /// Name and avatar as the profile has them now; the handle when it
    /// cannot be read.
    pub fn metadata(&self, dir: &Path) -> AgentProfileMeta {
        Profile::load(dir, &self.handle).map_or_else(
            |_| AgentProfileMeta {
                handle: self.handle.clone(),
                name: self.handle.clone(),
                avatar: None,
            },
            |profile| profile.meta(self),
        )
    }

    pub(super) fn is(&self, thread: &str, handle: &str) -> bool {
        self.thread == thread && self.handle == handle
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Profile {
    name: String,
    avatar: Option<String>,
    pub model: Option<String>,
    instructions: String,
    tools: Option<Vec<String>>,
    memory: Option<String>,
}

impl Profile {
    pub fn load(dir: &Path, handle: &str) -> Result<Self, String> {
        Self::read(dir, handle).map(|(profile, _, _)| profile)
    }

    fn read(dir: &Path, handle: &str) -> Result<(Self, Metadata, Vec<u8>), String> {
        valid_handle(handle)?;
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(dir.join(format!("{handle}.toml")))
            .map_err(|error| format!("opening profile @{handle}: {error}"))?;
        let metadata = file
            .metadata()
            .map_err(|error| format!("checking profile @{handle}: {error}"))?;
        if !metadata.is_file() {
            return Err(format!("profile @{handle} must be a regular file"));
        }
        if metadata.uid() != crate::ipc::uid() || metadata.mode() & 0o077 != 0 {
            return Err(format!(
                "profile @{handle} must be owned by the daemon user with mode 0600 or stricter"
            ));
        }
        let mut bytes = Vec::new();
        (&mut file)
            .take((MAX_PROFILE_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("reading profile @{handle}: {error}"))?;
        if bytes.len() > MAX_PROFILE_BYTES {
            return Err(format!("profile @{handle} exceeds 64 KiB"));
        }
        let text =
            std::str::from_utf8(&bytes).map_err(|_| format!("profile @{handle} must be UTF-8"))?;
        // A TOML error can quote the source. Keep private profile contents out of replies.
        let profile: Self = toml::from_str(text)
            .map_err(|_| format!("profile @{handle} has invalid TOML or fields"))?;
        profile.validate(handle)?;
        Ok((profile, metadata, bytes))
    }

    fn validate(&self, handle: &str) -> Result<(), String> {
        if !valid_label(&self.name, 80)
            || self.avatar.as_deref().is_some_and(|s| !valid_label(s, 16))
        {
            return Err(format!(
                "profile @{handle} needs a name and a short text avatar"
            ));
        }
        if self.instructions.trim().is_empty() {
            return Err(format!("profile @{handle} needs instructions"));
        }
        if let Some(tools) = &self.tools
            && (tools.len() > 64
                || tools.iter().any(|tool| {
                    tool.len() > 48
                        || !tool.as_bytes().first().is_some_and(u8::is_ascii_uppercase)
                        || !tool.bytes().all(|b| b.is_ascii_alphanumeric())
                }))
        {
            return Err(format!(
                "profile @{handle} tools must be Claude built-in tool names"
            ));
        }
        Ok(())
    }

    pub fn tools(&self) -> Option<&[String]> {
        self.tools.as_deref()
    }

    /// Drop tools outside `limit`. Return whether the profile would have given more.
    pub fn keep_within(&mut self, limit: &[String]) -> bool {
        let Some(tools) = &mut self.tools else {
            self.tools = Some(limit.to_vec());
            return true;
        };
        let before = tools.len();
        tools.retain(|tool| limit.contains(tool));
        tools.len() != before
    }

    fn fields(self) -> ProfileFields {
        ProfileFields {
            name: self.name,
            avatar: self.avatar,
            model: self.model,
            instructions: self.instructions,
            tools: self.tools,
            memory: self.memory,
        }
    }

    pub fn meta(&self, binding: &Binding) -> AgentProfileMeta {
        self.listed(&binding.handle)
    }

    /// What clients may know of the profile `handle`.
    pub fn listed(&self, handle: &str) -> AgentProfileMeta {
        AgentProfileMeta {
            handle: handle.into(),
            name: self.name.clone(),
            avatar: self.avatar.clone(),
        }
    }

    pub fn validate_program(&self, program: &[String]) -> Result<(), String> {
        for arg in program.iter().skip(1) {
            let flag = arg.split_once('=').map_or(arg.as_str(), |(flag, _)| flag);
            let short_session_flag = flag.strip_prefix('-').is_some_and(|short| {
                !short.starts_with('-') && (short.contains('c') || short.contains('r'))
            });
            if SESSION_FLAGS.contains(&flag) || short_session_flag {
                return Err(
                    "perch selects the session for a profile; remove session flags from the preset"
                        .into(),
                );
            }
            if self.tools.is_some() && WIDENING_FLAGS.contains(&flag) {
                return Err(format!(
                    "the preset's command has {flag}, which could widen a profile's tools"
                ));
            }
        }
        Ok(())
    }

    /// Keep the persona text in a private file for the child to read. A
    /// command line is visible to other users of the machine.
    pub fn launch(&self, runtime: &Path, argv: &mut Vec<String>) -> Result<NamedTempFile, String> {
        let write_prompt = || -> std::io::Result<NamedTempFile> {
            DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(runtime)?;
            let mut file = tempfile::Builder::new()
                .prefix("profile-prompt-")
                .tempfile_in(runtime)?;
            file.write_all(self.instructions.as_bytes())?;
            if let Some(memory) = &self.memory {
                file.write_all(b"\n\nProfile memory:\n")?;
                file.write_all(memory.as_bytes())?;
            }
            Ok(file)
        };
        let file = write_prompt().map_err(|error| format!("preparing profile prompt: {error}"))?;
        let path = file
            .path()
            .to_str()
            .ok_or("profile runtime path is not UTF-8")?;
        argv.extend([
            "--append-system-prompt-file".into(),
            path.into(),
            "--system-prompt-snapshot=off".into(),
        ]);
        if let Some(tools) = &self.tools {
            argv.extend(["--tools".into(), tools.join(",")]);
            // `--tools` names built-in tools only; a limited profile gets no
            // MCP servers either.
            if !argv.iter().any(|a| a == "--strict-mcp-config") {
                argv.push("--strict-mcp-config".into());
            }
        }
        Ok(file)
    }
}

/// Profiles hold trusted instructions and tool lists: they are read and
/// written for clients only where perch can tell a pane from a client.
fn editable() -> Result<(), String> {
    if cfg!(target_os = "linux") {
        Ok(())
    } else {
        Err("editing profiles needs Linux peer process verification".into())
    }
}

/// How many profile files `dir` holds, readable or not.
fn profile_files(dir: &Path) -> usize {
    std::fs::read_dir(dir).map_or(0, |entries| {
        entries
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".toml"))
            .count()
    })
}

fn valid_handle(handle: &str) -> Result<(), String> {
    if handle.is_empty()
        || handle.len() > 48
        || !handle.as_bytes()[0].is_ascii_lowercase()
        || !handle
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err("profile handles start with a lowercase letter and use a-z, 0-9 and -".into());
    }
    Ok(())
}

/// A revision identifies both the contents and the file that held them.
fn profile_rev(metadata: &Metadata, bytes: &[u8]) -> String {
    let mut hash = Sha256::new();
    hash.update(metadata.dev().to_le_bytes());
    hash.update(metadata.ino().to_le_bytes());
    hash.update(metadata.ctime().to_le_bytes());
    hash.update(metadata.ctime_nsec().to_le_bytes());
    hash.update(bytes);
    format!("{:x}", hash.finalize())
}

/// All daemons that share a profile directory must serialize its mutations.
fn profile_write_lock(dir: &Path) -> Result<crate::config::ConfigWriteLock, String> {
    crate::config::config_write_lock(&dir.join(".write.toml"))
        .map_err(|error| format!("locking profiles: {error:#}"))
}

/// The file text of an edited profile, checked as `Profile::load` checks it.
fn profile_file(handle: &str, fields: ProfileFields) -> Result<String, String> {
    let ProfileFields {
        name,
        avatar,
        model,
        instructions,
        tools,
        memory,
    } = fields;
    let profile = Profile {
        name,
        avatar,
        model,
        instructions,
        tools,
        memory,
    };
    profile.validate(handle)?;
    validate_model(profile.model.as_deref())?;
    let text = toml::to_string(&profile.fields())
        .map_err(|_| format!("profile @{handle} could not be written as TOML"))?;
    if text.len() > MAX_PROFILE_BYTES {
        return Err(format!("profile @{handle} exceeds 64 KiB"));
    }
    Ok(text)
}

fn valid_label(text: &str, max_chars: usize) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= max_chars
        && !text.chars().any(|c| {
            c.is_control()
                || matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

impl Server {
    /// What profile `handle` holds, for its editor.
    pub(super) fn profile_get(&self, handle: &str) -> Result<(ProfileFields, String), String> {
        editable()?;
        let (profile, metadata, bytes) = Profile::read(&self.profile_dir, handle)?;
        Ok((profile.fields(), profile_rev(&metadata, &bytes)))
    }

    fn check_profile_rev(&self, handle: &str, rev: Option<&str>) -> Result<(), String> {
        let (_, current_rev) = self.profile_get(handle)?;
        if rev != Some(current_rev.as_str()) {
            return Err(format!(
                "profile @{handle} changed since you opened it; open it again"
            ));
        }
        Ok(())
    }

    /// Write profile `handle`. Open sessions of it take the change at their
    /// next start. A hand-written file loses its comments.
    pub(super) fn profile_save(
        &mut self,
        handle: &str,
        fields: ProfileFields,
        create: bool,
        rev: Option<&str>,
    ) -> Result<(), String> {
        editable()?;
        valid_handle(handle)?;
        let text = profile_file(handle, fields)?;
        let dir = &self.profile_dir;
        let path = dir.join(format!("{handle}.toml"));
        let failed = |error: std::io::Error| format!("saving profile @{handle}: {error}");
        if !create && !dir.is_dir() {
            return Err(format!("there is no profile @{handle}"));
        }
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .map_err(failed)?;
        let _lock = profile_write_lock(dir)?;
        let exists = path.symlink_metadata().is_ok();
        if create && exists {
            return Err(format!("a profile @{handle} already exists"));
        }
        if !create && !exists {
            return Err(format!("there is no profile @{handle}"));
        }
        // An edit of an older read would undo what changed since, such as a
        // tool taken away on another device.
        if !create {
            self.check_profile_rev(handle, rev)?;
        }
        if create && profile_files(dir) >= MAX_PROFILES {
            return Err(format!("perch keeps at most {MAX_PROFILES} profiles"));
        }
        // Written beside the target and renamed over it: never half a file.
        let mut file = tempfile::Builder::new()
            .prefix(".profile-")
            .permissions(std::fs::Permissions::from_mode(0o600))
            .tempfile_in(dir)
            .map_err(failed)?;
        file.write_all(text.as_bytes()).map_err(failed)?;
        file.as_file().sync_all().map_err(failed)?;
        if create {
            file.persist_noclobber(&path)
        } else {
            file.persist(&path)
        }
        .map_err(|error| failed(error.error))?;
        // The rename is only durable once the folder is.
        std::fs::File::open(dir)
            .and_then(|dir| dir.sync_all())
            .map_err(failed)?;
        Ok(())
    }

    /// Delete profile `handle`. Its open sessions run on until they stop;
    /// without the file they do not start again.
    pub(super) fn profile_delete(&mut self, handle: &str, rev: &str) -> Result<(), String> {
        editable()?;
        valid_handle(handle)?;
        let dir = &self.profile_dir;
        if !dir.is_dir() {
            return Err(format!("there is no profile @{handle}"));
        }
        let _lock = profile_write_lock(dir)?;
        self.check_profile_rev(handle, Some(rev))?;
        std::fs::remove_file(dir.join(format!("{handle}.toml")))
            .and_then(|()| std::fs::File::open(dir)?.sync_all())
            .map_err(|error| format!("deleting profile @{handle}: {error}"))
    }

    /// The open session `handle` has in the thread with agent id `thread`.
    pub(super) fn profile_pane(&self, thread: &str, handle: &str) -> Option<PaneId> {
        self.panes.iter().find_map(|(&id, pane)| {
            pane.agent
                .as_deref()
                .and_then(|agent| agent.profile.as_ref())
                .is_some_and(|binding| binding.is(thread, handle))
                .then_some(id)
        })
    }

    /// The session of `handle` in `thread`: the open pane, else the closed
    /// one brought back, else a new one.
    pub(super) fn profile_session(
        &mut self,
        thread: PaneId,
        handle: &str,
    ) -> Result<PaneId, String> {
        let host = self.active_agent_mut(thread)?;
        let thread_id = host.id.clone();
        let dir = host
            .spec
            .workdir()
            .ok_or("the thread's folder is missing")?;
        let wi = self.ws_of(thread).ok_or("the thread is not open")?;
        let profile = Profile::load(&self.profile_dir, handle)?;
        if let Some(id) = self.profile_pane(&thread_id, handle) {
            return Ok(id);
        }
        let area = inner(self.nominal(wi));
        let size = (area.height.max(10), area.width.max(20));
        if let Some(pane) = self.reopen_profile(&thread_id, handle, size)? {
            if let Some(session) = self.panes.get_mut(&pane) {
                session.parent = Some(thread);
            }
            self.place_profile(wi, thread, pane);
            self.agent_emit(
                pane,
                vec![json!({
                    "kind": "notice",
                    "level": "info",
                    "text": format!("@{handle} is back in this thread; the prompt resumes its session."),
                })],
            );
            return Ok(pane);
        }

        let (preset, mut spec) = self.resolve_agent(
            Some("claude".into()),
            None,
            Some(dir),
            profile.model.clone(),
        )?;
        spec.validate()?;
        self.decide_folder_trust(&mut spec);
        let binding = Binding {
            thread: thread_id,
            handle: handle.into(),
        };
        let meta = profile.meta(&binding);
        let mut agent = AgentPane::new(new_agent_id()?, spec);
        agent.preset = preset.clone();
        agent.profile = Some(binding);
        agent.profile_meta = Some(meta.clone());
        agent.links.tool_limit = profile.tools.clone();
        agent.links.tool_limit_known = true;
        let pane = self.spawn_structured_agent(
            &preset,
            agent,
            size,
            Some(thread),
            Some(&profile),
            Vec::new(),
        )?;
        self.place_profile(wi, thread, pane);
        Ok(pane)
    }

    fn place_profile(&mut self, wi: usize, thread: PaneId, pane: PaneId) {
        self.continue_split(wi, thread, pane);
        self.spawned(pane, wi, false, true);
    }

    /// Bring back the closed session `handle` has in `thread`, if there is
    /// one: the same agent, history and session id. Its settings are checked
    /// again like at a daemon restart.
    fn reopen_profile(
        &mut self,
        thread: &str,
        handle: &str,
        size: (u16, u16),
    ) -> Result<Option<PaneId>, String> {
        let binding = Binding {
            thread: thread.into(),
            handle: handle.into(),
        };
        let found = self
            .store
            .as_mut()
            .zip(binding.to_json())
            .and_then(|(store, json)| store.closed_profile_agent(&json));
        let Some(stored) = found else {
            return Ok(None);
        };
        let agent = stored.id.clone();
        let rebuilt = self.rebuild_agent(stored, size)?;
        let active_ms = self.wall_ms();
        let state = &mut self.agent_mut(rebuilt.pane)?.links;
        state.archived = false;
        state.settled = false;
        state.last_activity_ms = Some(active_ms);
        let links = serde_json::to_string(state).ok();
        let saved = self
            .store
            .as_mut()
            .zip(links)
            .is_some_and(|(store, links)| store.reopen_profile(&agent, &links));
        if !saved {
            self.panes.remove(&rebuilt.pane);
            return Err("the profile session could not be reopened in the store".into());
        }
        self.agent_emit(rebuilt.pane, rebuilt.notes);
        Ok(Some(rebuilt.pane))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;
    use crate::proto::{Command, Request, ThreadAction};
    use crate::server::agent_panes::tests::Harness;
    use crate::server::store::Store;

    const REVIEWER: &str = r#"
name = "Reviewer"
avatar = "R"
model = "haiku"
instructions = "Review only. SECRET-PERSONA"
tools = ["Read", "Grep"]
memory = "Tabs, not spaces."
"#;

    fn write(h: &Harness, handle: &str, text: &str) {
        std::fs::create_dir_all(&h.server.profile_dir).unwrap();
        write_private(&h.server.profile_dir.join(format!("{handle}.toml")), text);
    }

    fn write_private(path: &Path, text: &str) {
        OpenOptions::new()
            .mode(0o600)
            .write(true)
            .create(true)
            .truncate(true)
            .open(path)
            .unwrap()
            .write_all(text.as_bytes())
            .unwrap();
    }

    fn harness(name: &str) -> Harness {
        let h = Harness::with_store(name);
        write(&h, "reviewer", REVIEWER);
        h
    }

    fn mention(h: &mut Harness, thread: PaneId, text: &str) -> Result<PaneId, String> {
        let pane = h.server.profile_mention(thread, "reviewer".into(), text)?;
        let want = format!("echo: {text}");
        h.pump("the profile's answer", |s| {
            let agent = s.panes[&pane].agent.as_deref().unwrap();
            !agent.busy
                && agent
                    .in_memory(0, 10_000)
                    .unwrap()
                    .iter()
                    .any(|(_, json)| json.contains(&want))
        });
        Ok(pane)
    }

    fn log(h: &Harness, key: &str) -> Vec<Value> {
        std::fs::read_to_string(h.dir.join("fake.log"))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter(|entry| entry.get(key).is_some())
            .collect()
    }

    /// The command lines of the profile processes, oldest first.
    fn launches(h: &Harness) -> Vec<Vec<String>> {
        log(h, "argv")
            .into_iter()
            .map(|e| serde_json::from_value::<Vec<String>>(e["argv"].clone()).unwrap())
            .filter(|argv| argv.iter().any(|a| a == "--append-system-prompt-file"))
            .collect()
    }

    fn after<'a>(argv: &'a [String], flag: &str) -> Option<&'a str> {
        let i = argv.iter().position(|a| a == flag)?;
        argv.get(i + 1).map(String::as_str)
    }

    fn session(h: &Harness, pane: PaneId) -> String {
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        agent.session_id.clone().expect("a session id")
    }

    fn resumes(argv: &[String], session: &str) -> bool {
        argv.iter().any(|a| *a == format!("--resume={session}"))
    }

    #[test]
    fn a_mention_starts_the_profile_and_a_second_one_reuses_it() {
        let mut h = harness("profile-start");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        assert_ne!(pane, thread);
        assert_eq!(h.server.ws_of(pane), h.server.ws_of(thread));
        let meta = h.server.panes[&pane].agent.as_deref().unwrap().meta();
        let profile = meta.profile.clone().unwrap();
        assert_eq!(
            (profile.handle.as_str(), profile.name.as_str()),
            ("reviewer", "Reviewer")
        );
        // The persona is never on the wire or the command line.
        assert!(!serde_json::to_string(&meta).unwrap().contains("SECRET"));
        let argv = launches(&h).pop().unwrap();
        assert!(!argv.join(" ").contains("SECRET"), "{argv:?}");
        assert_eq!(after(&argv, "--tools"), Some("Read,Grep"));
        assert_eq!(after(&argv, "--model"), Some("haiku"));
        assert!(argv.iter().any(|a| a == "--strict-mcp-config"));
        let prompt = log(&h, "system_prompt").pop().unwrap();
        assert_eq!(prompt["mode"], "0o600");
        let prompt = prompt["system_prompt"].as_str().unwrap();
        assert!(prompt.contains("SECRET-PERSONA") && prompt.contains("Tabs, not spaces."));

        assert_eq!(mention(&mut h, thread, "second").unwrap(), pane);
        assert_eq!(launches(&h).len(), 1);
    }

    #[test]
    fn each_thread_has_its_own_session_and_a_closed_one_resumes() {
        let mut h = harness("profile-threads");
        let one = h.new_agent();
        let two = h.new_agent();
        let a = mention(&mut h, one, "in one").unwrap();
        let b = mention(&mut h, two, "in two").unwrap();
        assert_ne!(a, b);
        let (session_a, session_b) = (session(&h, a), session(&h, b));
        assert_ne!(session_a, session_b);
        assert_eq!(
            launches(&h)
                .iter()
                .map(|argv| argv
                    .iter()
                    .find_map(|arg| arg.strip_prefix("--session-id="))
                    .unwrap())
                .collect::<Vec<_>>(),
            [&session_a, &session_b]
        );
        let id_a = h.server.panes[&a].agent.as_deref().unwrap().id.clone();

        h.server.command(0, Command::Close { pane: a }).unwrap();
        assert!(!h.server.panes.contains_key(&a));
        let again = mention(&mut h, one, "back").unwrap();
        let agent = h.server.panes[&again].agent.as_deref().unwrap();
        assert_eq!(agent.id, id_a);
        assert_eq!(h.server.panes[&again].parent, Some(one));
        assert_eq!(h.server.ws_of(again), h.server.ws_of(one));
        let argv = launches(&h).pop().unwrap();
        assert!(resumes(&argv, &session_a), "{argv:?}");
        assert_eq!(after(&argv, "--tools"), Some("Read,Grep"));
        assert_eq!(session(&h, again), session_a);
    }

    #[test]
    fn settling_the_thread_closes_its_profile_and_a_mention_resumes_it() {
        let mut h = harness("profile-settle");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "look").unwrap();
        let id = h.server.panes[&pane].agent.as_deref().unwrap().id.clone();
        let host = h.server.panes[&thread].agent.as_deref().unwrap().id.clone();
        h.server
            .thread_action(thread, &host, crate::proto::ThreadAction::Settle)
            .unwrap();
        assert!(!h.server.panes.contains_key(&pane));
        let again = mention(&mut h, thread, "back").unwrap();
        assert_eq!(h.server.panes[&again].agent.as_deref().unwrap().id, id);
        assert_eq!(h.server.panes[&again].parent, Some(thread));
    }

    #[test]
    fn a_resumed_session_gains_no_tools_from_an_edit_or_a_new_profile_of_its_name() {
        let mut h = harness("profile-ceiling");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        let session_id = session(&h, pane);
        h.server.command(0, Command::Close { pane }).unwrap();
        let (_, rev) = h.server.profile_get("reviewer").unwrap();
        h.server.profile_delete("reviewer", &rev).unwrap();
        write(&h, "reviewer", "name = \"New\"\ninstructions = \"x\"\n");
        let again = mention(&mut h, thread, "second").unwrap();
        let argv = launches(&h).pop().unwrap();
        assert!(resumes(&argv, &session_id), "{argv:?}");
        assert_eq!(after(&argv, "--tools"), Some("Read,Grep"));
        assert!(argv.iter().any(|a| a == "--strict-mcp-config"));
        let events = h.server.panes[&again].agent.as_deref().unwrap();
        let events = events.in_memory(0, 10_000).unwrap();
        assert!(
            events
                .iter()
                .any(|(_, e)| e.contains("keeps the tool limit"))
        );
    }

    #[test]
    fn a_session_without_a_recorded_tool_limit_never_resumes() {
        let mut h = harness("profile-unrecorded");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        session(&h, pane);
        let links = &mut h.server.agent_mut(pane).unwrap().links;
        links.tool_limit = None;
        links.tool_limit_known = false;
        h.server.save_links(pane);
        h.server.command(0, Command::Close { pane }).unwrap();
        let before = launches(&h).len();
        let refused = mention(&mut h, thread, "second").unwrap_err();
        assert!(refused.contains("new thread"), "{refused}");
        assert_eq!(launches(&h).len(), before);
    }

    #[test]
    fn a_profile_session_survives_a_restart_with_its_limits() {
        let mut h = harness("profile-restart");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "before").unwrap();
        let session_id = session(&h, pane);
        let thread_id = h.server.panes[&thread].agent.as_deref().unwrap().id.clone();
        let mut h = h.restart();
        let find = |h: &Harness, profile: bool| {
            *h.server
                .panes
                .iter()
                .find(|(_, p)| {
                    let a = p.agent.as_deref().unwrap();
                    a.profile.is_some() == profile && (profile || a.id == thread_id)
                })
                .unwrap()
                .0
        };
        let (thread, pane) = (find(&h, false), find(&h, true));
        assert_eq!(h.server.panes[&pane].label.as_deref(), Some("Reviewer"));
        assert_eq!(h.server.ws_of(thread), h.server.ws_of(pane));
        assert_eq!(h.server.panes[&pane].parent, Some(thread));
        assert_eq!(mention(&mut h, thread, "after").unwrap(), pane);
        let argv = launches(&h).pop().unwrap();
        assert!(resumes(&argv, &session_id), "{argv:?}");
        assert_eq!(after(&argv, "--tools"), Some("Read,Grep"));
    }

    #[test]
    fn a_session_whose_profile_is_gone_or_broken_does_not_start() {
        let mut h = harness("profile-broken");
        let thread = h.new_agent();
        mention(&mut h, thread, "before").unwrap();
        let mut h = h.restart();
        let pane = *h
            .server
            .panes
            .iter()
            .find(|(_, p)| p.agent.as_deref().unwrap().profile.is_some())
            .unwrap()
            .0;
        let started = launches(&h).len();
        write(
            &h,
            "reviewer",
            "instructions = \"SECRET-PERSONA\"\nnope = 1",
        );
        let error = h.server.agent_prompt(pane, "go").unwrap_err();
        assert!(
            error.contains("@reviewer") && !error.contains("SECRET"),
            "{error}"
        );
        std::fs::remove_file(h.server.profile_dir.join("reviewer.toml")).unwrap();
        assert!(h.server.agent_prompt(pane, "go").is_err());
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert!(!agent.running());
        assert_eq!(launches(&h).len(), started);
    }

    #[test]
    fn profile_sessions_stay_on_claude_and_mentions_come_from_outside_panes() {
        let mut h = harness("profile-refusals");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        let error = h.server.agent_handoff(pane, "codex", false).unwrap_err();
        assert!(error.contains("profile"), "{error}");
        assert!(
            h.server
                .profile_mention(pane, "reviewer".into(), "x")
                .is_err()
        );
        assert!(
            h.server
                .profile_mention(thread, "reviewer".into(), " ")
                .is_err()
        );
        assert!(
            h.server
                .profile_mention(thread, "../x".into(), "x")
                .is_err()
        );
        assert!(
            Request::ProfileMention {
                thread,
                handle: "reviewer".into(),
                text: "x".into()
            }
            .refused_in_pane()
        );
    }

    #[test]
    fn a_profile_rejects_input_from_panes_on_every_prompt_path() {
        let mut h = harness("profile-input");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        h.attach_as(1, true);
        let error = h
            .server
            .command(
                1,
                Command::AgentPrompt {
                    pane,
                    text: "structured".into(),
                },
            )
            .unwrap_err();
        assert!(error.contains("only a client outside"));
        let reply = h.server.request(Request::Send {
            from: None,
            token: None,
            pane,
            text: "legacy".into(),
            enter: true,
            in_pane: true,
        });
        assert_eq!(reply["ok"], false);
        h.server.input_as_client(1, pane, b"staged");
        h.server.input(pane, b"\r");
        let users = h
            .events(pane)
            .into_iter()
            .filter(|event| event["kind"] == "user")
            .count();
        assert_eq!(users, 1);
        assert_eq!(mention(&mut h, thread, "outside").unwrap(), pane);
    }

    #[test]
    fn a_profile_in_the_archive_keeps_its_session_when_closed_and_mentioned() {
        let mut h = harness("profile-archive");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        let original = session(&h, pane);
        let agent_id = h.server.panes[&pane].agent.as_ref().unwrap().id.clone();
        h.server
            .thread_action(pane, &agent_id, ThreadAction::Archive)
            .unwrap();
        assert!(h.server.ws_of(pane).is_none());
        let error = h
            .server
            .profile_mention(thread, "reviewer".into(), "wait")
            .unwrap_err();
        assert!(error.contains("restore the archived thread"), "{error}");
        assert_eq!(launches(&h).len(), 1);
        h.server.command(0, Command::Close { pane }).unwrap();
        let reopened = mention(&mut h, thread, "back").unwrap();
        assert_eq!(h.server.ws_of(reopened), h.server.ws_of(thread));
        assert_eq!(session(&h, reopened), original);
        let h = h.restart();
        let pane = h
            .server
            .panes
            .values()
            .find(|p| p.agent.as_ref().is_some_and(|a| a.id == agent_id))
            .unwrap();
        assert!(!pane.agent.as_ref().unwrap().links.archived);
    }

    #[test]
    fn a_profile_discards_output_from_the_wrong_conversation() {
        let mut h = harness("profile-mismatch");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        let original = session(&h, pane);
        h.server.command(0, Command::Close { pane }).unwrap();
        h.server
            .cfg
            .presets
            .iter_mut()
            .find(|p| p.name == "fake-agent")
            .unwrap()
            .env
            .insert("FAKE_WRONG_RESUME".into(), "1".into());
        let pane = h
            .server
            .profile_mention(thread, "reviewer".into(), "try again")
            .unwrap();
        h.pump("wrong profile session is stopped", |server| {
            !server.panes[&pane].agent.as_ref().unwrap().running()
        });
        assert_eq!(session(&h, pane), original);
        assert!(
            h.events(pane)
                .iter()
                .any(|e| e["text"] == "Claude reported a different or missing profile session ID.")
        );
        assert!(
            !h.events(pane)
                .iter()
                .any(|e| e["text"] == "echo: try again")
        );
    }

    #[test]
    fn a_legacy_store_reader_cannot_start_a_profile_as_plain_claude() {
        let mut h = harness("profile-rollback");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        let store = h.server.store.as_ref().unwrap();
        let mut spec = agent.spec.clone();
        spec.provider = store
            .db
            .query_row(
                "SELECT provider FROM agents WHERE id = ?1",
                [&agent.id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(spec.validate().unwrap_err().contains("not supported"));
    }

    #[test]
    fn an_old_closed_profile_session_keeps_its_session_id_only() {
        let mut h = harness("profile-prune");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        let session_id = session(&h, pane);
        h.server.command(0, Command::Close { pane }).unwrap();
        let path = Store::path(&h.dir, "test");
        h.server
            .store
            .as_mut()
            .unwrap()
            .db
            .execute(
                "UPDATE agents SET closed_ms = 1 WHERE closed_ms IS NOT NULL",
                [],
            )
            .unwrap();
        let thread_id = h.server.panes[&thread].agent.as_deref().unwrap().id.clone();
        let binding = Binding {
            thread: thread_id,
            handle: "reviewer".into(),
        }
        .to_json()
        .unwrap();
        let mut store = Store::open(&path).unwrap();
        let closed = store.closed_profile_agent(&binding).unwrap();
        assert_eq!(closed.session_id.as_deref(), Some(session_id.as_str()));
        assert_eq!(store.event_count(&closed.id), 0);
        // Once its thread is gone for good, so is the session.
        h.server
            .command(0, Command::Close { pane: thread })
            .unwrap();
        store
            .db
            .execute(
                "UPDATE agents SET closed_ms = 1 WHERE closed_ms IS NOT NULL",
                [],
            )
            .unwrap();
        drop(store);
        let mut store = Store::open(&path).unwrap();
        assert!(store.closed_profile_agent(&binding).is_none());
    }

    #[test]
    fn a_session_that_cannot_be_saved_does_not_run() {
        let mut h = harness("profile-unsaved");
        let thread = h.new_agent();
        let failed_pane = h.server.next_pane();
        h.server
            .store
            .as_mut()
            .unwrap()
            .db
            .execute_batch(
                "CREATE TRIGGER refuse BEFORE INSERT ON agents WHEN new.profile IS NOT NULL
                 BEGIN SELECT RAISE(ABORT, 'full'); END;",
            )
            .unwrap();
        let error = h
            .server
            .profile_mention(thread, "reviewer".into(), "go")
            .unwrap_err();
        assert!(error.contains("could not be saved"), "{error}");
        assert_eq!(h.server.panes.len(), 1);
        assert_ne!(h.server.next_pane(), failed_pane);
    }

    #[test]
    fn a_profile_requires_history_storage() {
        let mut h = harness("profile-without-store");
        let thread = h.new_agent();
        h.server.store = None;
        let error = h
            .server
            .profile_mention(thread, "reviewer".into(), "go")
            .unwrap_err();
        assert!(error.contains("history storage"), "{error}");
        assert_eq!(h.server.panes.len(), 1);
    }

    #[test]
    fn a_preset_cannot_widen_a_profiles_tools() {
        let h = harness("profile-widen");
        let profile = Profile::load(&h.server.profile_dir, "reviewer").unwrap();
        for arg in ["--tools", "--tools=Bash", "--plugin-dir", "--agents"] {
            let argv = vec!["claude".to_string(), arg.to_string()];
            let error = profile.validate_program(&argv).unwrap_err();
            assert!(error.contains("widen"), "{error}");
        }
        for arg in [
            "--continue",
            "-c",
            "-pc",
            "--resume=other",
            "-rother",
            "--session-id",
            "--fork-session",
            "--",
        ] {
            let argv = vec!["claude".to_string(), arg.to_string()];
            assert!(
                profile
                    .validate_program(&argv)
                    .unwrap_err()
                    .contains("perch selects"),
                "{arg}"
            );
        }
    }

    #[test]
    fn profile_files_are_checked() {
        let dir: PathBuf = Harness::new("profile-files").dir.join("p");
        std::fs::create_dir_all(&dir).unwrap();
        let load = |text: &str| {
            write_private(&dir.join("a.toml"), text);
            Profile::load(&dir, "a")
        };
        let base = "name = \"A\"\ninstructions = \"i\"\n";
        assert!(load(base).is_ok());
        assert!(load("name = \"A\"").is_err());
        assert!(load(&format!("{base}extra = 1")).is_err());
        assert!(load(&format!("{base}tools = [\"Bash(rm *)\"]")).is_err());
        assert!(load(&format!("{base}tools = [\"--x\"]")).is_err());
        assert!(load("name = \"A\\u202e\"\ninstructions = \"i\"").is_err());
        assert!(
            load(&format!(
                "{base}memory = \"{}\"",
                "x".repeat(MAX_PROFILE_BYTES)
            ))
            .is_err()
        );
        std::fs::set_permissions(dir.join("a.toml"), std::fs::Permissions::from_mode(0o644))
            .unwrap();
        assert!(Profile::load(&dir, "a").unwrap_err().contains("mode 0600"));
        std::fs::write(dir.join("real"), base).unwrap();
        std::os::unix::fs::symlink(dir.join("real"), dir.join("link.toml")).unwrap();
        assert!(Profile::load(&dir, "link").is_err());
        for handle in ["", "A", "../a", "a/b", "-a"] {
            assert!(Profile::load(&dir, handle).is_err(), "{handle}");
        }
    }

    fn fields(name: &str) -> ProfileFields {
        ProfileFields {
            name: name.into(),
            avatar: Some("R".into()),
            model: Some("haiku".into()),
            instructions: "Review only.\nSECRET-PERSONA \"\"\" '''".into(),
            tools: Some(vec!["Read".into(), "Grep".into()]),
            memory: None,
        }
    }

    #[test]
    fn a_saved_profile_is_private_and_reads_back() {
        let mut h = Harness::new("profile-save");
        h.server.profile_dir = h.dir.join("profiles");
        h.server
            .profile_save("reviewer", fields("Reviewer"), true, None)
            .unwrap();
        let path = h.server.profile_dir.join("reviewer.toml");
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&path), 0o600);
        assert_eq!(mode(&h.server.profile_dir), 0o700);
        assert_eq!(
            h.server.profile_get("reviewer").unwrap().0,
            fields("Reviewer")
        );
        assert_eq!(h.server.profile_list()[0].handle, "reviewer");

        let taken = h
            .server
            .profile_save("reviewer", fields("Other"), true, None);
        assert!(taken.unwrap_err().contains("already exists"));
        for rev in [None, Some("stale")] {
            let refused = h
                .server
                .profile_save("reviewer", fields("Other"), false, rev);
            assert!(refused.unwrap_err().contains("changed since"));
        }
        let (_, rev) = h.server.profile_get("reviewer").unwrap();
        h.server
            .profile_save("reviewer", fields("Other"), false, Some(&rev))
            .unwrap();
        assert_eq!(h.server.profile_get("reviewer").unwrap().0.name, "Other");
        assert_eq!(mode(&path), 0o600);
        assert_eq!(profile_files(&h.server.profile_dir), 1);

        let (_, rev) = h.server.profile_get("reviewer").unwrap();
        h.server.profile_delete("reviewer", &rev).unwrap();
        assert!(h.server.profile_list().is_empty());
        assert!(h.server.profile_delete("reviewer", &rev).is_err());
        let gone = h
            .server
            .profile_save("reviewer", fields("Back"), false, Some(&rev));
        assert!(gone.unwrap_err().contains("no profile"));
    }

    #[test]
    fn profile_writes_share_a_lock_and_delete_confirms_the_same_file() {
        let mut a = Harness::new("profile-write-a");
        let mut b = Harness::new("profile-write-b");
        b.server.profile_dir = a.server.profile_dir.clone();
        a.server
            .profile_save("reviewer", fields("Reviewer"), true, None)
            .unwrap();
        let (_, rev) = a.server.profile_get("reviewer").unwrap();
        let lock = profile_write_lock(&a.server.profile_dir).unwrap();
        assert!(
            b.server
                .profile_save("reviewer", fields("Other"), false, Some(&rev))
                .unwrap_err()
                .contains("busy")
        );
        assert!(
            b.server
                .profile_save("new", fields("New"), true, None)
                .unwrap_err()
                .contains("busy")
        );
        assert!(
            b.server
                .profile_delete("reviewer", &rev)
                .unwrap_err()
                .contains("busy")
        );
        drop(lock);

        b.server.profile_delete("reviewer", &rev).unwrap();
        b.server
            .profile_save("reviewer", fields("Reviewer"), true, None)
            .unwrap();
        assert!(
            a.server
                .profile_delete("reviewer", &rev)
                .unwrap_err()
                .contains("changed since")
        );
        assert!(
            a.server
                .profile_save("reviewer", fields("Other"), false, Some(&rev))
                .unwrap_err()
                .contains("changed since")
        );
        assert_eq!(
            a.server.profile_get("reviewer").unwrap().0,
            fields("Reviewer")
        );
    }

    #[test]
    fn a_resumed_profile_keeps_its_narrowed_limit_after_restart() {
        let mut h = harness("profile-narrow");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        let session_id = session(&h, pane);
        let thread_id = h.server.panes[&thread].agent.as_deref().unwrap().id.clone();
        h.server.command(0, Command::Close { pane }).unwrap();
        write(
            &h,
            "reviewer",
            &REVIEWER.replace(r#""Read", "Grep""#, r#""Read""#),
        );
        let pane = mention(&mut h, thread, "narrowed").unwrap();
        assert_eq!(after(&launches(&h).pop().unwrap(), "--tools"), Some("Read"));
        assert_eq!(session(&h, pane), session_id);

        write(&h, "reviewer", REVIEWER);
        let mut h = h.restart();
        let thread = *h
            .server
            .panes
            .iter()
            .find(|(_, p)| {
                p.agent
                    .as_deref()
                    .is_some_and(|agent| agent.id == thread_id)
            })
            .unwrap()
            .0;
        mention(&mut h, thread, "after restart").unwrap();
        let argv = launches(&h).pop().unwrap();
        assert!(resumes(&argv, &session_id), "{argv:?}");
        assert_eq!(after(&argv, "--tools"), Some("Read"));
    }

    #[test]
    fn a_bad_profile_is_never_written() {
        let mut h = Harness::new("profile-bad");
        h.server.profile_dir = h.dir.join("profiles");
        for handle in ["", "../up", "a/b", "Upper", "1st", "dot.toml"] {
            assert!(
                h.server
                    .profile_save(handle, fields("x"), true, None)
                    .is_err()
            );
            assert!(h.server.profile_delete(handle, "stale").is_err());
            assert!(h.server.profile_get(handle).is_err());
        }
        let broken: [fn(&mut ProfileFields); 6] = [
            |f| f.name = " ".into(),
            |f| f.avatar = Some("\u{202e}".into()),
            |f| f.model = Some("--dangerously".into()),
            |f| f.instructions = "\n".into(),
            |f| f.tools = Some(vec!["Read,Bash".into()]),
            |f| f.memory = Some("m".repeat(MAX_PROFILE_BYTES)),
        ];
        for change in broken {
            let mut bad = fields("x");
            change(&mut bad);
            assert!(h.server.profile_save("reviewer", bad, true, None).is_err());
        }
        assert!(!h.server.profile_dir.exists());
    }

    #[test]
    fn saving_never_writes_through_a_link() {
        let mut h = Harness::new("profile-link");
        h.server.profile_dir = h.dir.join("profiles");
        std::fs::create_dir_all(&h.server.profile_dir).unwrap();
        let outside = h.dir.join("outside");
        std::fs::write(&outside, "keep").unwrap();
        let path = h.server.profile_dir.join("reviewer.toml");
        std::os::unix::fs::symlink(&outside, &path).unwrap();
        assert!(
            h.server
                .profile_save("reviewer", fields("x"), true, None)
                .is_err()
        );
        let rev = "stale";
        assert!(
            h.server
                .profile_save("reviewer", fields("x"), false, Some(rev))
                .is_err()
        );
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "keep");
    }

    #[test]
    fn perch_creates_no_more_profiles_than_it_lists() {
        let mut h = Harness::new("profile-many");
        h.server.profile_dir = h.dir.join("profiles");
        for n in 0..MAX_PROFILES {
            h.server
                .profile_save(&format!("p{n}"), fields("x"), true, None)
                .unwrap();
        }
        assert!(
            h.server
                .profile_save("more", fields("x"), true, None)
                .is_err()
        );
        let (_, rev) = h.server.profile_get("p0").unwrap();
        h.server
            .profile_save("p0", fields("y"), false, Some(&rev))
            .unwrap();
    }

    #[test]
    fn a_session_never_resumes_with_more_tools_than_it_started_with() {
        let mut profile: Profile = toml::from_str(REVIEWER).unwrap();
        let started = ["Read".to_string(), "Grep".to_string()];
        assert!(!profile.keep_within(&started));
        profile.tools = Some(vec!["Grep".into(), "Bash".into()]);
        assert!(profile.keep_within(&started));
        assert_eq!(profile.tools, Some(vec!["Grep".to_string()]));
        profile.tools = None;
        assert!(profile.keep_within(&started));
        assert_eq!(profile.tools.as_deref(), Some(&started[..]));
        profile.tools = None;
        assert!(profile.keep_within(&[]));
        assert_eq!(profile.tools, Some(Vec::new()));
    }

    #[test]
    fn editing_profiles_is_refused_inside_panes() {
        for req in [
            Request::ProfileGet { handle: "a".into() },
            Request::ProfileSave {
                handle: "a".into(),
                profile: fields("x"),
                create: true,
                rev: None,
            },
            Request::ProfileDelete {
                handle: "a".into(),
                rev: "old".into(),
            },
        ] {
            assert!(req.refused_in_pane(), "{req:?}");
        }
    }
}
