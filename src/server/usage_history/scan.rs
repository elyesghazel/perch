//! Reading the agents' session logs into the token ledger (#220).
//!
//! Only token counts, the model and the time leave a log line; text, tool
//! output and paths never do (a file is known by a hash of its path). Each
//! request has a key, and the ledger keeps the largest count seen per key:
//! a line written twice, a session copied into a resumed or forked file, or
//! a file read again adds nothing. The ledger only grows, so a log the CLI
//! deletes later never takes its tokens away.

use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::io::{self, BufRead, BufReader, Seek, SeekFrom};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};

use crate::server::agent::usage::rfc3339;

/// The ledger's time step: quarter hours, so any UTC offset in use falls on
/// a bucket edge.
pub(super) const BUCKET_MS: i64 = 15 * 60 * 1000;
/// Longer lines (a huge tool result) are skipped without being kept in memory.
const MAX_LINE: usize = 16 << 20;
/// Requests written per transaction.
const FLUSH_EVERY: usize = 2000;
/// Folder depth walked below a log root.
const MAX_DEPTH: usize = 8;
/// Codex turns remembered per file, to name the model of a later record.
const KEEP_TURNS: usize = 256;
/// OpenAI's long context price starts above this many input tokens.
const OPENAI_LONG: u64 = 272_000;
/// Claude Haiku 5.5's long prompt price starts above this many prompt tokens.
const CLAUDE_LONG: u64 = 100_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) enum Provider {
    Claude,
    Codex,
}

impl Provider {
    pub fn name(self) -> &'static str {
        match self {
            Provider::Claude => "claude",
            Provider::Codex => "codex",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "claude" => Some(Provider::Claude),
            "codex" => Some(Provider::Codex),
            _ => None,
        }
    }
}

/// What a request was billed as beyond its model.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) struct Tier {
    /// Claude fast mode, or a Codex turn on a faster service tier.
    pub fast: bool,
    /// A prompt over the model's long context threshold.
    pub long: bool,
    /// Claude US-only inference.
    pub us: bool,
}

impl Tier {
    pub fn name(self) -> String {
        let parts: Vec<&str> = [(self.fast, "fast"), (self.long, "long"), (self.us, "us")]
            .into_iter()
            .filter_map(|(on, name)| on.then_some(name))
            .collect();
        match parts.is_empty() {
            true => "standard".into(),
            false => parts.join("+"),
        }
    }

    pub fn parse(name: &str) -> Self {
        let mut tier = Tier::default();
        for part in name.split('+') {
            match part {
                "fast" => tier.fast = true,
                "long" => tier.long = true,
                "us" => tier.us = true,
                _ => {}
            }
        }
        tier
    }
}

/// Token counts. Cache writes are split by how long they are kept, since
/// they cost differently; `write_other` is a write whose duration the log
/// doesn't give.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Counts {
    pub input: u64,
    pub output: u64,
    pub write_5m: u64,
    pub write_1h: u64,
    pub write_other: u64,
    pub read: u64,
    pub web_searches: u64,
}

impl Counts {
    fn fields(&self) -> [u64; 7] {
        [
            self.input,
            self.output,
            self.write_5m,
            self.write_1h,
            self.write_other,
            self.read,
            self.web_searches,
        ]
    }

    fn from_fields(f: [u64; 7]) -> Self {
        Counts {
            input: f[0],
            output: f[1],
            write_5m: f[2],
            write_1h: f[3],
            write_other: f[4],
            read: f[5],
            web_searches: f[6],
        }
    }

    pub fn add(&mut self, other: &Counts) {
        let (a, b) = (self.fields(), other.fields());
        *self = Counts::from_fields(std::array::from_fn(|i| a[i].saturating_add(b[i])));
    }

    pub fn is_zero(&self) -> bool {
        self.fields().iter().all(|&n| n == 0)
    }

    fn to_blob(self) -> Vec<u8> {
        self.fields().iter().flat_map(|n| n.to_le_bytes()).collect()
    }

    fn from_blob(blob: &[u8]) -> Option<Self> {
        if blob.len() != 56 {
            return None;
        }
        Some(Counts::from_fields(std::array::from_fn(|i| {
            u64::from_le_bytes(blob[i * 8..i * 8 + 8].try_into().unwrap_or_default())
        })))
    }

    /// The larger of each count, and what that adds to `old`. A request seen
    /// again adds nothing; one whose later copy counts more adds the rest.
    fn merge(old: &Counts, new: &Counts) -> (Counts, Counts) {
        let (a, b) = (old.fields(), new.fields());
        let merged = Counts::from_fields(std::array::from_fn(|i| a[i].max(b[i])));
        let delta = Counts::from_fields(std::array::from_fn(|i| b[i].saturating_sub(a[i])));
        (merged, delta)
    }
}

/// A provider config folder whose logs are read.
#[derive(Debug, Clone)]
pub(crate) struct Account {
    /// A hash of the provider and the folder: no path is stored.
    pub id: String,
    pub provider: Provider,
    /// The presets that use it, or the provider for the default folder.
    pub label: String,
    pub dir: PathBuf,
}

impl Account {
    pub fn new(provider: Provider, dir: PathBuf, label: String) -> Self {
        let mut hash = Sha256::new();
        hash.update(provider.name().as_bytes());
        hash.update([0]);
        hash.update(dir.as_os_str().as_bytes());
        let id = hash.finalize()[..8]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        Account {
            id,
            provider,
            label,
            dir,
        }
    }

    fn roots(&self) -> Vec<PathBuf> {
        match self.provider {
            Provider::Claude => vec![self.dir.join("projects")],
            Provider::Codex => vec![
                self.dir.join("sessions"),
                self.dir.join("archived_sessions"),
            ],
        }
    }
}

/// One request's tokens, as a log line gives them.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Entry {
    pub key: String,
    pub at_s: u64,
    pub model: String,
    pub tier: Tier,
    pub counts: Counts,
}

/// What one scan did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Stats {
    pub files: u64,
    pub unchanged: u64,
    pub bytes: u64,
    pub requests: u64,
    /// Requests that added tokens (new, or counted higher than before).
    pub added: u64,
    pub skipped_lines: u64,
}

// --- Claude Code transcripts -------------------------------------------

#[derive(Deserialize)]
struct ClaudeLine {
    #[serde(rename = "type")]
    kind: Option<String>,
    timestamp: Option<String>,
    #[serde(rename = "requestId")]
    request_id: Option<String>,
    message: Option<ClaudeMessage>,
}

#[derive(Deserialize)]
struct ClaudeMessage {
    id: Option<String>,
    model: Option<String>,
    usage: Option<ClaudeUsage>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ClaudeUsage {
    /// On an iteration: `message` (the model answering), `advisor_message`,
    /// `compaction` and so on.
    #[serde(rename = "type")]
    kind: Option<String>,
    /// On an iteration billed at another model's rates (the advisor).
    model: Option<String>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    cache_creation: Option<CacheCreation>,
    speed: Option<String>,
    inference_geo: Option<String>,
    server_tool_use: Option<ServerToolUse>,
    /// Every billed attempt of the request; the top level then counts only
    /// the answering model's.
    iterations: Option<Vec<ClaudeUsage>>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct CacheCreation {
    ephemeral_5m_input_tokens: Option<u64>,
    ephemeral_1h_input_tokens: Option<u64>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ServerToolUse {
    web_search_requests: Option<u64>,
}

fn claude_counts(u: &ClaudeUsage) -> (Counts, bool) {
    let n = |v: Option<u64>| v.unwrap_or(0);
    let writes = n(u.cache_creation_input_tokens);
    let (w5, w1) = match &u.cache_creation {
        Some(c) => (
            n(c.ephemeral_5m_input_tokens),
            n(c.ephemeral_1h_input_tokens),
        ),
        None => (0, 0),
    };
    // Writes without a split are 5 minute writes, the API's default.
    let write_5m = w5 + writes.saturating_sub(w5 + w1);
    let counts = Counts {
        input: n(u.input_tokens),
        output: n(u.output_tokens),
        write_5m,
        write_1h: w1,
        write_other: 0,
        read: n(u.cache_read_input_tokens),
        web_searches: 0,
    };
    let prompt = counts.input + counts.read + counts.write_5m + counts.write_1h;
    (counts, prompt > CLAUDE_LONG)
}

/// The requests in one transcript line: one per billed iteration.
pub(super) fn claude_entries(line: &[u8]) -> Vec<Entry> {
    let Ok(line) = serde_json::from_slice::<ClaudeLine>(line) else {
        return Vec::new();
    };
    let (Some("assistant"), Some(message)) = (line.kind.as_deref(), line.message) else {
        return Vec::new();
    };
    let (Some(id), Some(model), Some(usage)) = (message.id, message.model, message.usage) else {
        return Vec::new();
    };
    // `<synthetic>` marks a message the CLI wrote itself, not a request.
    if model.starts_with('<') || model.is_empty() {
        return Vec::new();
    }
    let Some(at_s) = line.timestamp.as_deref().and_then(rfc3339) else {
        return Vec::new();
    };
    let request = line.request_id.unwrap_or_default();
    let fast = usage.speed.as_deref() == Some("fast");
    let us = usage.inference_geo.as_deref() == Some("us");
    let searches = usage
        .server_tool_use
        .as_ref()
        .and_then(|s| s.web_search_requests)
        .unwrap_or(0);
    let entry = |index: String, u: &ClaudeUsage, model: &str, fast: bool| {
        let (counts, long) = claude_counts(u);
        Entry {
            key: format!("c\0{id}\0{request}\0{index}"),
            at_s,
            model: model.to_string(),
            tier: Tier { fast, long, us },
            counts,
        }
    };
    match usage.iterations.as_deref() {
        Some(iterations) if !iterations.is_empty() => {
            let mut entries: Vec<Entry> = Vec::with_capacity(iterations.len());
            let mut searches_left = searches;
            for (i, it) in iterations.iter().enumerate() {
                let answering = matches!(it.kind.as_deref(), None | Some("message"));
                let model = it.model.as_deref().unwrap_or(&model);
                let mut e = entry(i.to_string(), it, model, fast && answering);
                if answering {
                    e.counts.web_searches = std::mem::take(&mut searches_left);
                }
                entries.push(e);
            }
            if let Some(first) = entries.first_mut() {
                first.counts.web_searches += searches_left;
            }
            entries
        }
        _ => {
            let mut e = entry("-".into(), &usage, &model, fast);
            e.counts.web_searches = searches;
            vec![e]
        }
    }
}

// --- Codex rollouts ----------------------------------------------------

#[derive(Deserialize)]
struct CodexLine<'a> {
    timestamp: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    #[serde(borrow)]
    payload: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct TurnContext {
    turn_id: Option<String>,
    model: Option<String>,
    service_tier: Option<String>,
}

#[derive(Deserialize)]
struct UsageRecord {
    turn_id: Option<String>,
    response_id: Option<String>,
    usage: Option<CodexTokens>,
}

#[derive(Deserialize)]
struct EventMsg {
    #[serde(rename = "type")]
    kind: Option<String>,
    info: Option<TokenInfo>,
}

#[derive(Deserialize)]
struct TokenInfo {
    total_token_usage: Option<CodexTokens>,
    last_token_usage: Option<CodexTokens>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct CodexTokens {
    input_tokens: Option<u64>,
    cached_input_tokens: Option<u64>,
    cache_write_input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    total_tokens: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(super) struct CodexTurn {
    id: String,
    model: String,
    #[serde(default)]
    fast: bool,
}

/// What a rollout said so far that later lines need; kept with the file's
/// read position so reading goes on where it stopped.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(super) struct CodexState {
    /// The file has per-response records: its running totals are then only
    /// a second copy of them.
    #[serde(default)]
    records: bool,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    fast: bool,
    #[serde(default)]
    turns: VecDeque<CodexTurn>,
    /// The last running total, so a repeated one isn't counted again.
    #[serde(default)]
    last_total: u64,
}

fn codex_counts(t: &CodexTokens) -> (Counts, bool) {
    let n = |v: Option<u64>| v.unwrap_or(0);
    let input = n(t.input_tokens);
    let read = n(t.cached_input_tokens).min(input);
    let write = n(t.cache_write_input_tokens).min(input - read);
    let counts = Counts {
        input: input - read - write,
        // Reasoning tokens are part of the output count.
        output: n(t.output_tokens),
        write_5m: 0,
        write_1h: 0,
        // Codex doesn't say whether a write was kept 30 minutes or 12 hours.
        write_other: write,
        read,
        web_searches: 0,
    };
    (counts, input > OPENAI_LONG)
}

/// A service tier other than the standard one is billed differently.
fn faster_tier(tier: Option<&str>) -> bool {
    !matches!(
        tier,
        None | Some("" | "default" | "auto" | "standard" | "flex")
    )
}

/// The request in one rollout line, if it has one; `state` follows the file.
pub(super) fn codex_entry(line: &[u8], state: &mut CodexState) -> Option<Entry> {
    let line: CodexLine = serde_json::from_slice(line).ok()?;
    let payload = line.payload?.get();
    match line.kind.as_deref()? {
        "turn_context" => {
            let turn: TurnContext = serde_json::from_str(payload).ok()?;
            let fast = faster_tier(turn.service_tier.as_deref());
            if let Some(model) = turn.model.filter(|m| !m.is_empty()) {
                if let Some(id) = turn.turn_id {
                    state.turns.retain(|t| t.id != id);
                    state.turns.push_back(CodexTurn {
                        id,
                        model: model.clone(),
                        fast,
                    });
                    while state.turns.len() > KEEP_TURNS {
                        state.turns.pop_front();
                    }
                }
                state.model = Some(model);
                state.fast = fast;
            }
            None
        }
        "token_usage_record" => {
            let record: UsageRecord = serde_json::from_str(payload).ok()?;
            state.records = true;
            let response = record.response_id.filter(|r| !r.is_empty())?;
            let at_s = line.timestamp.as_deref().and_then(rfc3339)?;
            let turn = record
                .turn_id
                .as_deref()
                .and_then(|id| state.turns.iter().find(|t| t.id == id));
            let (model, fast) = match turn {
                Some(t) => (t.model.clone(), t.fast),
                None => (
                    state.model.clone().unwrap_or_else(|| "unknown".into()),
                    state.fast,
                ),
            };
            let (counts, long) = codex_counts(&record.usage?);
            Some(Entry {
                key: format!("r\0{response}"),
                at_s,
                model,
                tier: Tier {
                    fast,
                    long,
                    us: false,
                },
                counts,
            })
        }
        "event_msg" => {
            // Older rollouts only have running totals: the last request is
            // the one whose total moved.
            if state.records || !payload.contains("\"token_count\"") {
                return None;
            }
            let msg: EventMsg = serde_json::from_str(payload).ok()?;
            if msg.kind.as_deref() != Some("token_count") {
                return None;
            }
            let info = msg.info?;
            let total = info.total_token_usage?.total_tokens?;
            if total == state.last_total {
                return None;
            }
            state.last_total = total;
            let timestamp = line.timestamp?;
            let at_s = rfc3339(&timestamp)?;
            let (counts, long) = codex_counts(&info.last_token_usage?);
            Some(Entry {
                key: format!("t\0{timestamp}\0{total}"),
                at_s,
                model: state.model.clone().unwrap_or_else(|| "unknown".into()),
                tier: Tier {
                    fast: state.fast,
                    long,
                    us: false,
                },
                counts,
            })
        }
        _ => None,
    }
}

// --- Reading files -----------------------------------------------------

enum Next {
    /// A whole line of this many bytes (with its newline) is in the buffer.
    Line(usize),
    /// A line over `MAX_LINE`, skipped.
    Long(usize),
    /// The end of the file; the buffer holds what follows the last newline.
    End,
}

fn next_line(reader: &mut impl BufRead, buf: &mut Vec<u8>) -> io::Result<Next> {
    buf.clear();
    let mut consumed = 0;
    let mut long = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if long {
                buf.clear();
            }
            return Ok(Next::End);
        }
        match available.iter().position(|&b| b == b'\n') {
            Some(i) => {
                if !long && buf.len() + i <= MAX_LINE {
                    buf.extend_from_slice(&available[..i]);
                } else {
                    long = true;
                    buf.clear();
                }
                reader.consume(i + 1);
                consumed += i + 1;
                return Ok(match long {
                    true => Next::Long(consumed),
                    false => Next::Line(consumed),
                });
            }
            None => {
                let n = available.len();
                if !long && buf.len() + n > MAX_LINE {
                    long = true;
                    buf.clear();
                } else if !long {
                    buf.extend_from_slice(available);
                }
                reader.consume(n);
                consumed += n;
            }
        }
    }
}

fn hash16(bytes: &[u8]) -> [u8; 16] {
    let digest = Sha256::digest(bytes);
    let mut out = [0; 16];
    out.copy_from_slice(&digest[..16]);
    out
}

/// The `.jsonl` files below `root`; links are not followed.
fn walk(root: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() && depth < MAX_DEPTH {
            walk(&path, depth + 1, out);
        } else if kind.is_file() && path.extension().is_some_and(|e| e == "jsonl") {
            out.push(path);
        }
    }
}

/// Where reading a file got to.
struct FileRow<'a> {
    account: &'a str,
    file: [u8; 16],
    dev: i64,
    ino: i64,
    /// The size the file had when it was read through; -1 while it's read.
    size: i64,
    mtime: i64,
    done: i64,
    state: Option<String>,
    pass: i64,
    /// The session the file belongs to (see `session_of`).
    session: Option<[u8; 8]>,
}

/// The session a log file belongs to, as 8 bytes of a hash that is the same
/// in every environment holding that session's log (#226): sha256 over the
/// provider and the session id, which the CLIs put in the file name. A Claude
/// transcript is `<session>.jsonl`, and a subagent's is
/// `<session>/subagents/<agent>.jsonl`. A Codex rollout is
/// `rollout-<time>-<uuid>.jsonl`; the uuid is the session. A name that holds
/// no session id leaves the file without one, and it then counts in its own
/// environment only.
pub(super) fn session_of(provider: Provider, path: &Path) -> Option<[u8; 8]> {
    let stem = |p: &Path| p.file_stem()?.to_str().map(str::to_string);
    let id = match provider {
        Provider::Claude => {
            let parent = path.parent()?;
            match parent.file_name().and_then(|n| n.to_str()) {
                Some("subagents") => parent.parent()?.file_name()?.to_str()?.to_string(),
                _ => stem(path)?,
            }
        }
        Provider::Codex => {
            let stem = stem(path)?;
            match stem.len().checked_sub(36).and_then(|at| stem.get(at..)) {
                Some(tail) if is_uuid(tail) => tail.to_string(),
                _ => stem,
            }
        }
    };
    if id.is_empty() || id.len() > 128 {
        return None;
    }
    let mut hash = Sha256::new();
    hash.update(provider.name().as_bytes());
    hash.update([0]);
    hash.update(id.as_bytes());
    let mut out = [0; 8];
    out.copy_from_slice(&hash.finalize()[..8]);
    Some(out)
}

fn is_uuid(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// Count `entries` once each and record how far the file was read, in one
/// transaction: a scan cut short resumes from the last flush.
fn flush(
    db: &mut Connection,
    entries: &mut Vec<Entry>,
    row: &FileRow,
    stats: &mut Stats,
) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    {
        let mut get = tx.prepare_cached(
            "SELECT counts, sess FROM usage_seen WHERE account = ?1 AND key = ?2",
        )?;
        let mut put = tx.prepare_cached(
            "INSERT INTO usage_seen (account, key, counts, sess) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (account, key) DO UPDATE SET counts = excluded.counts,
                 sess = excluded.sess",
        )?;
        // The same counts again, split by the session they came from.
        let mut by_session = tx.prepare_cached(
            "INSERT INTO usage_sessions (session, bucket, account, model, tier, input, output,
                 write_5m, write_1h, write_other, cache_read, web_searches)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT (session, bucket, account, model, tier) DO UPDATE SET
                 input = input + excluded.input,
                 output = output + excluded.output,
                 write_5m = write_5m + excluded.write_5m,
                 write_1h = write_1h + excluded.write_1h,
                 write_other = write_other + excluded.write_other,
                 cache_read = cache_read + excluded.cache_read,
                 web_searches = web_searches + excluded.web_searches",
        )?;
        let mut add = tx.prepare_cached(
            "INSERT INTO usage_ledger (bucket, account, model, tier, input, output, write_5m,
                 write_1h, write_other, cache_read, web_searches)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT (bucket, account, model, tier) DO UPDATE SET
                 input = input + excluded.input,
                 output = output + excluded.output,
                 write_5m = write_5m + excluded.write_5m,
                 write_1h = write_1h + excluded.write_1h,
                 write_other = write_other + excluded.write_other,
                 cache_read = cache_read + excluded.cache_read,
                 web_searches = web_searches + excluded.web_searches",
        )?;
        for e in entries.drain(..) {
            stats.requests += 1;
            let key = hash16(e.key.as_bytes());
            let (old, had_session) = get
                .query_row(params![row.account, &key[..]], |r| {
                    Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, i64>(1)? != 0))
                })
                .optional()?
                .map(|(blob, sess)| (Counts::from_blob(&blob).unwrap_or_default(), sess))
                .unwrap_or_default();
            let (merged, delta) = Counts::merge(&old, &e.counts);
            let bucket = (e.at_s as i64).saturating_mul(1000) / BUCKET_MS;
            let n = |v: u64| v.min(i64::MAX as u64) as i64;
            // What goes to the session's rows: the new tokens, or, for a
            // request counted before sessions were kept, everything it has.
            let attributed = match (row.session, had_session) {
                (Some(_), true) => delta,
                (Some(_), false) => merged,
                (None, _) => Counts::default(),
            };
            if let Some(session) = row.session
                && !attributed.is_zero()
            {
                by_session.execute(params![
                    &session[..],
                    bucket,
                    row.account,
                    e.model,
                    e.tier.name(),
                    n(attributed.input),
                    n(attributed.output),
                    n(attributed.write_5m),
                    n(attributed.write_1h),
                    n(attributed.write_other),
                    n(attributed.read),
                    n(attributed.web_searches),
                ])?;
                put.execute(params![row.account, &key[..], merged.to_blob(), 1])?;
            }
            if delta.is_zero() {
                continue;
            }
            stats.added += 1;
            if row.session.is_none() {
                put.execute(params![
                    row.account,
                    &key[..],
                    merged.to_blob(),
                    i64::from(had_session)
                ])?;
            }
            add.execute(params![
                bucket,
                row.account,
                e.model,
                e.tier.name(),
                n(delta.input),
                n(delta.output),
                n(delta.write_5m),
                n(delta.write_1h),
                n(delta.write_other),
                n(delta.read),
                n(delta.web_searches),
            ])?;
        }
        tx.execute(
            "INSERT INTO usage_files (account, file, dev, ino, size, mtime, done, state, pass)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT (account, file) DO UPDATE SET dev = excluded.dev, ino = excluded.ino,
                 size = excluded.size, mtime = excluded.mtime, done = excluded.done,
                 state = excluded.state, pass = excluded.pass",
            params![
                row.account,
                &row.file[..],
                row.dev,
                row.ino,
                row.size,
                row.mtime,
                row.done,
                row.state,
                row.pass
            ],
        )?;
    }
    tx.commit()
}

/// Read the lines of `path` that weren't read yet.
fn scan_file(
    db: &mut Connection,
    account: &Account,
    path: &Path,
    pass: i64,
    stats: &mut Stats,
) -> Result<(), String> {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return Ok(());
    };
    if !meta.is_file() {
        return Ok(());
    }
    let file_key = hash16(path.as_os_str().as_bytes());
    let (dev, ino, size) = (meta.dev() as i64, meta.ino() as i64, meta.size() as i64);
    let mtime = meta.mtime().saturating_mul(1_000_000_000) + meta.mtime_nsec();
    let known: Option<(i64, i64, i64, i64, i64, Option<String>)> = db
        .query_row(
            "SELECT dev, ino, size, mtime, done, state FROM usage_files
             WHERE account = ?1 AND file = ?2",
            params![account.id, &file_key[..]],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()
        .map_err(|e| format!("reading the scan state: {e}"))?;
    stats.files += 1;
    let (start, state) = match known {
        Some((d, i, s, m, done, state)) if d == dev && i == ino => {
            if s == size && m == mtime {
                stats.unchanged += 1;
                db.execute(
                    "UPDATE usage_files SET pass = ?3 WHERE account = ?1 AND file = ?2",
                    params![account.id, &file_key[..], pass],
                )
                .map_err(|e| format!("writing the scan state: {e}"))?;
                return Ok(());
            }
            match size >= done {
                true => (done, state),
                // Shorter than what was read: rewritten, so read it again
                // (the keys keep it from counting twice).
                false => (0, None),
            }
        }
        _ => (0, None),
    };
    let Ok(file) = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    else {
        return Ok(());
    };
    read_file(
        db,
        account,
        file,
        start,
        state,
        FileRow {
            account: &account.id,
            file: file_key,
            dev,
            ino,
            size: -1,
            mtime,
            done: start,
            state: None,
            pass,
            session: session_of(account.provider, path),
        },
        size,
        stats,
    )
    .map_err(|e| format!("reading a session log: {e}"))
}

#[allow(clippy::too_many_arguments)]
fn read_file(
    db: &mut Connection,
    account: &Account,
    mut file: File,
    start: i64,
    state: Option<String>,
    mut row: FileRow,
    size: i64,
    stats: &mut Stats,
) -> Result<(), Box<dyn std::error::Error>> {
    file.seek(SeekFrom::Start(start as u64))?;
    let mut reader = BufReader::with_capacity(256 << 10, file);
    let mut codex: CodexState = state
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();
    let mut entries: Vec<Entry> = Vec::new();
    let mut buf: Vec<u8> = Vec::new();
    let mut done = start;
    let save = |codex: &CodexState| match account.provider {
        Provider::Codex => serde_json::to_string(codex).ok(),
        Provider::Claude => None,
    };
    loop {
        let next = next_line(&mut reader, &mut buf)?;
        let line_done = match next {
            Next::Line(n) => {
                read_line(account.provider, &buf, &mut codex, &mut entries);
                n
            }
            Next::Long(n) => {
                stats.skipped_lines += 1;
                n
            }
            Next::End => {
                // A last line without a newline counts once it's whole JSON;
                // the position stays before it, and its key keeps a later
                // read from counting it again.
                if !buf.is_empty() {
                    read_line(account.provider, &buf, &mut codex, &mut entries);
                }
                break;
            }
        };
        done += line_done as i64;
        stats.bytes += line_done as u64;
        if entries.len() >= FLUSH_EVERY {
            row.done = done;
            row.state = save(&codex);
            flush(db, &mut entries, &row, stats)?;
        }
    }
    row.done = done;
    row.size = size;
    row.state = save(&codex);
    flush(db, &mut entries, &row, stats)?;
    Ok(())
}

fn read_line(provider: Provider, line: &[u8], codex: &mut CodexState, out: &mut Vec<Entry>) {
    // Most lines are text and tool output: skip them before parsing.
    let Ok(text) = std::str::from_utf8(line) else {
        return;
    };
    match provider {
        Provider::Claude => {
            if text.contains("\"usage\"") {
                out.extend(claude_entries(line));
            }
        }
        Provider::Codex => {
            if text.contains("\"token_usage_record\"")
                || text.contains("\"turn_context\"")
                || text.contains("\"token_count\"")
            {
                out.extend(codex_entry(line, codex));
            }
        }
    }
}

/// Read every account's new log lines into the ledger. `pass` tells this
/// scan's file rows from those of files that are gone since.
pub(crate) fn scan(db: &mut Connection, accounts: &[Account], pass: i64) -> Result<Stats, String> {
    let mut stats = Stats::default();
    for account in accounts {
        db.execute(
            "INSERT INTO usage_accounts (id, provider, label) VALUES (?1, ?2, ?3)
             ON CONFLICT (id) DO UPDATE SET provider = excluded.provider, label = excluded.label",
            params![account.id, account.provider.name(), account.label],
        )
        .map_err(|e| format!("writing the accounts: {e}"))?;
        let mut files = Vec::new();
        for root in account.roots() {
            walk(&root, 0, &mut files);
        }
        files.sort();
        for path in &files {
            scan_file(db, account, path, pass, &mut stats)?;
        }
        // Deleted logs leave their tokens in the ledger, only their read
        // positions go.
        db.execute(
            "DELETE FROM usage_files WHERE account = ?1 AND pass != ?2",
            params![account.id, pass],
        )
        .map_err(|e| format!("writing the scan state: {e}"))?;
    }
    Ok(stats)
}
