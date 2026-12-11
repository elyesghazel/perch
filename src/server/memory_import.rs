//! Finds memory a person already keeps on disk, so setup can offer to import
//! it (#306). Only Claude Code's file memory for now: one Markdown file per
//! fact under `~/.claude/projects/<folder>/memory/`, or in the shared folder
//! named by `autoMemoryDirectory` in `~/.claude/settings.json`.
//!
//! Nothing here writes. The scan runs again when the person imports, and only
//! files it finds then can become entries, so a client never names a path to read.

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use super::memory::{Folder, MAX_TEXT, hidden};

/// Files larger than this are not memory facts.
const MAX_FILE: u64 = 64 * 1024;
/// Facts one scan may return; a memory folder larger than this is cut.
pub(super) const MAX_FOUND: usize = 512;
/// How far into a Claude session log the first `cwd` is looked for.
const MAX_SESSION_PROBE: u64 = 256 * 1024;

/// A fact found on disk. `folder: None`: shared memory, for every folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Found {
    pub source: String,
    pub text: String,
    pub folder: Option<Folder>,
}

/// Every importable fact under `claude_dir` (usually `~/.claude`), sorted by
/// source path. `home` expands a leading `~/` in `autoMemoryDirectory`.
pub(super) fn scan(claude_dir: &Path, home: Option<&Path>) -> Vec<Found> {
    let mut found = Vec::new();
    if let Some(shared) = shared_dir(claude_dir, home) {
        facts_in(&shared, None, &mut found);
    }
    if let Ok(projects) = fs::read_dir(claude_dir.join("projects")) {
        let mut projects: Vec<_> = projects.filter_map(|e| e.ok()).map(|e| e.path()).collect();
        projects.sort();
        for project in projects {
            let memory = project.join("memory");
            if !is_real_dir(&memory) {
                continue;
            }
            let Some(folder) = project_folder(&project) else {
                continue;
            };
            facts_in(&memory, Some(folder), &mut found);
        }
    }
    found.sort_by(|a, b| a.source.cmp(&b.source));
    found.dedup_by(|a, b| a.source == b.source);
    found.truncate(MAX_FOUND);
    found
}

/// Where Claude Code keeps its state: `$CLAUDE_CONFIG_DIR`, else `~/.claude`.
pub(super) fn claude_dir() -> Option<PathBuf> {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join(".claude")))
}

fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}

/// `autoMemoryDirectory` from Claude Code's user settings, when it is a folder.
fn shared_dir(claude_dir: &Path, home: Option<&Path>) -> Option<PathBuf> {
    let body = read_small(&claude_dir.join("settings.json"))?;
    let settings: serde_json::Value = serde_json::from_str(&body).ok()?;
    let raw = settings.get("autoMemoryDirectory")?.as_str()?.trim();
    let path = match raw.strip_prefix("~/") {
        Some(rest) => home?.join(rest),
        None if raw == "~" => home?.to_path_buf(),
        None => PathBuf::from(raw),
    };
    (path.is_absolute() && path.is_dir()).then_some(path)
}

/// The folder a Claude project belongs to: the `cwd` its sessions recorded.
/// The project name alone (`/` and `.` both became `-`) cannot be read back.
fn project_folder(project: &Path) -> Option<Folder> {
    let mut logs: Vec<_> = fs::read_dir(project)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("jsonl"))
        .collect();
    logs.sort();
    logs.iter().take(8).find_map(|log| {
        let file = open_private(log)?;
        let reader = BufReader::new(file.take(MAX_SESSION_PROBE));
        reader.lines().map_while(Result::ok).find_map(|line| {
            let value: serde_json::Value = serde_json::from_str(&line).ok()?;
            Folder::at(Path::new(value.get("cwd")?.as_str()?))
        })
    })
}

/// One fact per Markdown file under `dir` (one level of subfolders, as in a
/// memory sorted by topic). Index and readme files are not facts.
fn facts_in(dir: &Path, folder: Option<Folder>, found: &mut Vec<Found>) {
    let mut files = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        let hidden_name = entry.file_name().to_string_lossy().starts_with(['.', '_']);
        if meta.is_dir() && !hidden_name {
            if let Ok(inner) = fs::read_dir(&path) {
                files.extend(inner.filter_map(|e| e.ok()).map(|e| e.path()));
            }
        } else if meta.is_file() && !hidden_name {
            files.push(path);
        }
    }
    files.sort();
    for path in files {
        if found.len() >= MAX_FOUND {
            return;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.ends_with(".md") || is_index(name) {
            continue;
        }
        let (Some(source), Some(body)) = (path.to_str(), read_small(&path)) else {
            continue;
        };
        if let Some(text) = fact_text(&body) {
            found.push(Found {
                source: source.into(),
                text,
                folder: folder.clone(),
            });
        }
    }
}

fn is_index(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "memory.md" | "readme.md" | "index.md" | "changelog.md"
    )
}

/// The frontmatter `description`, else the first line of prose in the body,
/// cut to one memory line.
pub(super) fn fact_text(body: &str) -> Option<String> {
    let body = body.strip_prefix('\u{feff}').unwrap_or(body);
    let mut rest = body;
    let mut description = None;
    if let Some(after) = body
        .strip_prefix("---\n")
        .or_else(|| body.strip_prefix("---\r\n"))
    {
        let end = after.find("\n---")?;
        for line in after[..end].lines() {
            if let Some(value) = line.strip_prefix("description:") {
                description = Some(unquote(value.trim()));
            }
        }
        rest = after[end + 4..].split_once('\n').map_or("", |(_, r)| r);
    }
    let text = description.filter(|d| !d.is_empty()).or_else(|| {
        rest.lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("```"))
            .map(|l| l.trim_start_matches(['-', '*', '>', ' ']).to_owned())
    })?;
    clean(&text)
}

fn unquote(value: &str) -> String {
    for q in ['"', '\''] {
        if let Some(inner) = value.strip_prefix(q).and_then(|v| v.strip_suffix(q)) {
            return if q == '"' {
                serde_json::from_str::<String>(value).unwrap_or_else(|_| inner.to_owned())
            } else {
                inner.replace("''", "'")
            };
        }
    }
    value.to_owned()
}

/// One line without control or hidden characters, at most `MAX_TEXT` bytes,
/// cut at a word when it is too long.
fn clean(text: &str) -> Option<String> {
    let mut out = String::new();
    for word in text
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|w| !w.is_empty())
    {
        let word: String = word.chars().filter(|c| !hidden(*c)).collect();
        if word.is_empty() {
            continue;
        }
        let space = usize::from(!out.is_empty());
        if out.len() + space + word.len() > MAX_TEXT {
            if out.is_empty() {
                let mut end = MAX_TEXT - 3;
                while !word.is_char_boundary(end) {
                    end -= 1;
                }
                out.push_str(&word[..end]);
            }
            while out.len() > MAX_TEXT - 3 {
                out.pop();
            }
            out.push_str("...");
            break;
        }
        if space == 1 {
            out.push(' ');
        }
        out.push_str(&word);
    }
    (!out.is_empty()).then_some(out)
}

/// A regular file owned by this user, opened without following a symlink.
fn open_private(path: &Path) -> Option<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    (meta.is_file() && meta.uid() == crate::ipc::uid()).then_some(file)
}

fn read_small(path: &Path) -> Option<String> {
    let file = open_private(path)?;
    if file.metadata().ok()?.len() > MAX_FILE {
        return None;
    }
    let mut body = String::new();
    file.take(MAX_FILE).read_to_string(&mut body).ok()?;
    Some(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, body: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }

    #[test]
    fn fact_text_takes_the_description_or_the_first_prose_line() {
        let md = "---\nname: units\ndescription: \"Use `metric` units\"\nmetadata:\n  type: project\n---\n\nLong body.\n";
        assert_eq!(fact_text(md).as_deref(), Some("Use `metric` units"));
        let md = "---\nname: x\ndescription: 'it''s UTC'\n---\nbody\n";
        assert_eq!(fact_text(md).as_deref(), Some("it's UTC"));
        assert_eq!(
            fact_text("# Title\n\n- Prefer short commits\nmore").as_deref(),
            Some("Prefer short commits")
        );
        assert_eq!(
            fact_text("---\nname: x\n---\n\nBody line\n").as_deref(),
            Some("Body line")
        );
        assert_eq!(fact_text("# only a heading\n"), None);
        assert_eq!(
            fact_text("hidden\u{202e}text\u{200b} here").as_deref(),
            Some("hiddentext here")
        );
        let long = fact_text(&"word ".repeat(200)).unwrap();
        assert!(long.len() <= MAX_TEXT && long.ends_with("..."), "{long}");
    }

    #[test]
    fn scan_finds_project_and_shared_memory_and_skips_indexes() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path();
        let claude = home.join(".claude");
        let repo = home.join("src/my.repo");
        fs::create_dir_all(&repo).unwrap();
        let project = claude.join("projects/-home-src-my-repo");
        write(
            &project.join("a.jsonl"),
            &format!(
                "{{\"type\":\"summary\"}}\n{{\"cwd\":{}}}\n",
                serde_json::json!(repo)
            ),
        );
        write(
            &project.join("memory/MEMORY.md"),
            "- [Units](units.md) - metric\n",
        );
        write(
            &project.join("memory/units.md"),
            "---\ndescription: Use metric units\n---\n",
        );
        // A project whose folder is gone imports nothing.
        let gone = claude.join("projects/-gone");
        write(&gone.join("b.jsonl"), "{\"cwd\":\"/nowhere/at/all\"}\n");
        write(&gone.join("memory/x.md"), "---\ndescription: lost\n---\n");

        let shared = home.join("ai/memory");
        write(&shared.join("MEMORY.md"), "index\n");
        write(
            &shared.join("me/short.md"),
            "---\ndescription: Short commit subjects\n---\n",
        );
        write(
            &shared.join("_import/old.md"),
            "---\ndescription: old\n---\n",
        );
        write(
            &claude.join("settings.json"),
            "{\"autoMemoryDirectory\":\"~/ai/memory\"}",
        );
        std::os::unix::fs::symlink(home.join("ai/memory/me/short.md"), shared.join("link.md"))
            .unwrap();

        let found = scan(&claude, Some(home));
        let texts: Vec<_> = found
            .iter()
            .map(|f| (f.text.as_str(), f.folder.is_some()))
            .collect();
        assert_eq!(
            texts,
            [("Use metric units", true), ("Short commit subjects", false)]
        );
        assert_eq!(found[0].folder, Folder::at(&repo));
        assert!(found[0].source.ends_with("memory/units.md"));
    }
}
