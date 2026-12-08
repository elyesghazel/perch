//! The saved default permission mode (#137): Auto or Bypass for every new
//! Claude thread a person starts, per environment.
//!
//! Presets can't hold Auto or Bypass: a preset is something a process in a
//! pane, a schedule or a watcher can start (#62). So the default lives here,
//! in `permission-default-<env>.json` in the private state dir (0700 dir,
//! 0600 file), and not in config.toml, which `config_set`, `setup_defaults`
//! and hand-copied dotfiles write. Only `cmd{op:"agent_default_mode"}` writes
//! it: full scope, refused from inside a pane, Bypass only with
//! `confirm_bypass`. The daemon never applies it by itself: it goes out in
//! `state` to the attached clients, which show it on a new thread's mode chip
//! and send it as that thread's `permission_mode` (Bypass with its confirm).
//! So a thread never starts in a mode the person didn't see, and `perch
//! spawn`, MCP, schedules, watchers, delegations and handoffs never get it.

use std::fs::OpenOptions;
use std::io::{self, Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::agent::ELEVATED_MODES;

const MAX_BYTES: u64 = 256;

/// The providers a default can be saved for: Codex's Auto is already a
/// preset mode and it has no Bypass; ACP agents have neither.
pub const PROVIDERS: &[&str] = &["claude"];

#[derive(Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    claude: Option<String>,
}

impl File {
    fn validate(self) -> Result<Self> {
        if let Some(mode) = &self.claude {
            ensure!(
                ELEVATED_MODES.contains(&mode.as_str()),
                "not a default permission mode"
            );
        }
        Ok(self)
    }
}

/// The saved defaults, with the file they live in (none in tests that don't
/// ask for one: a save is refused then, and nothing is a default).
#[derive(Default)]
pub(super) struct ModeDefaults {
    path: Option<PathBuf>,
    current: File,
}

impl ModeDefaults {
    pub(super) fn open(dir: &Path, env: &str) -> Self {
        let path = dir.join(format!("permission-default-{env}.json"));
        // An unreadable or odd file is no default: the safe mode stays.
        let current = read(&path).unwrap_or_else(|error| {
            eprintln!("perch: ignoring the saved default permission mode: {error:#}");
            File::default()
        });
        Self {
            path: Some(path),
            current,
        }
    }

    #[cfg(test)]
    pub(super) fn get(&self, provider: &str) -> Option<&str> {
        match provider {
            "claude" => self.current.claude.as_deref(),
            _ => None,
        }
    }

    /// For `state`: the providers that have a saved default, with it.
    pub(super) fn saved(&self) -> std::collections::BTreeMap<String, String> {
        self.current
            .claude
            .iter()
            .map(|mode| ("claude".to_owned(), mode.clone()))
            .collect()
    }

    /// Save `mode` (None: back to the preset's mode) as `provider`'s default.
    /// The caller made sure the client is full scope and outside every pane.
    /// Whether it changed.
    pub(super) fn set(
        &mut self,
        provider: &str,
        mode: Option<&str>,
        confirm_bypass: bool,
    ) -> Result<bool, String> {
        if !PROVIDERS.contains(&provider) {
            return Err("only Claude threads take a saved Auto or Bypass default".into());
        }
        if let Some(mode) = mode {
            if !ELEVATED_MODES.contains(&mode) {
                return Err(
                    "a saved default is Auto or Bypass; set safe modes on the preset instead"
                        .into(),
                );
            }
            if mode == "bypassPermissions" && !confirm_bypass {
                return Err(
                    "Bypass runs every tool without asking: it needs an explicit confirm".into(),
                );
            }
        }
        let next = File {
            claude: mode.map(str::to_owned),
        };
        if next == self.current {
            return Ok(false);
        }
        let path = self
            .path
            .as_deref()
            .ok_or("this environment can't save a default mode")?;
        if let Err(error) = write(path, &next) {
            eprintln!("perch: could not save the default permission mode: {error:#}");
            return Err("could not save the default permission mode".into());
        }
        self.current = next;
        Ok(true)
    }

    /// For the `presets` reply: each provider's saved default, or null.
    pub(super) fn json(&self) -> Value {
        json!({ "claude": self.current.claude })
    }
}

fn read(path: &Path) -> Result<File> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(File::default()),
        Err(error) => return Err(error.into()),
    };
    let meta = file.metadata()?;
    if !(meta.is_file() && meta.uid() == crate::ipc::uid() && meta.mode() & 0o7777 == 0o600) {
        bail!("{} is not a private file", path.display());
    }
    let mut json = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut json)?;
    ensure!(json.len() as u64 <= MAX_BYTES, "the file is too large");
    serde_json::from_slice::<File>(&json)?.validate()
}

fn write(path: &Path, file: &File) -> Result<()> {
    let dir = path
        .parent()
        .expect("the default mode file is inside the state directory");
    let mut tmp = tempfile::Builder::new()
        .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o600))
        .tempfile_in(dir)?;
    serde_json::to_writer(&mut tmp, file)?;
    tmp.flush()?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn a_default_is_saved_privately_per_environment() {
        let dir = tempfile::tempdir().unwrap();
        let mut saved = ModeDefaults::open(dir.path(), "local");
        assert_eq!(saved.get("claude"), None);
        saved.set("claude", Some("auto"), false).unwrap();
        let file = dir.path().join("permission-default-local.json");
        let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(
            ModeDefaults::open(dir.path(), "local").get("claude"),
            Some("auto")
        );
        assert_eq!(ModeDefaults::open(dir.path(), "other").get("claude"), None);
        saved
            .set("claude", Some("bypassPermissions"), true)
            .unwrap();
        assert_eq!(
            ModeDefaults::open(dir.path(), "local").get("claude"),
            Some("bypassPermissions")
        );
        saved.set("claude", None, false).unwrap();
        assert_eq!(ModeDefaults::open(dir.path(), "local").get("claude"), None);
    }

    #[test]
    fn bypass_needs_a_confirm_and_only_elevated_claude_modes_are_saved() {
        let dir = tempfile::tempdir().unwrap();
        let mut saved = ModeDefaults::open(dir.path(), "local");
        let refused = saved
            .set("claude", Some("bypassPermissions"), false)
            .unwrap_err();
        assert!(refused.contains("confirm"), "{refused}");
        for (provider, mode) in [
            ("claude", "default"),
            ("claude", "dontAsk"),
            ("claude", "bypass"),
            ("codex", "default"),
            ("codex", "bypassPermissions"),
            ("acp", "auto"),
        ] {
            assert!(
                saved.set(provider, Some(mode), true).is_err(),
                "{provider} {mode}"
            );
        }
        assert_eq!(saved.get("claude"), None);
        assert!(!dir.path().join("permission-default-local.json").exists());
        // Without a file to keep it in, nothing is saved.
        let mut none = ModeDefaults::default();
        assert!(none.set("claude", Some("auto"), false).is_err());
        assert_eq!(none.get("claude"), None);
    }

    #[test]
    fn an_odd_file_is_no_default() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("permission-default-local.json");
        let write = |body: &str, mode: u32| {
            let _ = std::fs::remove_file(&file);
            std::fs::write(&file, body).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        for (body, mode) in [
            (r#"{"claude":"auto"}"#, 0o644),
            (r#"{"claude":"dontAsk"}"#, 0o600),
            (r#"{"claude":"auto","codex":"default"}"#, 0o600),
            ("not json", 0o600),
        ] {
            write(body, mode);
            assert_eq!(
                ModeDefaults::open(dir.path(), "local").get("claude"),
                None,
                "{body} {mode:o}"
            );
        }
        // A link is not followed.
        std::fs::remove_file(&file).unwrap();
        let real = dir.path().join("real.json");
        std::fs::write(&real, r#"{"claude":"auto"}"#).unwrap();
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o600)).unwrap();
        std::os::unix::fs::symlink(&real, &file).unwrap();
        assert_eq!(ModeDefaults::open(dir.path(), "local").get("claude"), None);
    }
}
