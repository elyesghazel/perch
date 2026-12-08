//! Files for a task that has no agent yet (#181): `PUT /files/new?name=`
//! keeps one in a private folder of the daemon and answers with an id, and
//! `new_agent` names those ids. Only then, once the agent and its folder
//! exist, are the files placed in its uploads folder under the same rules as
//! any upload. `DELETE /files/new?id=` drops one the person removed.
//!
//! An id is only good for the device that uploaded it, and files nobody
//! sends are dropped after a while.

use super::*;

/// The request target a staged upload uses in place of a pane id.
pub(super) const TARGET: &str = "new";
/// The largest file a new task takes. Screenshots and photos fit easily.
pub const MAX_BYTES: u64 = 20 * 1024 * 1024;
/// Files one device may have waiting at once; also the most one task takes.
pub const MAX_FILES: usize = 10;
/// The largest image that goes to the model inline, as base64 (Claude and
/// ACP): the Anthropic API takes up to 5 MiB of base64. A larger one still
/// reaches the agent as a file path.
pub const MAX_INLINE: u64 = 5 * 1024 * 1024 / 4 * 3;
/// All inline images of one prompt together, about 20 MB of base64: well under
/// a request the API takes, and a size a transcript can carry. Images past it
/// reach the agent as file paths.
pub const MAX_INLINE_TOTAL: u64 = 20 * 1000 * 1000 / 4 * 3;
/// Everything waiting from all devices together: the folder is often on a
/// tmpfs, so memory.
pub const MAX_STAGED: u64 = 100 * 1024 * 1024;
/// How often files nobody sent are looked for, besides on every new upload.
pub const SWEEP_EVERY: Duration = Duration::from_secs(5 * 60);
/// How long an unsent file waits before it is dropped.
const KEEP: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 60 * 60 });

#[derive(Clone)]
struct Staged {
    device: Option<String>,
    name: String,
    bytes: u64,
    image: Option<&'static str>,
    at: Instant,
    /// The whole body arrived; until then the id can't be sent.
    done: bool,
}

/// What a sent file became in the agent's uploads folder.
#[derive(Debug)]
pub struct Placed {
    pub path: PathBuf,
    /// The image type its bytes show; never SVG or anything that runs.
    pub image: Option<&'static str>,
    /// The bytes of an image small enough to go to the model inline, read
    /// from perch's own copy, not from the agent's folder.
    pub data: Option<Vec<u8>>,
}

pub struct Staging {
    dir: PathBuf,
    guard: Guard,
    entries: Mutex<HashMap<String, Staged>>,
}

impl Staging {
    pub fn new(dir: PathBuf) -> Self {
        Self::with_guard(dir, Guard::system())
    }

    /// Drop what an earlier run left: nobody holds those ids any more.
    pub fn cleared(self) -> Self {
        let _ = fs::remove_dir_all(&self.dir);
        self
    }

    pub(super) fn with_guard(dir: PathBuf, guard: Guard) -> Self {
        Self {
            dir,
            guard,
            entries: Mutex::new(HashMap::new()),
        }
    }

    fn entries(&self) -> MutexGuard<'_, HashMap<String, Staged>> {
        self.entries.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The private folder, made on first use. One that someone else made or
    /// can write to is refused.
    fn open_dir(&self) -> Checked<File> {
        if let Some(parent) = self.dir.parent() {
            fs::create_dir_all(parent).map_err(|e| Refusal::io("create the state folder", &e))?;
        }
        let path = c_name(self.dir.as_os_str())?;
        // SAFETY: `path` is NUL-terminated.
        if unsafe { libc::mkdir(path.as_ptr(), 0o700) } != 0 {
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::AlreadyExists {
                return Err(Refusal::io("create the folder for new tasks", &error));
            }
        }
        let dir = open_at(None, &path, libc::O_RDONLY | libc::O_DIRECTORY, 0)
            .map_err(|_| Refusal::new(500, "the folder for new tasks is not a plain folder"))?;
        let meta = dir
            .metadata()
            .map_err(|e| Refusal::io("look at the folder for new tasks", &e))?;
        if meta.uid() != euid() || meta.mode() & 0o077 != 0 {
            return Err(Refusal::new(
                500,
                "the folder for new tasks belongs to or is open to someone else",
            ));
        }
        Ok(dir)
    }

    /// Drop finished files nobody sent in time, from a timer: an idle daemon
    /// would otherwise keep them until the next upload.
    pub fn sweep_now(&self) {
        if self.entries().is_empty() {
            return;
        }
        if let Ok(dir) = self.open_dir() {
            Self::sweep(&mut self.entries(), &dir);
        }
    }

    /// Drop finished files nobody sent in time.
    fn sweep(entries: &mut HashMap<String, Staged>, dir: &File) {
        entries.retain(|id, staged| {
            let keep = !staged.done || staged.at.elapsed() < KEEP;
            if !keep && let Ok(name) = CString::new(id.as_str()) {
                unlink_at(dir, &name);
            }
            keep
        });
    }

    /// Start taking a file for `device`.
    pub fn begin(
        self: &Arc<Self>,
        device: Option<String>,
        name: &str,
        length: u64,
    ) -> Checked<StagedUpload> {
        if length > MAX_BYTES {
            return Err(Refusal::new(
                413,
                format!("a file for a new task can be {} at most", size(MAX_BYTES)),
            ));
        }
        let dir = self.open_dir()?;
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|_| Refusal::new(500, "no random bytes"))?;
        let id: String = random.iter().map(|b| format!("{b:02x}")).collect();
        let mut entries = self.entries();
        Self::sweep(&mut entries, &dir);
        if entries.values().filter(|s| s.device == device).count() >= MAX_FILES {
            return Err(Refusal::new(
                429,
                format!("a new task takes {MAX_FILES} files at most: send it or remove some"),
            ));
        }
        let waiting: u64 = entries.values().map(|s| s.bytes).sum();
        if waiting.saturating_add(length) > MAX_STAGED {
            return Err(Refusal::new(
                507,
                "too many files are waiting for new tasks: send or remove some",
            ));
        }
        let file = open_at(
            Some(&dir),
            &c_name(OsStr::new(&id))?,
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
            0o600,
        )
        .map_err(|e| Refusal::io("create the file", &e))?;
        entries.insert(
            id.clone(),
            Staged {
                device,
                name: name.to_owned(),
                bytes: length,
                image: None,
                at: Instant::now(),
                done: false,
            },
        );
        Ok(StagedUpload {
            staging: Arc::clone(self),
            dir,
            id,
            file,
            done: false,
        })
    }

    /// Forget a file `device` uploaded. Whether there was one.
    pub fn discard(&self, device: Option<&str>, id: &str) -> bool {
        let mut entries = self.entries();
        let theirs = entries
            .get(id)
            .is_some_and(|s| s.done && s.device.as_deref() == device);
        if theirs {
            entries.remove(id);
            if let (Ok(dir), Ok(name)) = (self.open_dir(), CString::new(id)) {
                unlink_at(&dir, &name);
            }
        }
        theirs
    }

    /// Whether `device` can send these ids, before an agent is started.
    pub fn check(&self, device: Option<&str>, ids: &[String]) -> Result<(), String> {
        if ids.len() > MAX_FILES {
            return Err(format!("a new task takes {MAX_FILES} files at most"));
        }
        let entries = self.entries();
        for (i, id) in ids.iter().enumerate() {
            if ids[..i].contains(id) {
                return Err("a file is attached twice".into());
            }
            match entries.get(id) {
                Some(s) if s.device.as_deref() == device && s.done => {}
                Some(s) if s.device.as_deref() == device => {
                    return Err("a file is still uploading".into());
                }
                _ => return Err("an attached file is gone: attach it again".into()),
            }
        }
        Ok(())
    }

    /// Whether files can go to an agent in `folder` at all (not `/`, not the
    /// home folder, not a protected or shared place).
    pub fn check_folder(&self, folder: &Path) -> Result<(), String> {
        self.guard
            .root(folder)
            .map(|_| ())
            .map_err(|refusal| refusal.message)
    }

    /// Copy the files into `<folder>/.perch-uploads/<agent>/`, as an upload
    /// there with a new name on a clash. All or nothing: the ids are used up
    /// only once every file is in place; otherwise the copies made so far are
    /// removed and the ids stay good for another try.
    pub fn place(
        &self,
        device: Option<&str>,
        ids: &[String],
        folder: &Path,
        agent: &str,
    ) -> Result<Vec<Placed>, String> {
        self.check(device, ids)?;
        let wanted: Vec<Staged> = {
            let entries = self.entries();
            ids.iter()
                .filter_map(|id| entries.get(id).cloned())
                .collect()
        };
        if wanted.len() != ids.len() {
            return Err("an attached file is gone: attach it again".into());
        }
        let dir = self.open_dir().map_err(|r| r.message)?;
        // Every file is written to a temporary name before any gets its own,
        // so most failures leave nothing behind (an unfinished upload removes
        // itself).
        let mut inline_left = MAX_INLINE_TOTAL;
        let mut pending = Vec::new();
        for (id, staged) in ids.iter().zip(&wanted) {
            let name = CString::new(id.as_str()).map_err(|_| "bad id".to_string())?;
            let (upload, data) = self
                .copy_one(&dir, &name, staged, folder, agent, &mut inline_left)
                .map_err(|r| r.message)?;
            pending.push((upload, staged.image, data));
        }
        let mut placed: Vec<(Placed, File)> = Vec::new();
        for (upload, image, data) in pending {
            let finished = upload
                .dir
                .try_clone()
                .map_err(|e| Refusal::io("open the uploads folder", &e))
                .and_then(|at| upload.finish().map(|path| (path, at)));
            match finished {
                Ok((path, at)) => placed.push((Placed { path, image, data }, at)),
                Err(refusal) => {
                    for (done, at) in &placed {
                        if let Some(name) = done.path.file_name()
                            && let Ok(name) = c_name(name)
                        {
                            unlink_at(at, &name);
                        }
                    }
                    return Err(refusal.message);
                }
            }
        }
        let mut entries = self.entries();
        for id in ids {
            entries.remove(id);
            if let Ok(name) = CString::new(id.as_str()) {
                unlink_at(&dir, &name);
            }
        }
        Ok(placed.into_iter().map(|(p, _)| p).collect())
    }

    /// One staged file written under a temporary name in the uploads folder,
    /// and its bytes if it goes to the model inline.
    fn copy_one(
        &self,
        dir: &File,
        id: &CStr,
        staged: &Staged,
        folder: &Path,
        agent: &str,
        inline_left: &mut u64,
    ) -> Checked<(Upload, Option<Vec<u8>>)> {
        let mut file = open_at(Some(dir), id, libc::O_RDONLY, 0)
            .map_err(|e| Refusal::io("open a file for the new task", &e))?;
        let inline =
            staged.image.is_some() && staged.bytes <= MAX_INLINE && staged.bytes <= *inline_left;
        let mut upload =
            self.guard
                .upload(folder, agent, &staged.name, Dest::Uploads, Exists::Rename)?;
        let changed = || Refusal::new(500, "a file for the new task changed");
        let data = if inline {
            let mut data = Vec::new();
            (&mut file)
                .take(MAX_INLINE + 1)
                .read_to_end(&mut data)
                .map_err(|e| Refusal::io("read a file for the new task", &e))?;
            if data.len() as u64 != staged.bytes {
                return Err(changed());
            }
            upload
                .file
                .write_all(&data)
                .map_err(|e| Refusal::io("write the file", &e))?;
            *inline_left -= staged.bytes;
            Some(data)
        } else {
            let copied = io::copy(&mut (&mut file).take(MAX_BYTES + 1), &mut upload.file)
                .map_err(|e| Refusal::io("write the file", &e))?;
            if copied != staged.bytes {
                return Err(changed());
            }
            None
        };
        Ok((upload, data))
    }
}

/// A staged upload in progress. Dropping it unfinished removes the file.
pub struct StagedUpload {
    staging: Arc<Staging>,
    dir: File,
    id: String,
    pub file: File,
    done: bool,
}

impl StagedUpload {
    /// The id and the image type the bytes show, if any.
    pub fn finish(mut self) -> Checked<(String, Option<&'static str>)> {
        self.file
            .sync_all()
            .map_err(|e| Refusal::io("write the file", &e))?;
        let name = c_name(OsStr::new(&self.id))?;
        let mut head = [0u8; 16];
        let mut read = open_at(Some(&self.dir), &name, libc::O_RDONLY, 0)
            .map_err(|e| Refusal::io("read the file", &e))?;
        let n = read.read(&mut head).unwrap_or(0);
        let image = image_type(&head[..n]);
        let mut entries = self.staging.entries();
        let staged = entries
            .get_mut(&self.id)
            .ok_or_else(|| Refusal::new(500, "the file was dropped"))?;
        staged.done = true;
        staged.image = image;
        staged.at = Instant::now();
        drop(entries);
        self.done = true;
        Ok((self.id.clone(), image))
    }
}

impl Drop for StagedUpload {
    fn drop(&mut self) {
        if !self.done {
            self.staging.entries().remove(&self.id);
            if let Ok(name) = CString::new(self.id.as_str()) {
                unlink_at(&self.dir, &name);
            }
        }
    }
}

/// The image type a file's first bytes show. Only raster formats every
/// provider takes; SVG is text that can carry script, so it never counts.
pub fn image_type(head: &[u8]) -> Option<&'static str> {
    if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if head.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if head.len() >= 12 && head.starts_with(b"RIFF") && &head[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n0000rest of an image";

    struct Scratch {
        _dir: tempfile::TempDir,
        base: PathBuf,
        staging: Arc<Staging>,
    }

    fn scratch() -> Scratch {
        let dir = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(dir.path()).unwrap();
        fs::create_dir_all(base.join("agent")).unwrap();
        fs::create_dir_all(base.join("home")).unwrap();
        let guard = Guard::new(Some(base.join("home")), vec![base.join("state")]);
        let staging = Arc::new(Staging::with_guard(base.join("state/staged"), guard).cleared());
        Scratch {
            _dir: dir,
            base,
            staging,
        }
    }

    fn stage(s: &Scratch, device: Option<&str>, name: &str, body: &[u8]) -> Checked<String> {
        let mut up = s
            .staging
            .begin(device.map(String::from), name, body.len() as u64)?;
        up.file.write_all(body).unwrap();
        Ok(up.finish()?.0)
    }

    #[test]
    fn image_types_come_from_the_bytes() {
        assert_eq!(image_type(PNG), Some("image/png"));
        assert_eq!(image_type(&[0xff, 0xd8, 0xff, 0xe0]), Some("image/jpeg"));
        assert_eq!(image_type(b"GIF89a..."), Some("image/gif"));
        assert_eq!(image_type(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(
            image_type(b"<svg xmlns=\"http://www.w3.org/2000/svg\">"),
            None
        );
        assert_eq!(image_type(b"<?xml version=\"1.0\"?><svg"), None);
        assert_eq!(image_type(b""), None);
    }

    #[test]
    fn a_staged_file_is_private_and_lands_in_the_uploads_folder() {
        let s = scratch();
        let id = stage(&s, Some("phone"), "shot.png", PNG).unwrap();
        let dir = s.base.join("state/staged");
        assert_eq!(fs::metadata(&dir).unwrap().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(dir.join(&id)).unwrap().mode() & 0o777, 0o600);

        let placed = s
            .staging
            .place(
                Some("phone"),
                std::slice::from_ref(&id),
                &s.base.join("agent"),
                "abc123",
            )
            .unwrap();
        assert_eq!(placed.len(), 1);
        assert_eq!(
            placed[0].path,
            s.base.join("agent/.perch-uploads/abc123/shot.png")
        );
        assert_eq!(placed[0].image, Some("image/png"));
        assert_eq!(placed[0].data.as_deref(), Some(PNG));
        assert_eq!(fs::read(&placed[0].path).unwrap(), PNG);
        assert!(!dir.join(&id).exists(), "used up");
        assert!(s.staging.check(Some("phone"), &[id]).is_err());
    }

    #[test]
    fn an_id_is_only_good_for_its_own_device() {
        let s = scratch();
        let id = stage(&s, Some("phone"), "shot.png", PNG).unwrap();
        let ids = [id.clone()];
        assert!(s.staging.check(Some("laptop"), &ids).is_err());
        assert!(s.staging.check(None, &ids).is_err());
        assert!(!s.staging.discard(Some("laptop"), &id));
        assert!(
            s.staging
                .place(Some("laptop"), &ids, &s.base.join("agent"), "abc123")
                .is_err()
        );
        assert!(s.staging.check(Some("phone"), &ids).is_ok(), "still there");
        assert!(s.staging.discard(Some("phone"), &id));
        assert!(s.staging.check(Some("phone"), &ids).is_err());
    }

    #[test]
    fn svg_and_other_files_go_as_files_not_images() {
        let s = scratch();
        let svg = stage(&s, None, "x.svg", b"<svg onload=\"alert(1)\"/>").unwrap();
        let fake = stage(&s, None, "fake.png", b"not a png at all").unwrap();
        let placed = s
            .staging
            .place(None, &[svg, fake], &s.base.join("agent"), "abc123")
            .unwrap();
        assert!(placed.iter().all(|p| p.image.is_none() && p.data.is_none()));
    }

    #[test]
    fn a_failed_placement_leaves_nothing_and_keeps_the_ids() {
        let s = scratch();
        let one = stage(&s, None, "one.png", PNG).unwrap();
        let two = stage(&s, None, "two.txt", b"twelve bytes").unwrap();
        let three = stage(&s, None, "three.txt", b"more").unwrap();
        // The second file changes under perch: placing it fails.
        fs::write(s.base.join("state/staged").join(&two), b"short").unwrap();
        let ids = [one, two.clone(), three];
        let err = s
            .staging
            .place(None, &ids, &s.base.join("agent"), "abc123")
            .unwrap_err();
        assert!(err.contains("changed"), "{err}");
        let left: Vec<_> = fs::read_dir(s.base.join("agent/.perch-uploads/abc123"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert!(left.is_empty(), "no copies or partial files: {left:?}");
        assert!(s.staging.check(None, &ids).is_ok(), "the ids still work");
        // Put right, the same ids go through.
        fs::write(s.base.join("state/staged").join(&two), b"twelve bytes").unwrap();
        let placed = s
            .staging
            .place(None, &ids, &s.base.join("agent"), "abc123")
            .unwrap();
        assert_eq!(placed.len(), 3);
        assert!(s.staging.check(None, &ids).is_err(), "used up");
    }

    #[test]
    fn inline_images_stop_at_the_total() {
        let s = scratch();
        let mut big = PNG.to_vec();
        big.resize(MAX_INLINE as usize, 0);
        let fits = (MAX_INLINE_TOTAL / MAX_INLINE) as usize;
        let ids: Vec<String> = (0..=fits)
            .map(|i| stage(&s, None, &format!("{i}.png"), &big).unwrap())
            .collect();
        let placed = s
            .staging
            .place(None, &ids, &s.base.join("agent"), "abc123")
            .unwrap();
        let inline = placed.iter().filter(|p| p.data.is_some()).count();
        assert_eq!(inline, fits);
        assert!(
            placed[fits].data.is_none(),
            "the one past the total goes as a path"
        );
        assert!(placed.iter().all(|p| p.image == Some("image/png")));
    }

    #[test]
    fn all_waiting_files_together_are_capped_and_old_ones_swept() {
        let s = scratch();
        let mut big = PNG.to_vec();
        big.resize(MAX_BYTES as usize, 0);
        let per_device = (MAX_STAGED / MAX_BYTES) as usize;
        for i in 0..per_device {
            stage(&s, Some(&format!("d{i}")), "big.png", &big).unwrap();
        }
        assert_eq!(
            stage(&s, Some("late"), "big.png", &big).unwrap_err().status,
            507
        );
        std::thread::sleep(KEEP + Duration::from_millis(100));
        s.staging.sweep_now();
        assert!(s.staging.entries().is_empty());
        assert_eq!(
            fs::read_dir(s.base.join("state/staged")).unwrap().count(),
            0
        );
        stage(&s, Some("late"), "big.png", &big).unwrap();
    }

    #[test]
    fn limits_hold() {
        let s = scratch();
        let big = s.staging.begin(None, "big.png", MAX_BYTES + 1);
        assert_eq!(big.err().unwrap().status, 413);
        for i in 0..MAX_FILES {
            stage(&s, None, &format!("{i}.png"), PNG).unwrap();
        }
        assert_eq!(
            stage(&s, None, "one-more.png", PNG).unwrap_err().status,
            429
        );
        // Another device has its own count.
        stage(&s, Some("phone"), "shot.png", PNG).unwrap();
        let many: Vec<String> = (0..=MAX_FILES).map(|i| i.to_string()).collect();
        assert!(s.staging.check(None, &many).is_err());
    }

    #[test]
    fn an_unfinished_upload_leaves_nothing() {
        let s = scratch();
        let up = s.staging.begin(None, "shot.png", 10).unwrap();
        let id = up.id.clone();
        assert!(
            s.staging.check(None, std::slice::from_ref(&id)).is_err(),
            "not sendable yet"
        );
        drop(up);
        assert!(!s.base.join("state/staged").join(&id).exists());
        assert!(s.staging.entries().is_empty());
    }

    #[test]
    fn no_files_for_an_agent_in_home() {
        let s = scratch();
        assert!(s.staging.check_folder(&s.base.join("home")).is_err());
        assert!(s.staging.check_folder(&s.base.join("agent")).is_ok());
    }
}
