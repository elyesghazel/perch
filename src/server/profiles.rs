//! Reusable personas configured by the account that runs the daemon: pets.
//! A pet runs on Claude, or on Codex with `provider = "codex"`. A tool list
//! is Claude's `--tools`; Codex can't enforce one, so a Codex pet has none
//! and runs like a Codex thread of its thread, in that thread's mode.

use sha2::{Digest, Sha256};
use std::fs::{DirBuilder, Metadata, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tempfile::NamedTempFile;

use base64::Engine as _;
use toml_edit::{DocumentMut, Item, Value};

use crate::layout::{PaneId, inner};
use crate::proto::{AgentProfileMeta, ProfileFields};

use super::agent::{AgentPane, new_agent_id, validate_model};
use super::pets::{MAX_PICTURE_BYTES, PICTURE_EXTS, bird_for, known_bird, sniff_picture};
use super::state::Server;

const MAX_PROFILE_BYTES: usize = 64 * 1024;
/// The keys perch reads. Other keys are kept as they are and not used.
const KNOWN_KEYS: [&str; 10] = [
    "name",
    "provider",
    "avatar",
    "model",
    "instructions",
    "tools",
    "memory",
    "role",
    "bird",
    "picture",
];
/// The providers a pet runs on: the ones with structured sessions whose
/// tools perch can limit. The first is the default.
/// Why a Codex pet has no tool list.
const CODEX_TOOLS: &str = "Codex can't enforce a tool list; remove `tools` or use Claude";

pub(super) const PET_PROVIDERS: [&str; 2] = ["claude", "codex"];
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
                role: None,
                bird: Some(bird_for(&self.handle, &self.handle, None, None).into()),
                picture: None,
                provider: None,
            },
            |profile| profile.meta(dir, self),
        )
    }

    pub(super) fn is(&self, thread: &str, handle: &str) -> bool {
        self.thread == thread && self.handle == handle
    }
}

/// A profile file. Keys perch does not know are kept in the file and left
/// unused, except ones that look like a misspelt `tools`: a typo must never
/// lift a tool limit.
#[derive(Debug, Deserialize)]
pub(super) struct Profile {
    name: String,
    /// `claude` (the default) or `codex`.
    provider: Option<String>,
    avatar: Option<String>,
    pub model: Option<String>,
    instructions: String,
    tools: Option<Vec<String>>,
    memory: Option<String>,
    role: Option<String>,
    bird: Option<String>,
    /// The picture's file name; only `<handle>.png`, `.webp` or `.jpg` in the
    /// profile folder counts.
    picture: Option<String>,
}

/// `text` read as a profile, checked as `Profile::load` checks it.
fn parse_profile(text: &str, handle: &str) -> Result<Profile, String> {
    // A TOML error can quote the source. Keep private profile contents out of replies.
    let invalid = || format!("profile @{handle} has invalid TOML or fields");
    let table: toml::Table = toml::from_str(text).map_err(|_| invalid())?;
    let misspelt = table
        .keys()
        .any(|key| !KNOWN_KEYS.contains(&key.as_str()) && key.to_lowercase().contains("tool"));
    if misspelt {
        return Err(format!(
            "profile @{handle} has an unknown key like `tools`: a tool limit is written `tools`"
        ));
    }
    let profile: Profile = table.try_into().map_err(|_| invalid())?;
    profile.validate(handle)?;
    Ok(profile)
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
        let profile = parse_profile(text, handle)?;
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
        if self.role.as_deref().is_some_and(|s| !valid_label(s, 40)) {
            return Err(format!("profile @{handle} needs a short role"));
        }
        if self
            .provider
            .as_deref()
            .is_some_and(|p| !PET_PROVIDERS.contains(&p))
        {
            return Err(format!(
                "profile @{handle} names a provider pets cannot run on: use {}",
                PET_PROVIDERS.join(" or ")
            ));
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
        self.check_launch(handle)
    }

    /// The provider the pet runs on.
    pub fn provider(&self) -> &str {
        self.provider.as_deref().unwrap_or(PET_PROVIDERS[0])
    }

    pub fn tools(&self) -> Option<&[String]> {
        self.tools.as_deref()
    }

    /// Whether the profile, as narrowed for a session, can start on its
    /// provider: Codex takes no tool list, so a Codex pet has none.
    pub fn check_launch(&self, handle: &str) -> Result<(), String> {
        if self.provider() == "codex" && self.tools.is_some() {
            return Err(format!("profile @{handle}: {CODEX_TOOLS}"));
        }
        Ok(())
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
            provider: self.provider,
            avatar: self.avatar,
            model: self.model,
            instructions: self.instructions,
            tools: self.tools,
            memory: self.memory,
            role: self.role,
            bird: self.bird,
        }
    }

    pub fn meta(&self, dir: &Path, binding: &Binding) -> AgentProfileMeta {
        self.listed(dir, &binding.handle)
    }

    /// What clients may know of the profile `handle` in `dir`.
    pub fn listed(&self, dir: &Path, handle: &str) -> AgentProfileMeta {
        let bird = bird_for(
            handle,
            &self.name,
            self.role.as_deref(),
            self.bird.as_deref(),
        );
        AgentProfileMeta {
            handle: handle.into(),
            name: self.name.clone(),
            avatar: self.avatar.clone(),
            role: self.role.clone(),
            bird: Some(bird.into()),
            provider: Some(self.provider().into()),
            picture: self
                .picture_ext(handle)
                .and_then(|ext| picture_tag(&dir.join(format!("{handle}.{ext}")))),
        }
    }

    /// The extension of the picture the profile `handle` names, when it
    /// names one perch would keep for it.
    fn picture_ext(&self, handle: &str) -> Option<&'static str> {
        let file = self.picture.as_deref()?;
        PICTURE_EXTS.into_iter().find(|ext| {
            file.strip_prefix(handle)
                .and_then(|rest| rest.strip_prefix('.'))
                == Some(ext)
        })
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

    /// The persona of a Codex pet, which goes to Codex as developer
    /// instructions over its stdin: never on the command line, never as a
    /// user message. Refused for a profile with a tool list, which Codex
    /// can't enforce.
    pub fn codex_launch(&self) -> Result<String, String> {
        if self.tools.is_some() {
            return Err(CODEX_TOOLS.into());
        }
        let mut instructions = self.instructions.clone();
        if let Some(memory) = &self.memory {
            instructions.push_str("\n\nProfile memory:\n");
            instructions.push_str(memory);
        }
        Ok(instructions)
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

/// Set `key` of a profile file to `value`, or take it out. A key that is
/// already there keeps its place and the comments around it.
fn set_key(doc: &mut DocumentMut, key: &str, value: Option<Value>) {
    let Some(mut value) = value else {
        doc.remove(key);
        return;
    };
    match doc.get_mut(key).and_then(Item::as_value_mut) {
        Some(old) => {
            *value.decor_mut() = old.decor().clone();
            *old = value;
        }
        None => {
            doc.insert(key, Item::Value(value));
        }
    }
}

/// The file text of an edited profile: `existing`, the file as it is, with
/// the fields set. Keys perch does not know, the picture and comments stay.
/// Checked as `Profile::load` checks it.
fn profile_file(
    handle: &str,
    fields: ProfileFields,
    existing: Option<&str>,
) -> Result<String, String> {
    let ProfileFields {
        name,
        provider,
        avatar,
        model,
        instructions,
        tools,
        memory,
        role,
        bird,
    } = fields;
    if bird
        .as_deref()
        .is_some_and(|bird| known_bird(bird).is_none())
    {
        return Err(format!(
            "profile @{handle} names a bird perch does not draw"
        ));
    }
    validate_model(model.as_deref())?;
    let mut doc: DocumentMut = existing
        .unwrap_or("")
        .parse()
        .map_err(|_| format!("profile @{handle} has invalid TOML or fields"))?;
    let text = |v: Option<String>| v.map(Value::from);
    set_key(&mut doc, "name", Some(name.into()));
    set_key(&mut doc, "provider", text(provider));
    set_key(&mut doc, "role", text(role));
    set_key(&mut doc, "bird", text(bird));
    set_key(&mut doc, "avatar", text(avatar));
    set_key(&mut doc, "model", text(model));
    set_key(
        &mut doc,
        "tools",
        tools.map(|tools| Value::Array(tools.into_iter().collect())),
    );
    set_key(&mut doc, "instructions", Some(instructions.into()));
    set_key(&mut doc, "memory", text(memory));
    let text = doc.to_string();
    if text.len() > MAX_PROFILE_BYTES {
        return Err(format!("profile @{handle} exceeds 64 KiB"));
    }
    parse_profile(&text, handle)?;
    Ok(text)
}

/// A short tag that changes whenever the picture at `path` does; None when
/// there is no such regular file.
fn picture_tag(path: &Path) -> Option<String> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    let mut hash = Sha256::new();
    for n in [
        meta.ino(),
        meta.size(),
        meta.mtime() as u64,
        meta.mtime_nsec() as u64,
    ] {
        hash.update(n.to_le_bytes());
    }
    Some(format!("{:x}", hash.finalize())[..12].into())
}

/// Write `bytes` to `path` in `dir` as a private file, all or nothing.
fn write_private_file(dir: &Path, path: &Path, bytes: &[u8], create: bool) -> std::io::Result<()> {
    // Written beside the target and renamed over it: never half a file.
    let mut file = tempfile::Builder::new()
        .prefix(".profile-")
        .permissions(std::fs::Permissions::from_mode(0o600))
        .tempfile_in(dir)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    if create {
        file.persist_noclobber(path)
    } else {
        file.persist(path)
    }
    .map_err(|error| error.error)?;
    Ok(())
}

fn valid_label(text: &str, max_chars: usize) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= max_chars
        && !text.chars().any(|c| {
            c.is_control()
                || matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

/// Delete the pictures of `handle` in `dir`, all but the one with `keep`.
fn remove_pictures(dir: &Path, handle: &str, keep: Option<&str>) {
    for ext in PICTURE_EXTS {
        if Some(ext) != keep {
            let _ = std::fs::remove_file(dir.join(format!("{handle}.{ext}")));
        }
    }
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
    /// next start. Comments and keys perch does not know stay in the file.
    pub(super) fn profile_save(
        &mut self,
        handle: &str,
        fields: ProfileFields,
        create: bool,
        rev: Option<&str>,
    ) -> Result<(), String> {
        editable()?;
        valid_handle(handle)?;
        if create {
            profile_file(handle, fields.clone(), None)?;
        }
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
        let existing = if create {
            None
        } else {
            let (_, _, bytes) = Profile::read(dir, handle)?;
            Some(String::from_utf8(bytes).map_err(|_| format!("profile @{handle} must be UTF-8"))?)
        };
        let text = profile_file(handle, fields, existing.as_deref())?;
        write_private_file(dir, &path, text.as_bytes(), create).map_err(failed)?;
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
            .map_err(|error| format!("deleting profile @{handle}: {error}"))?;
        remove_pictures(dir, handle, None);
        std::fs::File::open(dir)
            .and_then(|dir| dir.sync_all())
            .map_err(|error| format!("deleting profile @{handle}: {error}"))
    }

    /// Profile `handle`'s own picture: its MIME type and its bytes, base64.
    /// The file is read like the profile is, and its bytes checked again.
    pub(super) fn profile_picture(&self, handle: &str) -> Result<(&'static str, String), String> {
        let profile = Profile::load(&self.profile_dir, handle)?;
        let ext = profile
            .picture_ext(handle)
            .ok_or_else(|| format!("@{handle} has no picture of its own"))?;
        let failed = |error: std::io::Error| format!("reading @{handle}'s picture: {error}");
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.profile_dir.join(format!("{handle}.{ext}")))
            .map_err(failed)?;
        let meta = file.metadata().map_err(failed)?;
        if !meta.is_file() || meta.uid() != crate::ipc::uid() {
            return Err(format!(
                "@{handle}'s picture must be a file of the daemon user"
            ));
        }
        let mut bytes = Vec::new();
        (&mut file)
            .take(MAX_PICTURE_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(failed)?;
        let picture = sniff_picture(&bytes)?;
        Ok((
            picture.mime,
            base64::engine::general_purpose::STANDARD.encode(bytes),
        ))
    }

    /// Give profile `handle` its own picture, `data` as base64, or with none
    /// take it away. Only the bytes say what the picture is; it is stored as
    /// `<handle>.<ext>` beside the profile, which names it.
    pub(super) fn profile_picture_set(
        &mut self,
        handle: &str,
        rev: &str,
        data: Option<&str>,
    ) -> Result<(), String> {
        editable()?;
        valid_handle(handle)?;
        let picture = match data {
            Some(data) => {
                // Base64 is 4 bytes for every 3.
                if data.len() > MAX_PICTURE_BYTES.div_ceil(3) * 4 + 4 {
                    return Err("a pet's picture is at most 1 MiB".into());
                }
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(data.trim())
                    .map_err(|_| "the picture did not arrive as base64".to_string())?;
                let ext = sniff_picture(&bytes)?.ext;
                Some((ext, bytes))
            }
            None => None,
        };
        let dir = &self.profile_dir;
        if !dir.is_dir() {
            return Err(format!("there is no profile @{handle}"));
        }
        let _lock = profile_write_lock(dir)?;
        self.check_profile_rev(handle, Some(rev))?;
        let (_, _, bytes) = Profile::read(dir, handle)?;
        let text =
            String::from_utf8(bytes).map_err(|_| format!("profile @{handle} must be UTF-8"))?;
        let mut doc: DocumentMut = text
            .parse()
            .map_err(|_| format!("profile @{handle} has invalid TOML or fields"))?;
        let failed = |error: std::io::Error| format!("saving @{handle}'s picture: {error}");
        let ext = picture.as_ref().map(|(ext, _)| *ext);
        if let Some((ext, bytes)) = &picture {
            let path = dir.join(format!("{handle}.{ext}"));
            if path.symlink_metadata().is_ok_and(|m| !m.is_file()) {
                return Err(format!("@{handle}'s picture must be a regular file"));
            }
            write_private_file(dir, &path, bytes, false).map_err(failed)?;
        }
        set_key(
            &mut doc,
            "picture",
            ext.map(|ext| format!("{handle}.{ext}").into()),
        );
        let path = dir.join(format!("{handle}.toml"));
        write_private_file(dir, &path, doc.to_string().as_bytes(), false).map_err(failed)?;
        remove_pictures(dir, handle, ext);
        std::fs::File::open(dir)
            .and_then(|dir| dir.sync_all())
            .map_err(failed)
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
        if let Some(pane) = self.reopen_profile(&thread_id, handle, profile.provider(), size)? {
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
            Some(profile.provider().into()),
            None,
            Some(dir),
            profile.model.clone(),
        )?;
        // A Codex pet works like a Codex thread of its own thread: that
        // thread's mode, as Codex has it, never more.
        let cap = match spec.provider == "codex" {
            true => Some(self.codex_pet_cap(&preset, &thread_id, handle)?),
            false => None,
        };
        if let Some(cap) = cap {
            spec.permission_mode = super::agent::codex_mode_of(cap).into();
        }
        spec.validate()?;
        self.decide_folder_trust(&mut spec);
        let binding = Binding {
            thread: thread_id,
            handle: handle.into(),
        };
        let meta = profile.meta(&self.profile_dir, &binding);
        let mut agent = AgentPane::new(new_agent_id()?, spec);
        agent.preset = preset.clone();
        agent.profile = Some(binding);
        agent.profile_meta = Some(meta.clone());
        agent.links.tool_limit = profile.tools.clone();
        agent.links.tool_limit_known = true;
        // Its first process too opens under the whole cap, sandbox included.
        agent.codex_cap = cap;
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
    /// one on `provider`: the same agent, history and session id. Its
    /// settings are checked again like at a daemon restart. A session of
    /// another provider stays closed: a session never moves providers.
    fn reopen_profile(
        &mut self,
        thread: &str,
        handle: &str,
        provider: &str,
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
            .and_then(|(store, json)| store.closed_profile_agent(&json, provider));
        let Some(stored) = found.filter(|stored| stored.spec.provider == provider) else {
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
    use crate::proto::{AgentDecision, Command, QueueAction, Request, ThreadAction};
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

    const CODEX_REVIEWER: &str = r#"
name = "Reviewer"
provider = "codex"
model = "gpt-6.2-sol"
instructions = "Review only. SECRET-PERSONA"
memory = "Tabs, not spaces."
"#;

    /// A Codex thread whose process has logged its start, so a test that
    /// counts launches never counts it late.
    fn codex_thread(h: &mut Harness) -> PaneId {
        let before = codex_launches(h).len();
        let thread = h.new_codex(None);
        let end = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while codex_launches(h).len() == before {
            assert!(
                std::time::Instant::now() < end,
                "the thread's Codex to start"
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        thread
    }

    /// The command lines of the Codex processes, oldest first.
    fn codex_launches(h: &Harness) -> Vec<Vec<String>> {
        log(h, "argv")
            .into_iter()
            .map(|e| serde_json::from_value::<Vec<String>>(e["argv"].clone()).unwrap())
            .filter(|argv| argv.first().is_some_and(|a| a == "app-server"))
            .collect()
    }

    /// The params of every `method` request the fake Codex got, oldest first.
    fn codex_requests(h: &Harness, method: &str) -> Vec<Value> {
        log(h, "request")
            .into_iter()
            .filter(|e| e["request"] == method)
            .map(|e| e["params"].clone())
            .collect()
    }

    fn policy_of(v: &Value) -> (Value, Value) {
        (v["approvalPolicy"].clone(), v["sandbox"].clone())
    }

    #[test]
    fn a_codex_pet_runs_on_codex_with_its_persona_as_developer_instructions() {
        let mut h = harness("profile-codex");
        write(&h, "reviewer", CODEX_REVIEWER);
        let plain = codex_thread(&mut h);
        h.pump("the plain thread", |s| {
            s.panes[&plain].agent.as_deref().unwrap().codex_ready()
        });
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.spec.provider, "codex");
        assert_eq!(agent.preset, "fake-codex");
        let meta = agent.meta();
        assert_eq!(meta.provider, "codex");
        let profile = meta.profile.clone().unwrap();
        assert_eq!(profile.provider.as_deref(), Some("codex"));
        assert!(!serde_json::to_string(&meta).unwrap().contains("SECRET"));
        assert!(launches(&h).is_empty(), "no Claude process");
        // A Codex thread's process with nothing added, and without perch's
        // own MCP server: a pet gets no pane token.
        let argv = codex_launches(&h).pop().unwrap();
        assert_eq!(argv, ["app-server"]);
        assert!(!argv.join(" ").contains("SECRET"), "{argv:?}");
        // The persona is the developer's word, the user's prompt stays theirs.
        let starts = codex_requests(&h, "thread/start");
        let start = starts.last().unwrap();
        let developer = start["developerInstructions"].as_str().unwrap();
        assert!(developer.contains("SECRET-PERSONA") && developer.contains("Tabs, not spaces."));
        assert!(starts[0].get("developerInstructions").is_none());
        assert_eq!(start["model"], "gpt-6.2-sol");
        // A Claude thread that asks: the settings of a Codex thread of the
        // folder in its default mode.
        assert_eq!(policy_of(start), policy_of(&starts[0]));
        assert_eq!(start["approvalPolicy"], "on-request");
        assert_eq!(start["approvalsReviewer"], "user");
        let turns = codex_requests(&h, "turn/start");
        assert!(!turns.is_empty());
        assert!(turns.iter().all(|t| !t.to_string().contains("SECRET")));
        assert!(log(&h, "prompt").iter().any(|p| p["prompt"] == "first"));

        // Closed and mentioned again: the same Codex thread, held the same way.
        let thread_id = session(&h, pane);
        h.server.command(0, Command::Close { pane }).unwrap();
        let again = mention(&mut h, thread, "second").unwrap();
        assert_eq!(session(&h, again), thread_id);
        let resume = codex_requests(&h, "thread/resume").pop().unwrap();
        assert_eq!(resume["threadId"], thread_id.as_str());
        assert_eq!(policy_of(&resume), policy_of(&starts[0]));
        assert!(
            resume["developerInstructions"]
                .as_str()
                .unwrap()
                .contains("SECRET-PERSONA")
        );

        // A handoff of a pet to another provider stays refused.
        let error = h.server.agent_handoff(again, "claude", false).unwrap_err();
        assert!(error.contains("profile"), "{error}");
    }

    /// The approval policy and sandbox a Codex pet starts with in a thread
    /// on `provider` in `mode`.
    fn codex_pet_policy(name: &str, provider: &str, mode: &str) -> (Value, Value) {
        let mut h = harness(name);
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = match provider {
            "codex" => codex_thread(&mut h),
            _ => h.new_agent(),
        };
        h.server.agent_mut(thread).unwrap().spec.permission_mode = mode.into();
        let pane = mention(&mut h, thread, "go").unwrap();
        let mode = &h.server.panes[&pane]
            .agent
            .as_deref()
            .unwrap()
            .spec
            .permission_mode;
        assert!(
            crate::server::agent::provider_modes("codex").contains(&mode.as_str()),
            "{mode}"
        );
        policy_of(codex_requests(&h, "thread/start").last().unwrap())
    }

    #[test]
    fn a_codex_pet_runs_in_its_threads_mode_never_above_it() {
        let plain = codex_pet_policy("profile-codex-default", "codex", "default");
        assert_eq!(plain.0, "on-request");
        // A Codex thread's own mode.
        let pet = codex_pet_policy("profile-codex-untrusted", "codex", "untrusted");
        assert_eq!(pet, ("untrusted".into(), plain.1.clone()));
        let pet = codex_pet_policy("profile-codex-read", "codex", "read-only");
        assert_eq!(pet, ("on-request".into(), "read-only".into()));
        // A Claude thread's, as Codex has it: Plan reads only, Ask, Accept
        // edits and up are Codex's default.
        let pet = codex_pet_policy("profile-codex-plan", "claude", "plan");
        assert_eq!(pet, ("on-request".into(), "read-only".into()));
        let pet = codex_pet_policy("profile-codex-bypass", "claude", "bypassPermissions");
        assert_eq!(pet, plain);
    }

    #[test]
    fn an_open_codex_pet_drops_to_its_threads_mode_before_its_next_turn() {
        let mut h = harness("profile-codex-lower");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = codex_thread(&mut h);
        let pane = mention(&mut h, thread, "first").unwrap();
        assert_eq!(
            codex_requests(&h, "thread/start").last().unwrap()["sandbox"],
            "workspace-write"
        );
        let launched = codex_launches(&h).len();
        h.server.agent_mut(thread).unwrap().spec.permission_mode = "read-only".into();
        assert_eq!(mention(&mut h, thread, "second").unwrap(), pane);
        assert_eq!(codex_launches(&h).len(), launched + 1);
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.spec.permission_mode, "read-only");
        let resume = codex_requests(&h, "thread/resume").pop().unwrap();
        assert_eq!(resume["sandbox"], "read-only");
        // Back up: the pet follows, to its preset's mode and never past it.
        h.server.agent_mut(thread).unwrap().spec.permission_mode = "default".into();
        mention(&mut h, thread, "third").unwrap();
        assert_eq!(codex_launches(&h).len(), launched + 2);
        let resume = codex_requests(&h, "thread/resume").pop().unwrap();
        assert_eq!(resume["sandbox"], "workspace-write");
        // Unchanged: the same process takes the turn.
        mention(&mut h, thread, "again").unwrap();
        assert_eq!(codex_launches(&h).len(), launched + 2);
        // Its mode is its thread's, not one to pick by hand.
        let error = h
            .server
            .agent_set_mode(pane, "read-only", false)
            .unwrap_err();
        assert!(error.contains("thread's mode"), "{error}");
        // Moved to another provider while it runs: no turn.
        write(&h, "reviewer", REVIEWER);
        let error = h.server.agent_prompt(pane, "fourth").unwrap_err();
        assert!(error.contains("now runs on claude"), "{error}");
    }

    /// Pump until `pane` answered `text` and is idle.
    fn answered(h: &mut Harness, pane: PaneId, text: &str) {
        let want = format!("echo: {text}");
        h.pump("the pet's answer", |s| {
            let agent = s.panes[&pane].agent.as_deref().unwrap();
            !agent.busy
                && agent
                    .in_memory(0, 10_000)
                    .unwrap()
                    .iter()
                    .any(|(_, json)| json.contains(&want))
        });
    }

    /// Pump until `pane` gave up a prompt, idle: the notice it shows.
    fn not_sent(h: &mut Harness, pane: PaneId) -> String {
        h.pump("the prompt to be refused", |s| {
            let agent = s.panes[&pane].agent.as_deref().unwrap();
            !agent.busy
                && agent
                    .in_memory(0, 10_000)
                    .unwrap()
                    .iter()
                    .any(|(_, json)| json.contains("was not sent"))
        });
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        let events = agent.in_memory(0, 10_000).unwrap();
        let (_, json) = events
            .iter()
            .rfind(|(_, json)| json.contains("was not sent"))
            .unwrap();
        json.to_string()
    }

    /// The position in the fake Codex's log of the last `method` request.
    fn last_request(h: &Harness, method: &str) -> Option<usize> {
        log(h, "request")
            .iter()
            .rposition(|e| e["request"] == method)
    }

    #[test]
    fn a_codex_pets_first_prompt_goes_out_only_past_the_check() {
        let mut h = harness("profile-codex-startup");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = codex_thread(&mut h);
        h.pump("the thread", |s| {
            s.panes[&thread].agent.as_deref().unwrap().codex_ready()
        });
        let pane = h
            .server
            .profile_mention(thread, "reviewer".into(), "first")
            .unwrap();
        // The thread drops while the pet's thread opens: the prompt Codex
        // would have sent from the open answer waits, and the pet opens
        // again read-only before its turn.
        h.server.agent_mut(thread).unwrap().spec.permission_mode = "read-only".into();
        answered(&mut h, pane, "first");
        let opens: Vec<Value> = log(&h, "request")
            .into_iter()
            .filter(|e| {
                matches!(
                    e["request"].as_str(),
                    Some("thread/start" | "thread/resume")
                )
            })
            .map(|e| e["params"]["sandbox"].clone())
            .collect();
        // The thread's, the pet's first, then the pet again (a thread with
        // no turn yet does not resume, so it opens a new one), read-only.
        assert_eq!(opens[1], "workspace-write");
        assert!(opens[2..].iter().all(|s| s == "read-only"), "{opens:?}");
        assert!(opens.len() > 2, "{opens:?}");
        assert_eq!(codex_requests(&h, "turn/start").len(), 1);
        let opened = last_request(&h, "thread/start").max(last_request(&h, "thread/resume"));
        assert!(last_request(&h, "turn/start") > opened);
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.spec.permission_mode, "read-only");

        // Broken while it starts again: the prompt is not sent.
        h.server.command(0, Command::Close { pane }).unwrap();
        let pane = h
            .server
            .profile_mention(thread, "reviewer".into(), "second")
            .unwrap();
        write(
            &h,
            "reviewer",
            &format!("{CODEX_REVIEWER}tools = [\"Read\"]\n"),
        );
        let notice = not_sent(&mut h, pane);
        assert!(notice.contains("@reviewer"), "{notice}");
        assert!(!notice.contains("SECRET"), "{notice}");
        assert_eq!(codex_requests(&h, "turn/start").len(), 1);
    }

    #[test]
    fn a_codex_pet_takes_no_turn_once_its_thread_is_closed() {
        let mut h = harness("profile-codex-orphan");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = codex_thread(&mut h);
        let pane = mention(&mut h, thread, "first").unwrap();
        let turns = codex_requests(&h, "turn/start").len();
        h.server
            .command(0, Command::Close { pane: thread })
            .unwrap();
        // Open: no turn, the queue neither.
        let error = h.server.agent_prompt(pane, "second").unwrap_err();
        assert!(error.contains("thread is closed"), "{error}");
        h.server
            .agent_queue(pane, QueueAction::Add, None, Some("third".into()), None)
            .unwrap();
        let item = h.server.panes[&pane].agent.as_deref().unwrap().queue[0].id;
        h.server
            .agent_queue(pane, QueueAction::Send, Some(item), None, None)
            .unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.queue.len(), 1, "it stays queued");
        // Stopped, it does not start again.
        h.server.agent_mut(pane).unwrap().kill();
        let launched = codex_launches(&h).len();
        assert!(h.server.agent_prompt(pane, "fourth").is_err());
        assert_eq!(codex_launches(&h).len(), launched);
        assert_eq!(codex_requests(&h, "turn/start").len(), turns);
    }

    #[test]
    fn a_codex_pets_thread_closing_while_it_starts_sends_nothing() {
        let mut h = harness("profile-codex-orphan-start");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = codex_thread(&mut h);
        let pane = h
            .server
            .profile_mention(thread, "reviewer".into(), "first")
            .unwrap();
        h.server
            .command(0, Command::Close { pane: thread })
            .unwrap();
        let notice = not_sent(&mut h, pane);
        assert!(notice.contains("thread is closed"), "{notice}");
        assert!(codex_requests(&h, "turn/start").is_empty());
    }

    #[test]
    fn a_codex_pet_opens_read_only_once_its_folder_is_untrusted() {
        let mut h = harness("profile-codex-untrust");
        write(&h, "reviewer", CODEX_REVIEWER);
        // A Claude thread that asks: the pet's mode stays Codex's default.
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        assert_eq!(
            codex_requests(&h, "thread/start").pop().unwrap()["sandbox"],
            "workspace-write"
        );
        let launched = codex_launches(&h).len();
        let dir = h.dir.clone();
        h.server.trust.untrust(&dir).unwrap();
        // Open: what its process opened with no longer fits, so it starts
        // again before the turn.
        mention(&mut h, thread, "second").unwrap();
        assert_eq!(codex_launches(&h).len(), launched + 1);
        let resume = codex_requests(&h, "thread/resume").pop().unwrap();
        assert_eq!(resume["sandbox"], "read-only");
        assert!(last_request(&h, "turn/start") > last_request(&h, "thread/resume"));
        // Closed and brought back: read-only from the start.
        h.server.command(0, Command::Close { pane }).unwrap();
        mention(&mut h, thread, "third").unwrap();
        assert_eq!(codex_launches(&h).len(), launched + 2);
        let resume = codex_requests(&h, "thread/resume").pop().unwrap();
        assert_eq!(resume["sandbox"], "read-only");
    }

    #[test]
    fn a_codex_pet_stays_within_its_thread_after_a_reopen_and_a_restart() {
        let mut h = harness("profile-codex-reopen");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = codex_thread(&mut h);
        h.pump("the thread", |s| {
            s.panes[&thread].agent.as_deref().unwrap().codex_ready()
        });
        let pane = mention(&mut h, thread, "first").unwrap();
        h.server.agent_set_mode(thread, "read-only", false).unwrap();
        mention(&mut h, thread, "second").unwrap();
        assert_eq!(
            codex_requests(&h, "thread/resume").pop().unwrap()["sandbox"],
            "read-only"
        );
        // Closed and brought back: not its preset's mode again.
        h.server.command(0, Command::Close { pane }).unwrap();
        let pane = mention(&mut h, thread, "third").unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.spec.permission_mode, "read-only");
        assert_eq!(
            codex_requests(&h, "thread/resume").pop().unwrap()["sandbox"],
            "read-only"
        );
        // Nor after a daemon restart.
        let mut h = h.restart();
        let thread = *h
            .server
            .panes
            .iter()
            .find(|(_, p)| p.agent.as_deref().unwrap().profile.is_none())
            .unwrap()
            .0;
        let pane = mention(&mut h, thread, "fourth").unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.spec.permission_mode, "read-only");
        let resume = codex_requests(&h, "thread/resume").pop().unwrap();
        assert_eq!(resume["sandbox"], "read-only");
    }

    /// A file that, while it exists, makes the fake Codex refuse to start.
    fn refusing(h: &mut Harness) -> std::path::PathBuf {
        codex_flag(h, "FAKE_CODEX_REFUSE")
    }

    /// The file the fake Codex's `var` names (refuse, exit or hold while it
    /// exists), not made yet.
    fn codex_flag(h: &mut Harness, var: &str) -> std::path::PathBuf {
        let flag = h.dir.join(var.to_lowercase());
        for preset in h.server.cfg.presets.iter_mut() {
            if preset.name == "fake-codex" {
                preset.env.insert(var.into(), flag.display().to_string());
            }
        }
        flag
    }

    /// Park `pane` at a usage limit that resets at `resets` (Unix seconds),
    /// its process gone.
    fn park(h: &mut Harness, pane: PaneId, resets: u64) {
        let agent = h.server.agent_mut(pane).unwrap();
        agent.kill();
        agent.limit = Some(crate::proto::AgentLimit {
            provider: "codex".into(),
            event: 0,
            reason: "usageLimitExceeded".into(),
            resets_at: Some(resets),
            resume_at: Some(resets),
        });
    }

    #[test]
    fn a_codex_pet_never_runs_above_its_threads_live_process() {
        let mut h = harness("profile-codex-live-cap");
        write(&h, "reviewer", CODEX_REVIEWER);
        let dir = h.dir.clone();
        h.server.trust.untrust(&dir).unwrap();
        // The thread asks for every command and, untrusted, reads only.
        let thread = codex_thread(&mut h);
        h.pump("the thread", |s| {
            s.panes[&thread].agent.as_deref().unwrap().codex_ready()
        });
        h.server.agent_set_mode(thread, "untrusted", false).unwrap();
        h.pump("the thread again", |s| {
            s.panes[&thread].agent.as_deref().unwrap().codex_ready()
        });
        let opened = codex_requests(&h, "thread/resume")
            .pop()
            .or_else(|| codex_requests(&h, "thread/start").pop())
            .unwrap();
        assert_eq!(policy_of(&opened), ("untrusted".into(), "read-only".into()));
        // Trusted while the thread runs on as it opened: the pet gets no
        // more than that process has, its approval policy included, from
        // its first process on.
        h.server.trust.trust(&dir).unwrap();
        let launched = codex_launches(&h).len();
        let opens = codex_requests(&h, "thread/start").len();
        let pane = h.server.profile_session(thread, "reviewer").unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.codex_cap, Some(("untrusted", "read-only")));
        assert_eq!(mention(&mut h, thread, "first").unwrap(), pane);
        assert_eq!(codex_launches(&h).len(), launched + 1, "one process");
        let starts = codex_requests(&h, "thread/start");
        assert!(starts.len() > opens);
        for start in &starts[opens..] {
            assert_eq!(policy_of(start), ("untrusted".into(), "read-only".into()));
        }
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.spec.permission_mode, "untrusted");
    }

    #[test]
    fn a_codex_pet_starts_again_when_its_folder_settings_change_alone() {
        let mut h = harness("profile-codex-settings");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = codex_thread(&mut h);
        h.server.agent_mut(thread).unwrap().spec.permission_mode = "read-only".into();
        mention(&mut h, thread, "first").unwrap();
        let argv = codex_launches(&h).pop().unwrap();
        assert!(!argv.join(" ").contains("trust_level"), "{argv:?}");
        let launched = codex_launches(&h).len();
        // Untrusted: still read-only, but the folder's settings must go.
        let dir = h.dir.clone();
        h.server.trust.untrust(&dir).unwrap();
        mention(&mut h, thread, "second").unwrap();
        assert_eq!(codex_launches(&h).len(), launched + 1);
        let argv = codex_launches(&h).pop().unwrap();
        assert!(argv.join(" ").contains("trust_level"), "{argv:?}");
    }

    #[test]
    fn a_codex_pet_that_fails_to_start_is_free_again_and_its_prompt_waits() {
        let mut h = harness("profile-codex-wedge");
        write(&h, "reviewer", CODEX_REVIEWER);
        let flag = refusing(&mut h);
        std::fs::write(&flag, "").unwrap();
        let thread = h.new_agent();
        let pane = h
            .server
            .profile_mention(thread, "reviewer".into(), "first")
            .unwrap();
        let notice = not_sent(&mut h, pane);
        assert!(notice.contains("refused"), "{notice}");
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert!(!agent.running() && !agent.busy);
        assert_eq!(agent.queue.len(), 1);
        // Codex works again: a send from the queue starts a fresh process.
        std::fs::remove_file(&flag).unwrap();
        let launched = codex_launches(&h).len();
        let item = agent.queue[0].id;
        h.server
            .agent_queue(pane, QueueAction::Send, Some(item), None, None)
            .unwrap();
        answered(&mut h, pane, "first");
        assert_eq!(codex_launches(&h).len(), launched + 1);
        assert!(
            h.server.panes[&pane]
                .agent
                .as_deref()
                .unwrap()
                .queue
                .is_empty()
        );

        // Stopped while it starts: the same way out.
        h.server.agent_mut(pane).unwrap().kill();
        h.server.agent_prompt(pane, "second").unwrap();
        assert!(h.server.panes[&pane].agent.as_deref().unwrap().running());
        h.server.agent_interrupt(pane).unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert!(!agent.running() && !agent.busy);
        assert_eq!(agent.queue.len(), 1);
        h.server.agent_prompt(pane, "third").unwrap();
        answered(&mut h, pane, "second");
        answered(&mut h, pane, "third");
    }

    #[test]
    fn a_parked_codex_pets_resume_waits_for_its_thread_and_goes_once() {
        let mut h = harness("profile-codex-resume");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        // Parked, its process gone, and the reset time has come.
        park(&mut h, pane, 1);
        let turns = codex_requests(&h, "turn/start").len();
        // Due again while its thread opens: still one resume, and the park
        // is over, so a click on Resume adds none either.
        h.server.resume_due();
        h.server.resume_due();
        assert!(h.server.agent_resume(pane, false).is_err());
        assert_eq!(
            h.server.panes[&pane].agent.as_deref().unwrap().queue.len(),
            1
        );
        answered(&mut h, pane, crate::server::resume::RESUME_PROMPT);
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert!(agent.limit.is_none() && agent.queue.is_empty());
        h.server.resume_due();
        assert_eq!(codex_requests(&h, "turn/start").len(), turns + 1);
    }

    #[test]
    fn a_codex_pets_resume_stopped_while_it_opens_goes_on_from_the_queue() {
        let mut h = harness("profile-codex-resume-stop");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        park(&mut h, pane, u64::MAX);
        let hold = codex_flag(&mut h, "FAKE_CODEX_HOLD");
        std::fs::write(&hold, "").unwrap();
        h.server.agent_resume(pane, false).unwrap();
        h.server.agent_interrupt(pane).unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert!(agent.limit.is_none() && agent.queue_held && !agent.running());
        // Not parked any more: Resume says so instead of doing nothing.
        assert!(h.server.agent_resume(pane, false).is_err());
        // Send now takes it on, the one resume.
        std::fs::remove_file(&hold).unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.queue.len(), 1);
        let item = agent.queue[0].id;
        h.server
            .agent_queue(pane, QueueAction::Send, Some(item), None, None)
            .unwrap();
        answered(&mut h, pane, crate::server::resume::RESUME_PROMPT);
        assert!(
            h.server.panes[&pane]
                .agent
                .as_deref()
                .unwrap()
                .queue
                .is_empty()
        );
    }

    #[test]
    fn a_codex_pets_queued_resume_survives_a_restart_and_is_never_doubled() {
        let mut h = harness("profile-codex-resume-restart");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        park(&mut h, pane, u64::MAX);
        let hold = codex_flag(&mut h, "FAKE_CODEX_HOLD");
        std::fs::write(&hold, "").unwrap();
        h.server.agent_resume(pane, false).unwrap();
        let mut h = h.restart();
        let pane = *h
            .server
            .panes
            .iter()
            .find(|(_, p)| p.agent.as_deref().unwrap().profile.is_some())
            .unwrap()
            .0;
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert!(agent.queue[0].resume && agent.limit.is_none());
        // Parked again before it went: Resume reuses it.
        park(&mut h, pane, u64::MAX);
        h.server.agent_resume(pane, false).unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.queue.len(), 1);
        answered(&mut h, pane, crate::server::resume::RESUME_PROMPT);
        let resumes = codex_requests(&h, "turn/start")
            .iter()
            .filter(|r| r.to_string().contains("The usage limit has reset"))
            .count();
        assert_eq!(resumes, 1);
    }

    #[test]
    fn a_crash_after_the_resume_is_queued_still_resumes_once() {
        let mut h = harness("profile-codex-resume-crash");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        // What the store holds if perch dies between the two writes of a
        // resume: the queue with the resume saved, the park not yet ended.
        park(&mut h, pane, 1);
        h.server.save_limit(pane);
        let agent = h.server.agent_mut(pane).unwrap();
        agent.queue.push(crate::proto::QueuedPrompt {
            id: 7,
            text: crate::server::resume::RESUME_PROMPT.into(),
            resume: true,
        });
        h.server.queue_saved(pane);
        let mut h = h.restart();
        let pane = *h
            .server
            .panes
            .iter()
            .find(|(_, p)| p.agent.as_deref().unwrap().profile.is_some())
            .unwrap()
            .0;
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert!(agent.limit.as_ref().is_some_and(|l| l.resume_at == Some(1)));
        // The reset timer still fires, and reuses the queued resume.
        h.server.resume_due();
        assert_eq!(
            h.server.panes[&pane].agent.as_deref().unwrap().queue.len(),
            1
        );
        answered(&mut h, pane, crate::server::resume::RESUME_PROMPT);
        let resumes = codex_requests(&h, "turn/start")
            .iter()
            .filter(|r| r.to_string().contains("The usage limit has reset"))
            .count();
        assert_eq!(resumes, 1);
    }

    #[test]
    fn a_prompt_to_a_parked_codex_pet_ends_the_park_and_goes() {
        let mut h = harness("profile-codex-park-prompt");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        park(&mut h, pane, u64::MAX);
        h.server.agent_prompt(pane, "after").unwrap();
        answered(&mut h, pane, "after");
        assert!(
            h.server.panes[&pane]
                .agent
                .as_deref()
                .unwrap()
                .limit
                .is_none()
        );
        // A prompt queued while parked waits; Send now is the go.
        park(&mut h, pane, u64::MAX);
        h.server
            .agent_queue(pane, QueueAction::Add, None, Some("later".into()), None)
            .unwrap();
        let item = h.server.panes[&pane].agent.as_deref().unwrap().queue[0].id;
        h.server
            .agent_queue(pane, QueueAction::Send, Some(item), None, None)
            .unwrap();
        answered(&mut h, pane, "later");
    }

    #[test]
    fn a_busy_codex_pets_queued_prompt_goes_next_never_into_the_turn() {
        let mut h = harness("profile-codex-no-steer");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "first").unwrap();
        h.server.agent_prompt(pane, "hold").unwrap();
        h.pump("the held turn", |s| {
            s.panes[&pane].agent.as_deref().unwrap().busy
        });
        for text in ["a", "b"] {
            h.server
                .agent_queue(pane, QueueAction::Add, None, Some(text.into()), None)
                .unwrap();
        }
        let b = h.server.panes[&pane].agent.as_deref().unwrap().queue[1].id;
        h.server
            .agent_queue(pane, QueueAction::Send, Some(b), None, None)
            .unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert!(agent.busy);
        let queued: Vec<&str> = agent.queue.iter().map(|q| q.text.as_str()).collect();
        assert_eq!(queued, ["b", "a"]);
        assert!(codex_requests(&h, "turn/steer").is_empty());
    }

    #[test]
    fn a_codex_pets_queued_prompt_survives_a_daemon_restart_as_not_sent() {
        let mut h = harness("profile-codex-restart-queue");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = h.new_agent();
        let pane = h
            .server
            .profile_mention(thread, "reviewer".into(), "first")
            .unwrap();
        // Codex has not opened the thread: the prompt is still perch's.
        assert_eq!(
            h.server.panes[&pane].agent.as_deref().unwrap().queue.len(),
            1
        );
        assert!(codex_requests(&h, "turn/start").is_empty());
        let h = h.restart();
        let (_, agent) = h
            .server
            .panes
            .iter()
            .find_map(|(id, p)| {
                let a = p.agent.as_deref().unwrap();
                a.profile.is_some().then_some((*id, a))
            })
            .unwrap();
        assert_eq!(agent.queue.len(), 1);
        assert_eq!(agent.queue[0].text, "first");
        assert!(agent.queue_held);
        let events = agent.in_memory(0, 10_000).unwrap();
        assert!(
            events
                .iter()
                .any(|(_, e)| e.contains("1 queued prompt was not sent before perch restarted")),
            "{events:?}"
        );
    }

    #[test]
    fn a_live_claude_pet_narrowed_runs_its_next_turn_with_the_new_tools() {
        let mut h = harness("profile-claude-narrow");
        let thread = h.new_agent();
        mention(&mut h, thread, "first").unwrap();
        assert_eq!(
            after(&launches(&h).pop().unwrap(), "--tools"),
            Some("Read,Grep")
        );
        let narrowed = REVIEWER.replace("\"Read\", \"Grep\"", "\"Read\"");
        write(&h, "reviewer", &narrowed);
        mention(&mut h, thread, "second").unwrap();
        assert_eq!(after(&launches(&h).pop().unwrap(), "--tools"), Some("Read"));
        // Given Grep back: the session keeps what it was narrowed to.
        write(&h, "reviewer", REVIEWER);
        let runs = launches(&h).len();
        mention(&mut h, thread, "third").unwrap();
        assert_eq!(launches(&h).len(), runs);
    }

    #[test]
    fn a_queued_follow_up_of_a_narrowed_pet_waits_for_the_new_limits() {
        let mut h = harness("profile-claude-queued");
        let thread = h.new_agent();
        let pane = h
            .server
            .profile_mention(thread, "reviewer".into(), "touch a.txt")
            .unwrap();
        h.pump("the pet to ask", |s| {
            !s.panes[&pane].agent.as_deref().unwrap().pending.is_empty()
        });
        h.server
            .agent_queue(pane, QueueAction::Add, None, Some("second".into()), None)
            .unwrap();
        // Into the running turn, after the narrowing: refused.
        write(
            &h,
            "reviewer",
            &REVIEWER.replace("\"Read\", \"Grep\"", "\"Read\""),
        );
        let item = h.server.panes[&pane].agent.as_deref().unwrap().queue[0].id;
        assert!(
            h.server
                .agent_queue(pane, QueueAction::Send, Some(item), None, None)
                .is_err()
        );
        let runs = launches(&h).len();
        let request = h.server.panes[&pane].agent.as_deref().unwrap().pending[0]
            .meta
            .request_id
            .clone();
        h.server
            .agent_answer(pane, &request, None, AgentDecision::Allow, None, None)
            .unwrap();
        h.pump("the queued prompt", |s| {
            let agent = s.panes[&pane].agent.as_deref().unwrap();
            agent.queue.is_empty() && !agent.busy
        });
        // It went out from a new process, with the narrowed tools.
        assert_eq!(launches(&h).len(), runs + 1);
        assert_eq!(after(&launches(&h).pop().unwrap(), "--tools"), Some("Read"));
        let prompts = log(&h, "prompt");
        assert_eq!(prompts.last().unwrap()["prompt"], "second");
    }

    #[test]
    fn a_prompt_into_a_working_codex_pet_waits_in_perchs_queue() {
        let mut h = harness("profile-codex-busy");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = codex_thread(&mut h);
        let pane = h
            .server
            .profile_mention(thread, "reviewer".into(), "touch a.txt")
            .unwrap();
        h.pump("the pet to ask", |s| {
            !s.panes[&pane].agent.as_deref().unwrap().pending.is_empty()
        });
        h.server.agent_prompt(pane, "second").unwrap();
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        assert_eq!(agent.queue.len(), 1);
        assert_eq!(codex_requests(&h, "turn/start").len(), 1);
    }

    #[test]
    fn a_codex_pet_with_a_tool_list_is_broken_and_never_starts() {
        let mut h = harness("profile-codex-refused");
        for tools in ["[]", r#"["Read"]"#, r#"["Read", "Bash", "Edit"]"#] {
            write(
                &h,
                "reviewer",
                &format!(
                    "name = \"R\"\nprovider = \"codex\"\ninstructions = \"SECRET\"\ntools = {tools}\n"
                ),
            );
            let broken = h.server.profile_broken();
            let error = broken[0]["error"].as_str().unwrap();
            assert!(
                error.contains("@reviewer")
                    && error
                        .contains("Codex can't enforce a tool list; remove `tools` or use Claude"),
                "{error}"
            );
            assert!(!error.contains("SECRET"), "{error}");
            let thread = h.new_agent();
            assert!(mention(&mut h, thread, "go").is_err());
        }
        assert!(codex_launches(&h).is_empty());
        // Nor does a session that a tool limit would narrow to a list.
        let mut profile: Profile = toml::from_str(CODEX_REVIEWER).unwrap();
        assert!(profile.check_launch("reviewer").is_ok());
        assert!(profile.keep_within(&["Read".to_string()]));
        assert!(profile.check_launch("reviewer").is_err());
        assert!(profile.codex_launch().is_err());
    }

    #[test]
    fn a_pet_on_an_unknown_provider_is_broken() {
        let h = harness("profile-provider-unknown");
        write(
            &h,
            "reviewer",
            "name = \"R\"\nprovider = \"gemini\"\ninstructions = \"i\"\n",
        );
        let broken = h.server.profile_broken();
        assert_eq!(broken[0]["handle"], "reviewer");
        let error = broken[0]["error"].as_str().unwrap();
        assert!(
            error.contains("provider") && error.contains("claude or codex"),
            "{error}"
        );
        assert!(!error.contains("gemini"), "{error}");
        assert!(h.server.profile_list().is_empty());
        let mut fields = fields("R");
        fields.provider = Some("acp".into());
        let mut h = h;
        assert!(h.server.profile_save("other", fields, true, None).is_err());
    }

    #[test]
    fn a_session_never_resumes_on_another_provider() {
        let mut h = harness("profile-provider-switch");
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "on claude").unwrap();
        let claude_id = h.server.panes[&pane].agent.as_deref().unwrap().id.clone();
        let claude_session = session(&h, pane);

        // Open, and its profile moved to Codex: it does not start again.
        let mut h = h.restart();
        let pane = *h
            .server
            .panes
            .iter()
            .find(|(_, p)| p.agent.as_deref().unwrap().profile.is_some())
            .unwrap()
            .0;
        write(&h, "reviewer", CODEX_REVIEWER);
        let error = h.server.agent_prompt(pane, "go").unwrap_err();
        assert!(error.contains("now runs on codex"), "{error}");
        assert!(codex_launches(&h).is_empty());
        let claude_runs = launches(&h).len();

        // Closed: a mention starts a new Codex session; the Claude one stays closed.
        let thread = *h
            .server
            .panes
            .iter()
            .find(|(_, p)| p.agent.as_deref().unwrap().profile.is_none())
            .unwrap()
            .0;
        h.server.command(0, Command::Close { pane }).unwrap();
        let codex = mention(&mut h, thread, "on codex").unwrap();
        let agent = h.server.panes[&codex].agent.as_deref().unwrap();
        assert_eq!(agent.spec.provider, "codex");
        assert_ne!(agent.id, claude_id);
        assert_ne!(session(&h, codex), claude_session);
        assert_eq!(launches(&h).len(), claude_runs);
        assert!(codex_requests(&h, "thread/resume").is_empty());

        // And back: the Codex session is not resumed on Claude, and being
        // newer it does not hide the Claude one, which comes back.
        let codex_session = session(&h, codex);
        h.server.command(0, Command::Close { pane: codex }).unwrap();
        write(&h, "reviewer", REVIEWER);
        let back = mention(&mut h, thread, "on claude again").unwrap();
        let agent = h.server.panes[&back].agent.as_deref().unwrap();
        assert_eq!(agent.spec.provider, "claude");
        assert_eq!(agent.id, claude_id);
        let argv = launches(&h).pop().unwrap();
        assert!(resumes(&argv, &claude_session), "{argv:?}");
        assert!(!resumes(&argv, &codex_session), "{argv:?}");
    }

    #[test]
    fn a_codex_pet_comes_back_on_codex_after_a_restart() {
        let mut h = harness("profile-codex-restart");
        write(&h, "reviewer", CODEX_REVIEWER);
        let thread = h.new_agent();
        let pane = mention(&mut h, thread, "before").unwrap();
        let thread_session = session(&h, pane);
        let agent = h.server.panes[&pane].agent.as_deref().unwrap();
        let stored: String = h
            .server
            .store
            .as_ref()
            .unwrap()
            .db
            .query_row(
                "SELECT provider FROM agents WHERE id = ?1",
                [&agent.id],
                |r| r.get(0),
            )
            .unwrap();
        // A perch from before Codex pets refuses it rather than run it as Claude.
        assert_eq!(stored, "codex-profile");
        let mut h = h.restart();
        let (pane, agent) = h
            .server
            .panes
            .iter()
            .find_map(|(id, p)| {
                let a = p.agent.as_deref().unwrap();
                a.profile.is_some().then_some((*id, a))
            })
            .unwrap();
        assert_eq!(agent.spec.provider, "codex");
        assert_eq!(
            agent.meta().profile.unwrap().provider.as_deref(),
            Some("codex")
        );
        let thread = h.server.panes[&pane].parent.unwrap();
        assert_eq!(mention(&mut h, thread, "after").unwrap(), pane);
        let resume = codex_requests(&h, "thread/resume").pop().unwrap();
        assert_eq!(resume["threadId"], thread_session.as_str());
        assert_eq!(resume["approvalPolicy"], "on-request");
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
        let closed = store.closed_profile_agent(&binding, "claude").unwrap();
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
        assert!(store.closed_profile_agent(&binding, "claude").is_none());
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
        // Keys perch does not know are left alone, unless one looks like a
        // misspelt tool limit: that must not quietly allow every tool.
        assert!(load(&format!("{base}extra = 1\n[later]\nx = 2")).is_ok());
        for typo in ["tool", "Tools", "allowed_tools"] {
            let error = load(&format!("{base}{typo} = [\"Read\"]")).unwrap_err();
            assert!(error.contains("`tools`"), "{error}");
        }
        assert!(load(&format!("{base}role = \"{}\"", "r".repeat(41))).is_err());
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
            provider: None,
            avatar: Some("R".into()),
            model: Some("haiku".into()),
            instructions: "Review only.\nSECRET-PERSONA \"\"\" '''".into(),
            tools: Some(vec!["Read".into(), "Grep".into()]),
            memory: None,
            role: Some("Reviewer".into()),
            bird: Some("owl".into()),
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
        let broken: [fn(&mut ProfileFields); 8] = [
            |f| f.bird = Some("dragon".into()),
            |f| f.role = Some("\u{202e}".into()),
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

    #[test]
    fn a_profile_reads_with_and_without_the_pet_fields() {
        let mut h = Harness::new("profile-pet-fields");
        h.server.profile_dir = h.dir.join("profiles");
        std::fs::create_dir_all(&h.server.profile_dir).unwrap();
        let dir = h.server.profile_dir.clone();
        write_private(
            &dir.join("old.toml"),
            "name = \"Seg\"\ninstructions = \"Review.\"\n",
        );
        write_private(
            &dir.join("new.toml"),
            "name = \"Klack\"\nrole = \"Tester\"\nbird = \"robin\"\ninstructions = \"Test.\"\n",
        );
        let old = Profile::load(&dir, "old").unwrap().listed(&dir, "old");
        assert_eq!((old.role, old.picture), (None, None));
        assert_eq!(
            old.bird.as_deref(),
            Some(bird_for("old", "Seg", None, None))
        );
        let new = Profile::load(&dir, "new").unwrap().listed(&dir, "new");
        assert_eq!(new.role.as_deref(), Some("Tester"));
        assert_eq!(new.bird.as_deref(), Some("robin"));
        let (fields, _) = h.server.profile_get("new").unwrap();
        assert_eq!(
            (fields.role.as_deref(), fields.bird.as_deref()),
            (Some("Tester"), Some("robin"))
        );
        // A bird of a newer perch is drawn as one perch knows.
        write_private(
            &dir.join("future.toml"),
            "name = \"Ok\"\nrole = \"Docs\"\nbird = \"kakapo\"\ninstructions = \"i\"\n",
        );
        let future = Profile::load(&dir, "future")
            .unwrap()
            .listed(&dir, "future");
        assert_eq!(future.bird.as_deref(), Some("parrot"));
    }

    #[test]
    fn saving_keeps_unknown_keys_comments_and_the_picture() {
        let mut h = Harness::new("profile-keep");
        h.server.profile_dir = h.dir.join("profiles");
        std::fs::create_dir_all(&h.server.profile_dir).unwrap();
        let path = h.server.profile_dir.join("reviewer.toml");
        write_private(
            &path,
            "# my reviewer\nname = \"Seg\" # short\nmood = \"calm\"\npicture = \"reviewer.png\"\n\
             instructions = \"Review.\"\nmemory = \"m\"\n\n[extra]\nlevel = 3\n",
        );
        let (mut fields, rev) = h.server.profile_get("reviewer").unwrap();
        fields.name = "Seg Two".into();
        fields.role = Some("Reviewer".into());
        fields.memory = None;
        h.server
            .profile_save("reviewer", fields, false, Some(&rev))
            .unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        for kept in [
            "# my reviewer",
            "name = \"Seg Two\" # short",
            "mood = \"calm\"",
            "picture = \"reviewer.png\"",
            "[extra]",
            "level = 3",
            "role = \"Reviewer\"",
        ] {
            assert!(text.contains(kept), "{kept} missing from:\n{text}");
        }
        assert!(!text.contains("memory"), "{text}");
        let (fields, _) = h.server.profile_get("reviewer").unwrap();
        assert_eq!(fields.name, "Seg Two");
        assert_eq!(fields.instructions, "Review.");
    }

    fn png(side: u32) -> String {
        base64::engine::general_purpose::STANDARD
            .encode(crate::server::pets::tests::png(side, side))
    }

    #[test]
    fn a_picture_is_checked_stored_beside_the_profile_and_listed() {
        let mut h = Harness::new("profile-picture");
        h.server.profile_dir = h.dir.join("profiles");
        h.server
            .profile_save("reviewer", fields("Seg"), true, None)
            .unwrap();
        let rev = |h: &Harness| h.server.profile_get("reviewer").unwrap().1;
        let dir = h.server.profile_dir.clone();
        let refused = |h: &mut Harness, data: &str| {
            let rev = rev(h);
            h.server
                .profile_picture_set("reviewer", &rev, Some(data))
                .unwrap_err()
        };
        // Type comes from the bytes: a PNG name on a GIF or text is refused.
        let gif = base64::engine::general_purpose::STANDARD.encode(b"GIF89a\x10\0\x10\0");
        assert!(refused(&mut h, &gif).contains("PNG, WebP or JPEG"));
        assert!(refused(&mut h, "not base64!").contains("base64"));
        let huge = "A".repeat(MAX_PICTURE_BYTES / 3 * 4 + 64);
        assert!(refused(&mut h, &huge).contains("1 MiB"));
        assert!(refused(&mut h, &png(8)).contains("16 to 4096"));
        assert!(!dir.join("reviewer.png").exists());
        // A stale revision changes nothing.
        let stale = h
            .server
            .profile_picture_set("reviewer", "old", Some(&png(64)))
            .unwrap_err();
        assert!(stale.contains("changed since"), "{stale}");
        // No handle can reach outside the folder.
        for handle in ["../x", "a/b", "Up", ""] {
            assert!(
                h.server
                    .profile_picture_set(handle, "r", Some(&png(64)))
                    .is_err()
            );
            assert!(h.server.profile_picture(handle).is_err());
        }

        let r = rev(&h);
        h.server
            .profile_picture_set("reviewer", &r, Some(&png(64)))
            .unwrap();
        let file = dir.join("reviewer.png");
        assert_eq!(
            std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let listed = &h.server.profile_list()[0];
        let tag = listed.picture.clone().expect("a picture tag");
        let (mime, data) = h.server.profile_picture("reviewer").unwrap();
        assert_eq!((mime, data.as_str()), ("image/png", png(64).as_str()));
        // A new picture gets a new tag; the profile's text is untouched.
        let r = rev(&h);
        h.server
            .profile_picture_set("reviewer", &r, Some(&png(128)))
            .unwrap();
        assert_ne!(h.server.profile_list()[0].picture.as_ref(), Some(&tag));
        assert_eq!(h.server.profile_get("reviewer").unwrap().0, fields("Seg"));
        // Taking it away removes the file and the key.
        let r = rev(&h);
        h.server.profile_picture_set("reviewer", &r, None).unwrap();
        assert!(!file.exists());
        assert!(h.server.profile_list()[0].picture.is_none());
        assert!(h.server.profile_picture("reviewer").is_err());

        // Deleting the profile takes its picture along.
        let r = rev(&h);
        h.server
            .profile_picture_set("reviewer", &r, Some(&png(64)))
            .unwrap();
        let r = rev(&h);
        h.server.profile_delete("reviewer", &r).unwrap();
        assert!(!file.exists());
    }

    #[test]
    fn only_a_picture_named_for_its_handle_counts() {
        let mut h = Harness::new("profile-picture-name");
        h.server.profile_dir = h.dir.join("profiles");
        std::fs::create_dir_all(&h.server.profile_dir).unwrap();
        let dir = h.server.profile_dir.clone();
        std::fs::write(
            h.dir.join("outside.png"),
            crate::server::pets::tests::png(64, 64),
        )
        .unwrap();
        for name in [
            "../outside.png",
            "other.png",
            "a.png.png",
            "a.gif",
            "/tmp/a.png",
        ] {
            write_private(
                &dir.join("a.toml"),
                &format!("name = \"A\"\ninstructions = \"i\"\npicture = \"{name}\"\n"),
            );
            assert!(
                Profile::load(&dir, "a").unwrap().picture_ext("a").is_none(),
                "{name}"
            );
            assert!(h.server.profile_picture("a").is_err(), "{name}");
        }
        // A link in its place is not followed.
        std::os::unix::fs::symlink(h.dir.join("outside.png"), dir.join("a.png")).unwrap();
        write_private(
            &dir.join("a.toml"),
            "name = \"A\"\ninstructions = \"i\"\npicture = \"a.png\"\n",
        );
        assert!(h.server.profile_picture("a").is_err());
        assert!(h.server.profile_list()[0].picture.is_none());
    }

    #[test]
    fn editing_pictures_is_refused_inside_panes() {
        for req in [
            Request::ProfilePicture { handle: "a".into() },
            Request::ProfilePictureSet {
                handle: "a".into(),
                rev: "r".into(),
                data: None,
            },
        ] {
            assert!(req.refused_in_pane(), "{req:?}");
        }
    }
}
