use std::fs::OpenOptions;
use std::io::{self, Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use anyhow::{Result, ensure};
use serde_json::{Value, json};

use super::state::Server;
use crate::appearance::{Appearance, AppearanceEdit};

const MAX_BYTES: u64 = 1024;

#[derive(Default)]
pub(super) struct AppearanceStore {
    path: Option<PathBuf>,
    pub(super) current: Option<Appearance>,
}

impl AppearanceStore {
    pub(super) fn open(dir: &Path, env: &str) -> Self {
        let path = dir.join(format!("appearance-{env}.json"));
        let current = match read(&path) {
            Ok(appearance) => appearance,
            Err(error) => {
                eprintln!("perch: could not read saved appearance: {error:#}");
                None
            }
        };
        Self {
            path: Some(path),
            current,
        }
    }

    fn set(&mut self, edit: AppearanceEdit) -> Result<bool, String> {
        let next = edit.apply(self.current.unwrap_or_default())?;
        if self.current == Some(next) {
            return Ok(false);
        }
        let path = self
            .path
            .as_deref()
            .ok_or("Appearance storage is unavailable.")?;
        if let Err(error) = write(path, next) {
            eprintln!("perch: could not save appearance: {error:#}");
            return Err("Could not save appearance on this environment.".into());
        }
        self.current = Some(next);
        Ok(true)
    }
}

fn read(path: &Path) -> Result<Option<Appearance>> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let meta = file.metadata()?;
    ensure!(
        meta.is_file() && meta.uid() == crate::ipc::uid() && meta.mode() & 0o7777 == 0o600,
        "expected a private appearance file"
    );
    let mut json = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut json)?;
    ensure!(
        json.len() as u64 <= MAX_BYTES,
        "appearance file is too large"
    );
    let appearance: Appearance = serde_json::from_slice(&json)?;
    Ok(Some(appearance.validate().map_err(anyhow::Error::msg)?))
}

fn write(path: &Path, appearance: Appearance) -> Result<()> {
    let dir = path
        .parent()
        .expect("appearance file is inside the state directory");
    let mut file = tempfile::Builder::new()
        .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o600))
        .tempfile_in(dir)?;
    serde_json::to_writer(&mut file, &appearance)?;
    file.flush()?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

impl Server {
    pub(super) fn appearance_set(&mut self, edit: AppearanceEdit) -> Value {
        match self.appearance.set(edit) {
            Ok(changed) => {
                if changed {
                    self.publish_state();
                }
                json!({ "ok": true })
            }
            Err(error) => json!({ "ok": false, "error": error }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::appearance::{ColorMode, ColorTheme};

    #[test]
    fn appearance_persists_per_environment_and_preserves_concurrent_fields() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = AppearanceStore::open(dir.path(), "local");
        assert!(store.current.is_none());
        assert_eq!(store.set(AppearanceEdit::Mode(ColorMode::Light)), Ok(true));
        assert_eq!(store.set(AppearanceEdit::ChatSize(Some(18))), Ok(true));
        assert_eq!(store.set(AppearanceEdit::ChatSize(Some(18))), Ok(false));
        assert!(store.set(AppearanceEdit::TerminalSize(Some(255))).is_err());
        let loaded = AppearanceStore::open(dir.path(), "local").current.unwrap();
        assert_eq!(loaded.mode, ColorMode::Light);
        assert_eq!(loaded.chat_size, Some(18));
        assert_eq!(loaded.terminal_size, None);
        assert!(AppearanceStore::open(dir.path(), "other").current.is_none());
    }

    #[test]
    fn failed_appearance_write_keeps_previous_value() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = AppearanceStore::open(dir.path(), "local");
        let initial = Appearance::default();
        store.set(AppearanceEdit::Import(initial)).unwrap();
        std::fs::remove_dir_all(dir.path()).unwrap();
        assert!(
            store
                .set(AppearanceEdit::Theme(ColorTheme::HighContrast))
                .is_err()
        );
        assert_eq!(store.current, Some(initial));
    }

    #[test]
    fn new_themes_persist_and_a_newer_clients_theme_reads_as_perch() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = AppearanceStore::open(dir.path(), "local");
        assert_eq!(
            store.set(AppearanceEdit::Theme(ColorTheme::Dracula)),
            Ok(true)
        );
        let path = dir.path().join("appearance-local.json");
        let saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["theme"], "dracula");
        assert_eq!(
            AppearanceStore::open(dir.path(), "local")
                .current
                .unwrap()
                .theme,
            ColorTheme::Dracula
        );
        // A file written by a newer daemon keeps its mode and sizes.
        write(
            &path,
            Appearance {
                mode: ColorMode::Dark,
                chat_size: Some(15),
                ..Appearance::default()
            },
        )
        .unwrap();
        let text = std::fs::read_to_string(&path)
            .unwrap()
            .replace(r#""theme":"perch""#, r#""theme":"some_future_theme""#);
        std::fs::write(&path, text).unwrap();
        let loaded = AppearanceStore::open(dir.path(), "local").current.unwrap();
        assert_eq!(
            (loaded.mode, loaded.theme, loaded.chat_size),
            (ColorMode::Dark, ColorTheme::Perch, Some(15))
        );
    }

    #[test]
    fn view_devices_and_panes_cannot_write_appearance() {
        let req = crate::proto::Request::AppearanceSet {
            edit: AppearanceEdit::Mode(ColorMode::Light),
        };
        assert!(req.refused_in_pane());
        let msg = crate::proto::ClientMsg::Request { id: 1, req };
        assert!(
            crate::auth::Scope::View
                .check(super::super::remote::access(&msg))
                .is_err()
        );
    }
}
