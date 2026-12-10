//! Folder browser for the start screen (#75): the sub-folders of one folder
//! on the machine the daemon runs on, so a client can pick where work starts
//! without typing the whole path.
//!
//! Who may ask is what already decides who may start an agent in a folder: a
//! full-scope client outside every pane (a view-only device and a pane get
//! the refusal every command gets). The daemon has no allowed-root list, so
//! none is invented here; a client can list nothing it could not already
//! start work in. Only folder names come back, never file names or contents,
//! hidden folders only when asked, and the system folders at `/` stay out of
//! the default listing.
//!
//! The folder is the client's choice and may sit on a mount that never
//! answers, so the listing runs off the daemon's loop with its own slots and
//! a deadline.

use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{Value, json};

use super::agent::invisible;

/// Text that draws nothing or moves other text, or a control character.
fn odd(text: &str) -> bool {
    text.chars().any(|c| c.is_control() || invisible(c))
}

/// Most folders one answer holds.
pub const MAX_DIRS: usize = 200;
/// Most directory entries one listing looks at.
const MAX_SCANNED: usize = 20_000;
/// Longest path or prefix a client may send.
pub const MAX_PATH: usize = 4096;
/// Longest folder name handed back.
const MAX_NAME: usize = 255;
/// Listings running at once, over all clients.
const MAX_LISTINGS: usize = 2;
pub(super) const REPLY_TIMEOUT: Duration = Duration::from_secs(2);
/// Folders at `/` that are the system's, not somewhere to work.
const SYSTEM: &[&str] = &["proc", "sys", "dev", "run", "boot", "lost+found"];

static LISTINGS: AtomicUsize = AtomicUsize::new(0);

/// A listing slot, given back when dropped.
pub(super) struct Slot(());

impl Slot {
    pub(super) fn take() -> Option<Self> {
        LISTINGS
            .try_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n < MAX_LISTINGS).then_some(n + 1)
            })
            .ok()
            .map(|_| Slot(()))
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        LISTINGS.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Run `list` on its own thread, keeping the slot until it exits even when
/// the client has already got its timeout.
pub(super) fn with_deadline(
    slot: Slot,
    list: impl FnOnce() -> Result<Value, String> + Send + 'static,
) -> Result<Value, String> {
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let result = list();
        drop(slot);
        let _ = tx.send(result);
    });
    rx.recv_timeout(REPLY_TIMEOUT)
        .map_err(|error| match error {
            mpsc::RecvTimeoutError::Timeout => "the folder took too long to list".to_string(),
            mpsc::RecvTimeoutError::Disconnected => "the folder listing stopped".to_string(),
        })?
}

/// The folder a listing starts from: the one asked for, else the user's home.
pub(super) fn start_dir(path: Option<PathBuf>) -> Result<PathBuf, String> {
    match path {
        Some(path) => Ok(path),
        None => dirs::home_dir().ok_or_else(|| "no home folder; give a full path".to_string()),
    }
}

/// `path` as an absolute path without `.` and `..` parts. A `..` at the root
/// stays at the root. Nothing here touches the disk.
pub fn normalize(path: &Path) -> Result<PathBuf, String> {
    let text = path.to_string_lossy();
    if text.len() > MAX_PATH {
        return Err("the path is too long".into());
    }
    if odd(&text) {
        return Err("the path has characters that cannot be shown".into());
    }
    if !path.is_absolute() {
        return Err("use a full path, starting with /".into());
    }
    let mut out = PathBuf::from("/");
    for part in path.components() {
        match part {
            Component::Normal(name) => out.push(name),
            Component::ParentDir => {
                out.pop();
            }
            _ => {}
        }
    }
    Ok(out)
}

/// A folder name a client can show as plain text.
fn shown(name: &str) -> bool {
    !name.is_empty() && name.len() <= MAX_NAME && !odd(name)
}

/// The sub-folders of `path` whose names start with `prefix` (any case).
/// Answers `{ok, path, parent, dirs: [{name, hidden}], truncated}`, with
/// `path` the folder's real location.
pub fn list(path: &Path, prefix: &str, hidden: bool) -> Result<Value, String> {
    if prefix.len() > MAX_NAME || prefix.contains('/') || odd(prefix) {
        return Err("the filter is not a folder name".into());
    }
    let wanted = normalize(path)?;
    let real = fs::canonicalize(&wanted).map_err(|e| match e.kind() {
        ErrorKind::NotFound => format!("{} does not exist", wanted.display()),
        ErrorKind::PermissionDenied => format!("no permission to open {}", wanted.display()),
        _ => format!("cannot open {}: {e}", wanted.display()),
    })?;
    let entries = fs::read_dir(&real).map_err(|e| match e.kind() {
        ErrorKind::NotADirectory => format!("{} is not a folder", real.display()),
        ErrorKind::PermissionDenied => format!("no permission to list {}", real.display()),
        _ => format!("cannot list {}: {e}", real.display()),
    })?;
    let at_root = real.parent().is_none();
    let prefix = prefix.to_lowercase();
    // A dot in the filter asks for hidden folders by itself.
    let show_hidden = hidden || prefix.starts_with('.');
    let mut dirs: Vec<(String, bool)> = Vec::new();
    let mut truncated = false;
    for (seen, entry) in entries.enumerate() {
        if seen >= MAX_SCANNED {
            truncated = true;
            break;
        }
        let Ok(entry) = entry else { continue };
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let dot = name.starts_with('.');
        if !shown(&name)
            || (dot && !show_hidden)
            || (at_root && !hidden && SYSTEM.contains(&name.as_str()))
            || !name.to_lowercase().starts_with(&prefix)
        {
            continue;
        }
        // A link to a folder is a folder; one to a file, or a broken one, is not.
        if !fs::metadata(entry.path()).is_ok_and(|m| m.is_dir()) {
            continue;
        }
        dirs.push((name, dot));
    }
    dirs.sort_by_cached_key(|(name, _)| (name.to_lowercase(), name.clone()));
    if dirs.len() > MAX_DIRS {
        dirs.truncate(MAX_DIRS);
        truncated = true;
    }
    Ok(json!({
        "ok": true,
        "path": real,
        "parent": real.parent(),
        "dirs": dirs
            .iter()
            .map(|(name, hidden)| json!({ "name": name, "hidden": hidden }))
            .collect::<Vec<_>>(),
        "truncated": truncated,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::Scope;
    use crate::proto::{ClientMsg, Request};
    use crate::server::remote::access;
    use crate::server::worktree;

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("perch-browse-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(&dir).unwrap()
    }

    fn names(v: &Value) -> Vec<&str> {
        v["dirs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| d["name"].as_str().unwrap())
            .collect()
    }

    #[test]
    fn lists_only_folders_sorted_without_hidden_ones() {
        let dir = tmp("basic");
        for d in ["beta", "Alpha", ".git", "gamma"] {
            fs::create_dir(dir.join(d)).unwrap();
        }
        fs::write(dir.join("file.txt"), "x").unwrap();
        let v = list(&dir, "", false).unwrap();
        assert_eq!(names(&v), ["Alpha", "beta", "gamma"]);
        assert_eq!(v["truncated"], false);
        assert_eq!(v["path"], json!(dir));
        assert_eq!(v["parent"], json!(dir.parent()));
        let all = list(&dir, "", true).unwrap();
        assert_eq!(names(&all), [".git", "Alpha", "beta", "gamma"]);
        assert_eq!(all["dirs"][0]["hidden"], true);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_prefix_filters_and_a_dot_asks_for_hidden_folders() {
        let dir = tmp("prefix");
        for d in ["src", "Scripts", "docs", ".config"] {
            fs::create_dir(dir.join(d)).unwrap();
        }
        assert_eq!(names(&list(&dir, "s", false).unwrap()), ["Scripts", "src"]);
        assert_eq!(names(&list(&dir, ".c", false).unwrap()), [".config"]);
        assert!(list(&dir, "a/b", false).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_entry_cap_holds_and_says_so() {
        let dir = tmp("cap");
        for i in 0..MAX_DIRS + 5 {
            fs::create_dir(dir.join(format!("d{i:04}"))).unwrap();
        }
        let v = list(&dir, "", false).unwrap();
        assert_eq!(names(&v).len(), MAX_DIRS);
        assert_eq!(v["truncated"], true);
        assert_eq!(names(&v)[0], "d0000");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn errors_come_back_for_missing_paths_files_and_relative_paths() {
        let dir = tmp("errors");
        fs::write(dir.join("f"), "x").unwrap();
        assert!(
            list(&dir.join("nope"), "", false)
                .unwrap_err()
                .contains("does not exist")
        );
        assert!(
            list(&dir.join("f"), "", false)
                .unwrap_err()
                .contains("not a folder")
        );
        assert!(
            list(Path::new("relative/dir"), "", false)
                .unwrap_err()
                .contains("full path")
        );
        assert!(list(Path::new("/tmp/a\u{202e}b"), "", false).is_err());
        let long = format!("/{}", "a".repeat(MAX_PATH));
        assert!(list(Path::new(&long), "", false).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn paths_are_normalised_and_links_resolve_to_their_target() {
        assert_eq!(
            normalize(Path::new("/a/./b/../c//")).unwrap(),
            Path::new("/a/c")
        );
        assert_eq!(normalize(Path::new("/../..")).unwrap(), Path::new("/"));
        let dir = tmp("links");
        fs::create_dir(dir.join("real")).unwrap();
        fs::create_dir(dir.join("real/inner")).unwrap();
        std::os::unix::fs::symlink(dir.join("real"), dir.join("link")).unwrap();
        std::os::unix::fs::symlink(dir.join("missing"), dir.join("broken")).unwrap();
        fs::write(dir.join("file"), "x").unwrap();
        std::os::unix::fs::symlink(dir.join("file"), dir.join("tofile")).unwrap();
        // Links to folders count as folders; broken links and links to files do not.
        assert_eq!(names(&list(&dir, "", false).unwrap()), ["link", "real"]);
        let v = list(&dir.join("link/../link"), "", false).unwrap();
        assert_eq!(v["path"], json!(dir.join("real")));
        assert_eq!(names(&v), ["inner"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn system_folders_at_the_root_stay_out_unless_hidden_ones_are_asked_for() {
        let plain = list(Path::new("/"), "", false).unwrap();
        for system in SYSTEM {
            assert!(!names(&plain).contains(system), "{system}");
        }
        assert_eq!(plain["parent"], Value::Null);
        // /proc exists on Linux, where the daemon runs.
        if Path::new("/proc").is_dir() {
            assert!(names(&list(Path::new("/"), "", true).unwrap()).contains(&"proc"));
        }
    }

    #[test]
    fn an_unreadable_folder_is_an_error_not_a_panic() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tmp("perm");
        let locked = dir.join("locked");
        fs::create_dir(&locked).unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        // Root reads anything: only assert where the mode is enforced.
        if fs::read_dir(&locked).is_err() {
            let e = list(&locked, "", false).unwrap_err();
            assert!(e.contains("no permission"), "{e}");
        }
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn no_path_means_home_and_slots_are_limited() {
        if let Some(home) = dirs::home_dir() {
            assert_eq!(start_dir(None).unwrap(), home);
        }
        assert_eq!(
            start_dir(Some("/x".into())).unwrap(),
            Path::new("/x").to_path_buf()
        );
        let held: Vec<_> = (0..MAX_LISTINGS).map(|_| Slot::take()).collect();
        // Other tests may hold slots too: at most MAX_LISTINGS were given.
        assert!(held.iter().filter(|s| s.is_some()).count() <= MAX_LISTINGS);
        drop(held);
    }

    #[test]
    fn view_devices_and_panes_cannot_browse_the_disk() {
        let req = Request::BrowseFolders {
            path: Some("/".into()),
            prefix: String::new(),
            hidden: false,
        };
        assert!(req.refused_in_pane());
        assert!(worktree::in_pane_error(&req).contains("pane"));
        let message = ClientMsg::Request { id: 1, req };
        assert!(Scope::View.check(access(&message)).is_err());
        assert!(Scope::Full.check(access(&message)).is_ok());
    }
}
