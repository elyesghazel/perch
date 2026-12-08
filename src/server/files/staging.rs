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
/// How long an unsent file waits before it is dropped.
const KEEP: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 60 * 60 });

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

    /// Move the files into `<folder>/.perch-uploads/<agent>/`, as an upload
    /// there with a new name on a clash. Each id is used up, placed or not.
    pub fn place(
        &self,
        device: Option<&str>,
        ids: &[String],
        folder: &Path,
        agent: &str,
    ) -> Result<Vec<Placed>, String> {
        self.check(device, ids)?;
        let taken: Vec<(String, Staged)> = {
            let mut entries = self.entries();
            ids.iter()
                .filter_map(|id| entries.remove_entry(id))
                .collect()
        };
        let dir = self.open_dir().map_err(|r| r.message)?;
        let mut placed = Vec::new();
        let mut failed = None;
        for (id, staged) in taken {
            let name = CString::new(id).map_err(|_| "bad id".to_string())?;
            let result = self.place_one(&dir, &name, &staged, folder, agent);
            unlink_at(&dir, &name);
            match result {
                Ok(one) => placed.push(one),
                Err(refusal) => failed = failed.or(Some(refusal.message)),
            }
        }
        match failed {
            Some(why) => Err(why),
            None => Ok(placed),
        }
    }

    fn place_one(
        &self,
        dir: &File,
        id: &CStr,
        staged: &Staged,
        folder: &Path,
        agent: &str,
    ) -> Checked<Placed> {
        let file = open_at(Some(dir), id, libc::O_RDONLY, 0)
            .map_err(|e| Refusal::io("open a file for the new task", &e))?;
        let mut data = Vec::new();
        file.take(MAX_BYTES + 1)
            .read_to_end(&mut data)
            .map_err(|e| Refusal::io("read a file for the new task", &e))?;
        if data.len() as u64 != staged.bytes {
            return Err(Refusal::new(500, "a file for the new task changed"));
        }
        let mut upload =
            self.guard
                .upload(folder, agent, &staged.name, Dest::Uploads, Exists::Rename)?;
        upload
            .file
            .write_all(&data)
            .map_err(|e| Refusal::io("write the file", &e))?;
        let path = upload.finish()?;
        let inline = staged.image.is_some() && staged.bytes <= MAX_INLINE;
        Ok(Placed {
            path,
            image: staged.image,
            data: inline.then_some(data),
        })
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
