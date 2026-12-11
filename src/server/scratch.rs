//! Scratch folders (#113): every agent thread gets a folder of its own for
//! temporary files (scripts, downloads, intermediate output), outside the
//! project folder and not a shared `/tmp`. It lies under perch's state dir,
//! `<state>/scratch/<env>/<agent id>`, mode 0700, and is made when the agent
//! starts. The agent finds it in `PERCH_SCRATCH`.
//!
//! The folder name comes from the thread's own id (letters and digits perch
//! generated), never from anything a client or agent sends. For an ACP agent's
//! `fs/*` requests the folder is a second root next to the project folder:
//! exactly that one folder, so neither its parent nor another thread's
//! scratch folder is reachable through it (see `AgentPane::acp_confine`).
//!
//! Purging or archiving a thread removes its folder; `[scratch] keep_days`
//! removes folders nothing has touched for that long; `[scratch] max_mb`
//! caps the total, and perch refuses the writes it handles itself (ACP) and
//! says so in the thread when it is full. Agents that write there with their
//! own tools are told, not stopped.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use serde_json::{Value, json};

use crate::layout::PaneId;

use super::state::Server;

/// The variable that names the folder in the agent's environment.
pub const ENV: &str = "PERCH_SCRATCH";

/// Said once to a thread, with its first prompt.
pub const PROMPT_NOTE: &str =
    "[perch] Put temporary files in $PERCH_SCRATCH (a folder only this thread uses).\n\n";

const MIB: u64 = 1024 * 1024;
/// Entries one listing or size count looks at, so a folder an agent filled
/// with millions of files can't stall the daemon.
const MAX_ENTRIES: usize = 20_000;
/// Files a listing returns.
const MAX_LISTED: usize = 500;
const MAX_DEPTH: usize = 12;
const DAY: Duration = Duration::from_secs(24 * 60 * 60);
/// How often the age cleanup and the size check run.
const SWEEP_EVERY: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 300 });

/// `<state>/scratch/<env>`: the folder that holds every thread's folder. The
/// environment name is a path component, so anything else than a plain name
/// is replaced.
pub fn root_for(state_dir: &Path, env: &str) -> PathBuf {
    state_dir.join("scratch").join(env_component(env))
}

/// The environment name as one plain path component.
pub fn env_component(env: &str) -> String {
    let name: String = env
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if name.is_empty() {
        "default".into()
    } else {
        name
    }
}

/// A thread's folder under `root`. Only an id of letters and digits names
/// one, so no `..`, `/` or hidden name gets in.
pub fn thread_dir(root: &Path, agent: &str) -> Option<PathBuf> {
    (!agent.is_empty() && agent.len() <= 64 && agent.bytes().all(|c| c.is_ascii_alphanumeric()))
        .then(|| root.join(agent))
}

/// Make `dir` and the folders above it up to `root` private to this user, or
/// say why that can't be. Nothing it finds may be a link.
pub fn ensure(root: &Path, dir: &Path) -> io::Result<()> {
    if dir.parent() != Some(root) {
        return Err(io::Error::other("not a thread folder of this daemon"));
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true).mode(0o700);
    builder.create(root)?;
    private(root)?;
    builder.recursive(false);
    match builder.create(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    private(dir)
}

/// `dir` is a real folder (not a link) of this user, mode 0700.
pub(super) fn private(dir: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(dir)?;
    if !meta.is_dir() {
        return Err(io::Error::other(format!(
            "{} is not a folder (or is a link)",
            dir.display()
        )));
    }
    // SAFETY: geteuid has no preconditions.
    if meta.uid() != unsafe { libc::geteuid() } {
        return Err(io::Error::other(format!(
            "{} belongs to another user",
            dir.display()
        )));
    }
    if meta.mode() & 0o777 != 0o700 {
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// The folder as it really is, when it is a real folder of this daemon: no
/// link in it or in the path to it. Only then does it count as inside the
/// agent's allowed area.
pub fn real_dir(root: &Path, dir: &Path) -> Result<PathBuf, String> {
    if dir.parent() != Some(root) {
        return Err("it is not this thread's scratch folder".into());
    }
    let real = dir
        .canonicalize()
        .map_err(|_| "the scratch folder is not there".to_string())?;
    let real_root = root
        .canonicalize()
        .map_err(|_| "the scratch folder is not there".to_string())?;
    if real.parent() != Some(real_root.as_path()) || real.file_name() != dir.file_name() {
        return Err("the scratch folder is a link or moved, so perch does not use it".into());
    }
    private(&real).map_err(|e| e.to_string())?;
    Ok(real)
}

/// Delete `agent`'s folder, if it has one.
pub fn remove(root: &Path, agent: &str) {
    if let Some(dir) = thread_dir(root, agent) {
        remove_dir(&dir);
    }
}

fn remove_dir(dir: &Path) {
    // Not following links: a link in it goes, its target stays.
    match fs::symlink_metadata(dir) {
        Ok(meta) if meta.is_dir() => {
            if let Err(e) = fs::remove_dir_all(dir) {
                eprintln!(
                    "perch: could not remove scratch folder {}: {e}",
                    dir.display()
                );
            }
        }
        Ok(_) => {
            let _ = fs::remove_file(dir);
        }
        Err(_) => {}
    }
}

/// Bytes of the regular files below `dir`, links not followed.
pub fn used_bytes(dir: &Path) -> u64 {
    let mut seen = 0;
    walk(dir, 0, &mut seen, &mut |_, meta| {
        if meta.is_file() { meta.len() } else { 0 }
    })
}

/// Sum `visit` over the entries below `dir` (not `dir` itself).
fn walk(
    dir: &Path,
    depth: usize,
    seen: &mut usize,
    visit: &mut dyn FnMut(&Path, &fs::Metadata) -> u64,
) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0;
    for entry in entries.flatten() {
        *seen += 1;
        if *seen > MAX_ENTRIES {
            break;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        total += visit(&path, &meta);
        if meta.is_dir() && depth < MAX_DEPTH {
            total += walk(&path, depth + 1, seen, visit);
        }
    }
    total
}

/// When something in `dir` last changed.
fn newest(dir: &Path) -> SystemTime {
    let mut newest = fs::symlink_metadata(dir)
        .and_then(|m| m.modified())
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let mut seen = 0;
    walk(dir, 0, &mut seen, &mut |_, meta| {
        if let Ok(t) = meta.modified() {
            newest = newest.max(t);
        }
        0
    });
    newest
}

/// Remove the thread folders under `root` nothing changed in for `keep_days`
/// days, except those of `busy` threads. Returns how many went. 0 days keeps
/// everything.
pub fn sweep(root: &Path, keep_days: u32, now: SystemTime, busy: &HashSet<String>) -> usize {
    if keep_days == 0 {
        return 0;
    }
    let limit = DAY * keep_days;
    let Ok(entries) = fs::read_dir(root) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(id) = name.to_str() else { continue };
        if busy.contains(id) || thread_dir(root, id).is_none() {
            continue;
        }
        let path = entry.path();
        let age = now.duration_since(newest(&path)).unwrap_or_default();
        if age >= limit {
            remove_dir(&path);
            removed += 1;
        }
    }
    removed
}

/// One file of a scratch listing.
#[derive(Debug, PartialEq, Eq)]
pub struct Listed {
    /// Relative to the scratch folder, `/` separated: what the download takes.
    pub path: String,
    pub bytes: u64,
    pub modified_ms: u64,
}

/// The regular files below `dir`, newest first, at most `MAX_LISTED`. The
/// second value says there were more.
pub fn list(dir: &Path) -> (Vec<Listed>, bool) {
    let mut out = Vec::new();
    let mut seen = 0;
    walk(dir, 0, &mut seen, &mut |path, meta| {
        if meta.is_file()
            && let Ok(rel) = path.strip_prefix(dir)
            && let Some(rel) = rel.to_str()
            && !rel.chars().any(char::is_control)
        {
            out.push(Listed {
                path: rel.to_string(),
                bytes: meta.len(),
                modified_ms: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_millis() as u64),
            });
        }
        0
    });
    out.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then(a.path.cmp(&b.path)));
    let more = seen > MAX_ENTRIES || out.len() > MAX_LISTED;
    out.truncate(MAX_LISTED);
    (out, more)
}

/// The message for a full scratch area.
pub fn full_message(used: u64, max: u64) -> String {
    format!(
        "Scratch space is full ({} of {} MB used). Delete files from this thread's scratch \
         folder or raise [scratch] max_mb; perch refuses new scratch writes it handles itself \
         until then.",
        used.div_ceil(MIB),
        max / MIB
    )
}

impl Server {
    /// Set a thread's scratch folder and size limit before it starts.
    pub(super) fn scratch_for(&self, agent: &str) -> (Option<super::agent::Scratch>, u64) {
        let scratch = thread_dir(&self.scratch_root, agent).map(|dir| super::agent::Scratch {
            root: self.scratch_root.clone(),
            dir,
        });
        (scratch, self.cfg.scratch.max_mb.saturating_mul(MIB))
    }

    /// A thread's scratch folder as it really is, from its id alone: a thread
    /// restored after a restart has not been started (armed) yet, but its
    /// files are on disk and list, download and delete all the same.
    pub(super) fn scratch_real_dir(&self, agent: &str) -> Option<PathBuf> {
        let dir = thread_dir(&self.scratch_root, agent)?;
        real_dir(&self.scratch_root, &dir).ok()
    }

    pub(super) fn arm_scratch(&self, agent: &mut super::agent::AgentPane) {
        (agent.scratch, agent.scratch_max) = self.scratch_for(&agent.id);
    }

    /// Delete the scratch folders of the agents behind `panes` (all of them:
    /// the whole area), then make the open threads' folders again, so what
    /// they were told still holds.
    pub(super) fn scratch_purge(&mut self, panes: &[PaneId], all: bool) {
        if all {
            if let Ok(entries) = fs::read_dir(&self.scratch_root) {
                for entry in entries.flatten() {
                    remove_dir(&entry.path());
                }
            }
        } else {
            for pane in panes {
                if let Some(agent) = self.panes.get(pane).and_then(|p| p.agent.as_deref()) {
                    remove(&self.scratch_root, &agent.id);
                }
            }
        }
        for pane in panes {
            if let Some(agent) = self.panes.get(pane).and_then(|p| p.agent.as_deref())
                && let Some(scratch) = &agent.scratch
            {
                let _ = ensure(&scratch.root, &scratch.dir);
            }
        }
    }

    /// Delete one archived thread's scratch folder.
    pub(super) fn scratch_forget(&self, agent: &str) {
        remove(&self.scratch_root, agent);
    }

    /// The limits of every thread follow the config; now and then old folders
    /// go and a full area is said in the threads.
    pub(super) fn scratch_due(&mut self) {
        let max = self.cfg.scratch.max_mb.saturating_mul(MIB);
        for p in self.panes.values_mut() {
            if let Some(agent) = p.agent.as_deref_mut() {
                agent.scratch_max = max;
            }
        }
        if self
            .scratch_swept
            .is_some_and(|at| at.elapsed() < SWEEP_EVERY)
        {
            return;
        }
        self.scratch_swept = Some(Instant::now());
        self.scratch_sweep_now(SystemTime::now());
    }

    pub(super) fn scratch_sweep_now(&mut self, now: SystemTime) {
        let busy: HashSet<String> = self
            .panes
            .values()
            .filter_map(|p| p.agent.as_deref())
            .filter(|a| a.busy)
            .map(|a| a.id.clone())
            .collect();
        sweep(&self.scratch_root, self.cfg.scratch.keep_days, now, &busy);
        let max = self.cfg.scratch.max_mb.saturating_mul(MIB);
        let used = used_bytes(&self.scratch_root);
        let full = used >= max;
        if full && !self.scratch_full {
            let text = full_message(used, max);
            let panes: Vec<PaneId> = self
                .panes
                .iter()
                .filter(|(_, p)| {
                    p.agent
                        .as_deref()
                        .and_then(|a| a.scratch.as_ref())
                        .is_some_and(|s| used_bytes(&s.dir) > 0)
                })
                .map(|(id, _)| *id)
                .collect();
            for pane in panes {
                self.agent_emit(
                    pane,
                    vec![json!({"kind": "notice", "level": "warn", "text": text})],
                );
            }
        }
        self.scratch_full = full;
    }

    /// `scratch_list`: the files in a thread's scratch folder, for a client
    /// that shows them. Download them with `GET /files/<pane>?area=scratch&path=`.
    pub(super) fn scratch_list(&self, pane: PaneId) -> Value {
        let Some(agent) = self.panes.get(&pane).and_then(|p| p.agent.as_deref()) else {
            return json!({"ok": false, "error": format!("pane {pane} is not an agent pane")});
        };
        let max = self.cfg.scratch.max_mb.saturating_mul(MIB);
        let used = used_bytes(&self.scratch_root);
        let (files, more) = match self.scratch_real_dir(&agent.id) {
            Some(dir) => list(&dir),
            None => (Vec::new(), false),
        };
        json!({
            "ok": true,
            "files": files.iter().map(|f| json!({
                "path": f.path, "bytes": f.bytes, "modified_ms": f.modified_ms,
            })).collect::<Vec<_>>(),
            "more": more,
            "used_bytes": used,
            "max_bytes": max,
            "full": used >= max,
            "keep_days": self.cfg.scratch.keep_days,
        })
    }

    /// `scratch_delete`: remove one plain file from a thread's scratch
    /// folder. Confined like a download: the pane must be an agent pane with
    /// its own folder, the path stays below that folder, and links, folders
    /// and protected files are refused.
    pub(super) fn scratch_delete(&self, pane: PaneId, path: &str) -> Value {
        let Some(agent) = self.panes.get(&pane).and_then(|p| p.agent.as_deref()) else {
            return json!({"ok": false, "error": format!("pane {pane} is not an agent pane")});
        };
        let Some(dir) = self.scratch_real_dir(&agent.id) else {
            return json!({"ok": false, "error": "this thread has no scratch folder"});
        };
        match super::files::Guard::for_scratch().delete_file(&dir, path) {
            Ok(()) => json!({"ok": true, "used_bytes": used_bytes(&self.scratch_root)}),
            Err(refusal) => json!({"ok": false, "error": refusal.message}),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::agent_panes::tests::scratch as test_dir;

    #[test]
    fn only_a_plain_id_names_a_thread_folder() {
        let root = Path::new("/state/scratch/default");
        assert_eq!(thread_dir(root, "a1B2c3"), Some(root.join("a1B2c3")));
        for bad in [
            "",
            "..",
            "a/b",
            "../x",
            ".hidden",
            "a b",
            "a\0b",
            &"a".repeat(65),
        ] {
            assert_eq!(thread_dir(root, bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_environment_name_stays_one_path_component() {
        let state = Path::new("/s");
        assert_eq!(root_for(state, "default"), Path::new("/s/scratch/default"));
        assert_eq!(root_for(state, "../x"), Path::new("/s/scratch/___x"));
        assert_eq!(root_for(state, ""), Path::new("/s/scratch/default"));
    }

    #[test]
    fn a_folder_is_private_and_a_link_is_never_used() {
        let base = test_dir("scratch-private");
        let root = base.join("scratch/test");
        let dir = root.join("abc");
        ensure(&root, &dir).unwrap();
        for d in [&root, &dir] {
            assert_eq!(fs::metadata(d).unwrap().mode() & 0o777, 0o700);
        }
        assert_eq!(real_dir(&root, &dir).unwrap(), dir.canonicalize().unwrap());

        // The folder swapped for a link to somewhere else.
        let elsewhere = base.join("elsewhere");
        fs::create_dir(&elsewhere).unwrap();
        fs::remove_dir(&dir).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &dir).unwrap();
        assert!(ensure(&root, &dir).is_err());
        assert!(real_dir(&root, &dir).is_err());
        // Not a thread folder of this daemon at all.
        assert!(ensure(&root, &root.join("a/b")).is_err());
        assert!(real_dir(&root, &base).is_err());
    }

    #[test]
    fn old_folders_go_and_busy_or_fresh_ones_stay() {
        let base = test_dir("scratch-sweep");
        let root = base.join("scratch/test");
        let old = root.join("old");
        let fresh = root.join("fresh");
        let busy = root.join("busy");
        for d in [&old, &fresh, &busy] {
            ensure(&root, d).unwrap();
            fs::write(d.join("f.txt"), "x").unwrap();
        }
        let later = SystemTime::now() + DAY * 31;
        let keep: HashSet<String> = ["busy".to_string()].into();
        assert_eq!(sweep(&root, 0, later, &keep), 0, "0 days keeps everything");
        assert_eq!(sweep(&root, 30, SystemTime::now(), &keep), 0);
        // Thirty-one days on, both idle folders go, the working one stays.
        assert_eq!(sweep(&root, 30, later, &keep), 2);
        assert!(!old.exists() && !fresh.exists());
        assert!(busy.exists(), "a working thread's folder stays");
    }

    #[test]
    fn size_and_listing_count_files_and_never_follow_links() {
        let base = test_dir("scratch-size");
        let root = base.join("scratch/test");
        let dir = root.join("abc");
        ensure(&root, &dir).unwrap();
        fs::create_dir(dir.join("sub")).unwrap();
        fs::write(dir.join("a.txt"), vec![0u8; 100]).unwrap();
        fs::write(dir.join("sub/b.txt"), vec![0u8; 50]).unwrap();
        let big = base.join("big");
        fs::write(&big, vec![0u8; 10_000]).unwrap();
        std::os::unix::fs::symlink(&big, dir.join("link")).unwrap();
        assert_eq!(used_bytes(&dir), 150);
        let (files, more) = list(&dir);
        assert!(!more);
        let mut names: Vec<_> = files.iter().map(|f| f.path.as_str()).collect();
        names.sort_unstable();
        assert_eq!(names, ["a.txt", "sub/b.txt"]);
    }
}
