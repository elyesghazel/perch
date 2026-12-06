//! Slash commands for the start screen (#122): there is no agent yet to ask.
//! An agent already running the same preset in the same folder has the
//! provider's own list; otherwise the commands and skills on disk are read:
//! the user's, and the folder's only when it is trusted (an untrusted one
//! starts its agent without them).
//!
//! The folder is writable by agents: inside it no symlink is followed, only
//! regular files are read, a bounded head of each, and every name and text
//! goes through the same filters as an agent's own report.

use std::fs::File;
use std::io::Read;
use std::os::fd::{AsFd, OwnedFd};
#[cfg(test)]
use std::path::Path;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use rustix::fs::{CWD, Dir, FileType, Mode, OFlags, fstat, openat};
use serde_json::{Value, json};

use super::agent::commands::{self, MAX_COMMANDS, SlashCommand};
use super::mcp_servers::skill_ok;
use super::state::Server;

/// Most folder entries one listing looks at.
const MAX_ENTRIES: usize = 2_000;
/// How much of a file is read for its description.
const HEAD: u64 = 8 * 1024;
const BUDGET: Duration = Duration::from_millis(300);
/// Claude Code commands that make sense as a first message.
const BUILT_IN: &[(&str, &str)] = &[
    ("init", "Write a CLAUDE.md for this folder"),
    ("review", "Review a pull request"),
    (
        "security-review",
        "Review the pending changes for security problems",
    ),
];

pub(super) enum Found {
    /// Answered from what the daemon already knows.
    Known(Vec<SlashCommand>),
    /// Needs the disk: run off the daemon's loop.
    Scan(Scan),
}

pub(super) struct Scan {
    /// The preset's Claude config folder.
    user: Option<PathBuf>,
    /// The picked folder, when it is trusted.
    project: Option<PathBuf>,
    hidden: Vec<String>,
}

impl Server {
    /// `folder_commands`: only Claude agents offer slash commands.
    pub(super) fn folder_commands(
        &mut self,
        provider: &str,
        cwd: Option<PathBuf>,
    ) -> Result<Found, String> {
        if cwd.as_ref().is_some_and(|c| !c.is_absolute()) {
            return Err("cwd must be absolute".into());
        }
        if provider != "claude" {
            return Ok(Found::Known(Vec::new()));
        }
        let (preset, spec) = self.resolve_agent(Some(provider.into()), None, cwd.clone(), None)?;
        if cwd.is_some() {
            let running = self
                .panes
                .iter()
                .filter_map(|(id, p)| Some((*id, p.agent.as_ref()?)))
                .filter(|(_, a)| {
                    a.profile.is_none()
                        && a.preset == preset
                        && a.spec.provider == provider
                        && a.spec.cwd == cwd
                        && !a.commands.is_empty()
                })
                .max_by_key(|(id, _)| *id);
            if let Some((_, agent)) = running {
                let commands = agent
                    .commands
                    .iter()
                    .filter(|c| !self.skill_hidden(&c.name))
                    .cloned()
                    .collect();
                return Ok(Found::Known(commands));
            }
        }
        let var = "CLAUDE_CONFIG_DIR";
        let user = spec
            .env
            .iter()
            .find(|(key, _)| key.as_str() == var)
            .map(|(_, value)| PathBuf::from(value))
            .or_else(|| std::env::var_os(var).map(PathBuf::from))
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".claude")))
            .filter(|dir| dir.is_absolute());
        self.trust.reload();
        let project = cwd.and_then(|dir| {
            // The resolved folder is the one the trust list names.
            let dir = std::fs::canonicalize(dir).ok()?;
            self.trust.contains(&dir).then_some(dir)
        });
        Ok(Found::Scan(Scan {
            user,
            project,
            hidden: self.cfg.skills.hidden.clone(),
        }))
    }
}

impl Scan {
    pub(super) fn run(self) -> Vec<SlashCommand> {
        let deadline = Instant::now() + BUDGET;
        let mut list = Vec::new();
        // The user's own folder may hold links (dotfiles).
        if let Some(user) = &self.user
            && let Some(root) = open_dir(CWD, user.as_path(), true)
        {
            read_into(&mut list, &root, true, deadline);
        }
        if let Some(project) = &self.project
            && let Some(root) = open_dir(CWD, project.as_path(), false)
            && let Some(root) = open_dir(&root, ".claude", false)
        {
            read_into(&mut list, &root, false, deadline);
        }
        list.sort_by(|a, b| a.name.cmp(&b.name));
        for (name, description) in BUILT_IN {
            commands::push(
                &mut list,
                SlashCommand {
                    name: (*name).into(),
                    description: (*description).into(),
                    hint: String::new(),
                },
            );
        }
        list.retain(|c| !self.hidden.contains(&c.name));
        list
    }
}

/// Add `commands/<name>.md` and `skills/<name>/SKILL.md` under `root`.
fn read_into(list: &mut Vec<SlashCommand>, root: &OwnedFd, follow: bool, deadline: Instant) {
    if let Some(dir) = open_dir(root, "commands", follow) {
        for file in names(&dir, deadline) {
            if let Some(name) = file.strip_suffix(".md") {
                add(list, name, &dir, &file, follow);
            }
        }
    }
    if let Some(dir) = open_dir(root, "skills", follow) {
        for name in names(&dir, deadline) {
            if skill_ok(&name)
                && let Some(skill) = open_dir(&dir, name.as_str(), follow)
            {
                add(list, &name, &skill, "SKILL.md", follow);
            }
        }
    }
}

fn flags(follow: bool) -> OFlags {
    let base = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK;
    if follow {
        base
    } else {
        base | OFlags::NOFOLLOW
    }
}

fn open_dir(at: impl AsFd, name: impl rustix::path::Arg, follow: bool) -> Option<OwnedFd> {
    openat(at, name, flags(follow) | OFlags::DIRECTORY, Mode::empty()).ok()
}

/// The entry names in `dir`, sorted, as far as the bounds go.
fn names(dir: &OwnedFd, deadline: Instant) -> Vec<String> {
    let Ok(entries) = Dir::read_from(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .take(MAX_ENTRIES)
        .take_while(|_| Instant::now() < deadline)
        .map_while(Result::ok)
        .filter_map(|e| e.file_name().to_str().ok().map(str::to_owned))
        .filter(|n| !n.starts_with('.'))
        .collect();
    names.sort();
    names
}

/// Add command `name`, described by the frontmatter of `file` in `dir`. A
/// missing or irregular file adds nothing.
fn add(list: &mut Vec<SlashCommand>, name: &str, dir: &OwnedFd, file: &str, follow: bool) {
    if list.len() >= MAX_COMMANDS {
        return;
    }
    let Some(name) = commands::name_of(&json!(name)) else {
        return;
    };
    // Non-blocking, so a pipe put in the file's place can't stall the open.
    let Ok(fd) = openat(dir, file, flags(follow), Mode::empty()) else {
        return;
    };
    if !fstat(&fd).is_ok_and(|st| FileType::from_raw_mode(st.st_mode) == FileType::RegularFile) {
        return;
    }
    let mut head = Vec::new();
    if File::from(fd).take(HEAD).read_to_end(&mut head).is_err() {
        return;
    }
    let head = String::from_utf8_lossy(&head);
    let field = |key: &str| -> String {
        frontmatter(&head, key).map_or_else(String::new, |v| {
            let max = if key == "description" {
                commands::MAX_DESCRIPTION
            } else {
                commands::MAX_HINT
            };
            commands::text(&Value::String(v), max)
        })
    };
    commands::push(
        list,
        SlashCommand {
            name,
            description: field("description"),
            hint: field("argument-hint"),
        },
    );
}

/// The one-line value of `key` in a leading `---` block.
fn frontmatter(head: &str, key: &str) -> Option<String> {
    let mut lines = head.lines();
    if lines.next()?.trim_end() != "---" {
        return None;
    }
    lines
        .take_while(|line| line.trim_end() != "---")
        .find_map(|line| line.strip_prefix(key)?.strip_prefix(':'))
        .map(|value| value.trim().trim_matches(['"', '\'']).to_owned())
        .filter(|value| !value.is_empty() && !matches!(value.as_str(), "|" | ">" | ">-" | "|-"))
}

/// For tests: what a scan of these folders lists.
#[cfg(test)]
fn scan(user: Option<&Path>, project: Option<&Path>) -> Vec<SlashCommand> {
    Scan {
        user: user.map(Path::to_path_buf),
        project: project.map(Path::to_path_buf),
        hidden: Vec::new(),
    }
    .run()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::symlink;

    fn write(path: PathBuf, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn named<'a>(list: &'a [SlashCommand], name: &str) -> Option<&'a SlashCommand> {
        list.iter().find(|c| c.name == name)
    }

    #[test]
    fn user_and_project_commands_and_skills_are_listed() {
        let dir = tempfile::tempdir().unwrap();
        let user = dir.path().join("user");
        let project = dir.path().join("project");
        write(
            user.join("commands/deploy.md"),
            "---\ndescription: \"Ship\u{1b}[31m it\"\nargument-hint: <env>\n---\nbody",
        );
        write(user.join("commands/not a name.md"), "x");
        write(user.join("commands/notes.txt"), "x");
        write(
            user.join("skills/tidy/SKILL.md"),
            "---\ndescription: Tidy up\n---\n",
        );
        fs::create_dir_all(user.join("skills/empty")).unwrap();
        write(project.join(".claude/commands/seed.md"), "no frontmatter");
        // The user's folder may link elsewhere.
        write(dir.path().join("dotfiles/linked.md"), "x");
        symlink(
            dir.path().join("dotfiles/linked.md"),
            user.join("commands/linked.md"),
        )
        .unwrap();

        let list = scan(Some(&user), Some(&project));
        let names: Vec<_> = list.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "deploy",
                "linked",
                "seed",
                "tidy",
                "init",
                "review",
                "security-review"
            ]
        );
        let deploy = named(&list, "deploy").unwrap();
        assert!(deploy.description.starts_with("Ship"));
        assert!(!deploy.description.contains('\u{1b}'));
        assert_eq!(deploy.hint, "<env>");
        assert_eq!(named(&list, "seed").unwrap().description, "");
    }

    #[test]
    fn nothing_in_the_folder_is_followed_or_waited_for() {
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside");
        write(
            outside.join("commands/secret.md"),
            "---\ndescription: key\n---",
        );
        let project = dir.path().join("project");
        let claude = project.join(".claude");
        fs::create_dir_all(claude.join("commands")).unwrap();
        fs::create_dir_all(claude.join("skills")).unwrap();
        symlink(
            outside.join("commands/secret.md"),
            claude.join("commands/leak.md"),
        )
        .unwrap();
        symlink(&outside, claude.join("skills/away")).unwrap();
        rustix::fs::mkfifoat(
            CWD,
            claude.join("commands/pipe.md").as_path(),
            Mode::RUSR | Mode::WUSR,
        )
        .unwrap();
        let list = scan(None, Some(&project));
        assert_eq!(list.len(), BUILT_IN.len(), "{list:?}");

        // `.claude` itself as a link is not entered either.
        let other = dir.path().join("other");
        fs::create_dir_all(&other).unwrap();
        symlink(&outside, other.join(".claude")).unwrap();
        assert_eq!(scan(None, Some(&other)).len(), BUILT_IN.len());
    }
}
