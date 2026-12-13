//! The connection test of an MCP server (#344): start it (a command, over
//! stdio) or request it (a URL, streamable HTTP), send `initialize` and
//! `tools/list`, and say whether it works and what it offers.
//!
//! The command is the user's own config, run with the same trust as the
//! agents that run it, but the test still keeps to a hard time limit, kills
//! the server's whole process group when done, reads at most a few MiB, and
//! never puts an env or header value into what it reports: any such value
//! the server echoes is cut out of the reason and the tool descriptions.

use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rustls::pki_types::ServerName;
use rustls::{ClientConnection, StreamOwned};
use serde::Serialize;
use serde_json::{Value, json};

use crate::config::McpServer;

/// How long one test may take, start to tools.
pub(super) const TIMEOUT: Duration = Duration::from_secs(10);
/// The longest line a stdio server may write.
const MAX_LINE: usize = 1 << 20;
/// The most a server may write (or an HTTP reply hold) in one test.
const MAX_READ: usize = 4 << 20;
const MAX_TOOLS: usize = 200;
const MAX_PAGES: usize = 5;
/// How much of the server's stderr is kept, for the reason it failed.
const MAX_STDERR: usize = 4096;
/// Tests running at once, over all clients.
const MAX_RUNNING: usize = 8;
const PROTOCOL: &str = "2025-06-18";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Status {
    Connected,
    /// It wants an OAuth sign-in, which the agents do themselves.
    SignIn,
    Failing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(super) struct Tool {
    pub name: String,
    pub description: String,
}

/// One test's outcome, as a client sees it.
#[derive(Debug, Clone, Serialize)]
pub(super) struct Probe {
    pub status: Status,
    /// One line on why it is not connected; empty when it is.
    pub reason: String,
    pub tools: Vec<Tool>,
    /// When it was tested, in ms since the epoch.
    pub checked_ms: u64,
    pub took_ms: u64,
}

/// The last test of each saved server, kept while its config is unchanged.
#[derive(Default, Clone)]
pub(super) struct Probes(Arc<Mutex<HashMap<String, (u64, Probe)>>>);

impl Probes {
    pub fn get(&self, server: &McpServer) -> Option<Probe> {
        let map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.get(&server.name)
            .filter(|(print, _)| *print == fingerprint(server))
            .map(|(_, probe)| probe.clone())
    }

    pub fn put(&self, server: &McpServer, probe: Probe) {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.insert(server.name.clone(), (fingerprint(server), probe));
    }
}

/// What decides how a server starts or answers: not whether it is on or
/// which agents get it.
fn fingerprint(server: &McpServer) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut key = server.clone();
    key.disabled = false;
    key.agents.clear();
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    serde_json::to_string(&key)
        .unwrap_or_default()
        .hash(&mut hasher);
    hasher.finish()
}

/// Places among the tests running at once, given back on drop.
pub(super) struct Slot(usize);

static RUNNING: AtomicUsize = AtomicUsize::new(0);

impl Slot {
    pub fn take(count: usize) -> Option<Slot> {
        let count = count.max(1);
        let mut now = RUNNING.load(Ordering::SeqCst);
        while now + count <= MAX_RUNNING {
            match RUNNING.compare_exchange(now, now + count, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => return Some(Slot(count)),
                Err(seen) => now = seen,
            }
        }
        None
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        RUNNING.fetch_sub(self.0, Ordering::SeqCst);
    }
}

/// Why a test did not connect.
struct Fail {
    status: Status,
    reason: String,
}

fn fail(reason: impl Into<String>) -> Fail {
    Fail {
        status: Status::Failing,
        reason: reason.into(),
    }
}

/// The values a report must never show: env and header values, and the
/// URL's query, which often holds a key.
struct Secrets(Vec<String>);

impl Secrets {
    fn of(server: &McpServer) -> Self {
        let mut values: Vec<String> = server
            .env
            .values()
            .chain(server.headers.values())
            .cloned()
            .collect();
        if let Some((_, query)) = server.url.as_deref().and_then(|u| u.split_once('?')) {
            values.push(query.to_string());
            values.extend(
                query
                    .split('&')
                    .filter_map(|p| p.split_once('='))
                    .map(|(_, v)| v.to_string()),
            );
        }
        // A header value often is "Bearer <token>": the token alone may come back.
        let words: Vec<String> = values
            .iter()
            .flat_map(|v| v.split_whitespace().map(String::from))
            .collect();
        values.extend(words);
        values.retain(|v| v.chars().count() >= 4);
        // Longest first, so a value is cut before a word inside it.
        values.sort_by_key(|v| std::cmp::Reverse(v.len()));
        values.dedup();
        Secrets(values)
    }

    /// `text` on one line, without secrets or control characters, at most
    /// `max` characters.
    fn scrub(&self, text: &str, max: usize) -> String {
        let mut text = text.to_string();
        for value in &self.0 {
            text = text.replace(value.as_str(), "…");
        }
        let line: String = text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .filter(|c| !c.is_control())
            .collect();
        match line.char_indices().nth(max) {
            Some((at, _)) => format!("{}…", &line[..at]),
            None => line,
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

fn seconds(limit: Duration) -> String {
    format!("{} s", limit.as_secs_f32().round().max(1.0))
}

/// Test `server` within `limit`.
pub(super) fn probe(server: &McpServer, limit: Duration) -> Probe {
    let start = Instant::now();
    let secrets = Secrets::of(server);
    let deadline = start + limit;
    let outcome = match &server.url {
        Some(url) => http(server, url, deadline, limit),
        None => stdio(server, deadline, limit),
    };
    let (status, reason, tools) = match outcome {
        Ok(tools) => (Status::Connected, String::new(), tools),
        Err(f) => (f.status, f.reason, Vec::new()),
    };
    Probe {
        status,
        reason: secrets.scrub(&reason, 240),
        tools: tools
            .into_iter()
            .map(|t| Tool {
                name: secrets.scrub(&t.name, 128),
                description: secrets.scrub(&t.description, 240),
            })
            .collect(),
        checked_ms: now_ms(),
        took_ms: start.elapsed().as_millis() as u64,
    }
}

fn request(id: u64, method: &str, params: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
}

fn initialize() -> Value {
    request(
        1,
        "initialize",
        json!({
            "protocolVersion": PROTOCOL,
            "capabilities": {},
            "clientInfo": {"name": "perch", "version": env!("CARGO_PKG_VERSION")},
        }),
    )
}

fn initialized() -> Value {
    json!({"jsonrpc": "2.0", "method": "notifications/initialized"})
}

fn tools_list(id: u64, cursor: Option<&str>) -> Value {
    request(
        id,
        "tools/list",
        match cursor {
            Some(c) => json!({ "cursor": c }),
            None => json!({}),
        },
    )
}

/// The first line of a tool's description: the rest is for the model.
fn first_line(text: &str) -> &str {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
}

/// The tools of one `tools/list` page and the cursor of the next.
fn read_tools(reply: &Value, into: &mut Vec<Tool>) -> Result<Option<String>, Fail> {
    if let Some(error) = reply.get("error") {
        let message = error["message"].as_str().unwrap_or("an error");
        return Err(fail(format!("Could not list its tools: {message}")));
    }
    let result = &reply["result"];
    let Some(tools) = result["tools"].as_array() else {
        return Err(fail("Answered tools/list without a list of tools"));
    };
    for tool in tools {
        if into.len() >= MAX_TOOLS {
            return Ok(None);
        }
        if let Some(name) = tool["name"].as_str() {
            into.push(Tool {
                name: name.to_string(),
                description: first_line(tool["description"].as_str().unwrap_or("")).to_string(),
            });
        }
    }
    Ok(result["nextCursor"].as_str().map(String::from))
}

/// The answer to `initialize`, or why it is not one.
fn check_init(reply: &Value) -> Result<bool, Fail> {
    if let Some(error) = reply.get("error") {
        let message = error["message"].as_str().unwrap_or("an error");
        return Err(fail(format!("Refused to start: {message}")));
    }
    if !reply["result"].is_object() {
        return Err(fail("Answered initialize without a result"));
    }
    // Whether it offers tools at all; one that does not has none to list.
    Ok(reply["result"]["capabilities"].get("tools").is_some())
}

// ---- stdio ----

enum Out {
    Line(Vec<u8>),
    Eof,
    TooLong,
    TooMuch,
}

/// A started server: its process group is killed when this is dropped.
struct Group(Child);

impl Drop for Group {
    fn drop(&mut self) {
        if let Ok(pid) = i32::try_from(self.0.id()) {
            // SAFETY: the group is the child's own (`process_group(0)`) and
            // the child is not reaped yet, so the id is still ours.
            unsafe { libc::killpg(pid, libc::SIGKILL) };
        }
        let _ = self.0.wait();
    }
}

/// Where a command server runs for the test: its first folder, else home.
fn workdir(server: &McpServer) -> PathBuf {
    server
        .projects
        .iter()
        .find(|p| p.is_dir())
        .cloned()
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|h| h.is_dir())
        })
        .unwrap_or_else(|| PathBuf::from("/"))
}

struct Pipe {
    stdin: Option<ChildStdin>,
    lines: mpsc::Receiver<Out>,
    deadline: Instant,
}

enum Wait {
    Reply(Value),
    Exited,
    TimedOut,
    Flood(&'static str),
}

impl Pipe {
    fn send(&mut self, message: &Value) {
        let line = format!("{message}\n");
        // A server that exited shows up as the end of its output.
        if let Some(stdin) = self.stdin.as_mut()
            && (stdin.write_all(line.as_bytes()).is_err() || stdin.flush().is_err())
        {
            self.stdin = None;
        }
    }

    /// The server's answer to request `id`. Its own requests get a refusal
    /// (a ping an empty answer); notifications and other lines are skipped.
    fn wait(&mut self, id: u64) -> Wait {
        loop {
            let left = self.deadline.saturating_duration_since(Instant::now());
            match self.lines.recv_timeout(left) {
                Ok(Out::Line(line)) => {
                    let Ok(message) = serde_json::from_slice::<Value>(&line) else {
                        continue;
                    };
                    if message.get("method").is_some() {
                        if let Some(asked) = message.get("id") {
                            let answer = if message["method"] == "ping" {
                                json!({"jsonrpc": "2.0", "id": asked, "result": {}})
                            } else {
                                json!({"jsonrpc": "2.0", "id": asked,
                                       "error": {"code": -32601, "message": "not supported"}})
                            };
                            self.send(&answer);
                        }
                        continue;
                    }
                    if message["id"].as_u64() == Some(id) {
                        return Wait::Reply(message);
                    }
                }
                Ok(Out::Eof) | Err(mpsc::RecvTimeoutError::Disconnected) => return Wait::Exited,
                Ok(Out::TooLong) => return Wait::Flood("Wrote a line longer than 1 MiB"),
                Ok(Out::TooMuch) => return Wait::Flood("Wrote more than 4 MiB"),
                Err(mpsc::RecvTimeoutError::Timeout) => return Wait::TimedOut,
            }
        }
    }
}

/// Read `stdout` line by line onto `tx`, within the size limits.
fn read_lines(stdout: impl Read, tx: mpsc::Sender<Out>) {
    let mut reader = BufReader::new(stdout);
    let mut total = 0usize;
    loop {
        let mut line = Vec::new();
        let n = match (&mut reader)
            .take(MAX_LINE as u64 + 1)
            .read_until(b'\n', &mut line)
        {
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => 0,
        };
        if n == 0 {
            let _ = tx.send(Out::Eof);
            return;
        }
        if line.len() > MAX_LINE {
            let _ = tx.send(Out::TooLong);
            return;
        }
        total += n;
        if total > MAX_READ {
            let _ = tx.send(Out::TooMuch);
            return;
        }
        if tx.send(Out::Line(line)).is_err() {
            return;
        }
    }
}

/// Keep the last `MAX_STDERR` bytes of `stderr`, draining the rest so the
/// server never blocks on it.
fn keep_tail(mut stderr: impl Read, tail: Arc<Mutex<Vec<u8>>>) {
    let mut chunk = [0u8; 4096];
    loop {
        match stderr.read(&mut chunk) {
            Ok(0) => return,
            Ok(n) => {
                let mut kept = tail.lock().unwrap_or_else(|e| e.into_inner());
                kept.extend_from_slice(&chunk[..n]);
                let over = kept.len().saturating_sub(MAX_STDERR);
                kept.drain(..over);
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return,
        }
    }
}

fn last_line(tail: &Mutex<Vec<u8>>) -> String {
    let kept = tail.lock().unwrap_or_else(|e| e.into_inner());
    String::from_utf8_lossy(&kept)
        .lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty())
        .unwrap_or("")
        .to_string()
}

fn stdio(server: &McpServer, deadline: Instant, limit: Duration) -> Result<Vec<Tool>, Fail> {
    let program = &server.command[0];
    let mut cmd = Command::new(program);
    cmd.args(&server.command[1..])
        .envs(&server.env)
        .current_dir(workdir(server))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    let mut child = cmd.spawn().map_err(|e| match e.kind() {
        io::ErrorKind::NotFound => fail(format!("{program} was not found")),
        io::ErrorKind::PermissionDenied => {
            fail(format!("{program} can't be run (permission denied)"))
        }
        _ => fail(format!("Could not start {program}: {e}")),
    })?;
    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let mut group = Group(child);
    let (tx, lines) = mpsc::channel();
    if let Some(stdout) = stdout {
        std::thread::spawn(move || read_lines(stdout, tx));
    }
    let tail = Arc::new(Mutex::new(Vec::new()));
    if let Some(stderr) = stderr {
        let tail = tail.clone();
        std::thread::spawn(move || keep_tail(stderr, tail));
    }
    let mut pipe = Pipe {
        stdin,
        lines,
        deadline,
    };
    let exited = |group: &mut Group, when: &str| {
        // The exit code and stderr's last line say why; give it a moment.
        let until = Instant::now() + Duration::from_millis(300);
        let mut code = None;
        while Instant::now() < until {
            if let Ok(Some(status)) = group.0.try_wait() {
                code = status.code();
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let line = last_line(&tail);
        let head = match code {
            Some(c) => format!("{when} (code {c})"),
            None => when.to_string(),
        };
        fail(if line.is_empty() {
            head
        } else {
            format!("{head}: {line}")
        })
    };
    pipe.send(&initialize());
    let tools_offered = match pipe.wait(1) {
        Wait::Reply(reply) => check_init(&reply)?,
        Wait::Exited => return Err(exited(&mut group, "Exited at start")),
        Wait::Flood(why) => return Err(fail(why)),
        Wait::TimedOut => {
            return Err(fail(format!(
                "Started but did not answer within {}",
                seconds(limit)
            )));
        }
    };
    pipe.send(&initialized());
    let mut tools = Vec::new();
    if !tools_offered {
        return Ok(tools);
    }
    let mut cursor: Option<String> = None;
    for page in 0..MAX_PAGES as u64 {
        pipe.send(&tools_list(2 + page, cursor.as_deref()));
        cursor = match pipe.wait(2 + page) {
            Wait::Reply(reply) => read_tools(&reply, &mut tools)?,
            Wait::Exited => return Err(exited(&mut group, "Exited before listing its tools")),
            Wait::Flood(why) => return Err(fail(why)),
            Wait::TimedOut => {
                return Err(fail(format!(
                    "Started but did not list its tools within {}",
                    seconds(limit)
                )));
            }
        };
        if cursor.is_none() {
            break;
        }
    }
    Ok(tools)
}

// ---- streamable HTTP ----

struct Target {
    tls: bool,
    host: String,
    port: u16,
    /// Path and query, as sent.
    path: String,
}

fn target(url: &str) -> Option<Target> {
    let (tls, rest) = match url.split_once("://")? {
        ("https", rest) => (true, rest),
        ("http", rest) => (false, rest),
        _ => return None,
    };
    let split = rest.find(['/', '?']).unwrap_or(rest.len());
    let (authority, path) = rest.split_at(split);
    let path = match path {
        "" => "/".to_string(),
        p if p.starts_with('?') => format!("/{p}"),
        p => p.to_string(),
    };
    let path = path.split('#').next().unwrap_or("/").to_string();
    let default = if tls { 443 } else { 80 };
    let (host, port) = if let Some(rest) = authority.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        let port = match after.strip_prefix(':') {
            Some(p) => p.parse().ok()?,
            None => default,
        };
        (host.to_string(), port)
    } else {
        match authority.rsplit_once(':') {
            Some((h, p)) => (h.to_string(), p.parse().ok()?),
            None => (authority.to_string(), default),
        }
    };
    (!host.is_empty()).then_some(Target {
        tls,
        host,
        port,
        path,
    })
}

trait Conn: Read + Write {}
impl<T: Read + Write> Conn for T {}

struct Reply {
    status: u16,
    session: Option<String>,
    message: Option<Value>,
}

fn left(deadline: Instant) -> Duration {
    deadline
        .saturating_duration_since(Instant::now())
        .max(Duration::from_millis(1))
}

fn timed_out(limit: Duration, host: &str) -> Fail {
    fail(format!("{host} did not answer within {}", seconds(limit)))
}

/// Decode as much of a chunked body as has arrived; whether it is complete.
fn dechunk(raw: &[u8]) -> Option<(Vec<u8>, bool)> {
    let mut out = Vec::new();
    let mut at = 0;
    loop {
        let Some(end) = raw[at..].windows(2).position(|w| w == b"\r\n") else {
            return Some((out, false));
        };
        let size_text = std::str::from_utf8(&raw[at..at + end]).ok()?;
        let size = usize::from_str_radix(size_text.split(';').next()?.trim(), 16).ok()?;
        let start = at + end + 2;
        if size == 0 {
            return Some((out, true));
        }
        if raw.len() < start + size + 2 {
            out.extend_from_slice(&raw[start..raw.len().min(start + size)]);
            return Some((out, false));
        }
        out.extend_from_slice(&raw[start..start + size]);
        at = start + size + 2;
    }
}

/// The message with `id` among the complete events of an event stream.
fn sse_message(body: &[u8], id: u64) -> Option<Value> {
    let text = String::from_utf8_lossy(body).replace("\r\n", "\n");
    let mut events: Vec<&str> = text.split("\n\n").collect();
    // The last piece is an event still on its way.
    events.pop();
    events.into_iter().find_map(|event| {
        let data: Vec<&str> = event
            .lines()
            .filter_map(|l| l.strip_prefix("data:"))
            .map(|d| d.strip_prefix(' ').unwrap_or(d))
            .collect();
        let message: Value = serde_json::from_str(&data.join("\n")).ok()?;
        (message["id"].as_u64() == Some(id)).then_some(message)
    })
}

/// What has arrived of a reply, once it is enough to answer: the status,
/// the session, and the message with `id` (none is waited for without one).
fn parse_reply(raw: &[u8], id: Option<u64>, eof: bool) -> Result<Option<Reply>, Fail> {
    let Some(head_end) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return if eof {
            Err(fail("The server did not answer HTTP"))
        } else {
            Ok(None)
        };
    };
    let head = String::from_utf8_lossy(&raw[..head_end]);
    let mut lines = head.split("\r\n");
    let status: u16 = lines
        .next()
        .filter(|l| l.starts_with("HTTP/"))
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|c| c.parse().ok())
        .ok_or_else(|| fail("The server did not answer HTTP"))?;
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let session = headers.get("mcp-session-id").cloned();
    let done = |message| {
        Ok(Some(Reply {
            status,
            session: session.clone(),
            message,
        }))
    };
    let Some(id) = id.filter(|_| (200..300).contains(&status)) else {
        return done(None);
    };
    let raw_body = &raw[head_end + 4..];
    let chunked = headers
        .get("transfer-encoding")
        .is_some_and(|t| t.to_ascii_lowercase().contains("chunked"));
    let (body, complete) = if chunked {
        dechunk(raw_body).ok_or_else(|| fail("The server sent a broken reply"))?
    } else if let Some(length) = headers
        .get("content-length")
        .and_then(|l| l.parse::<usize>().ok())
    {
        (
            raw_body[..raw_body.len().min(length)].to_vec(),
            raw_body.len() >= length,
        )
    } else {
        (raw_body.to_vec(), eof)
    };
    let complete = complete || eof;
    let stream = headers
        .get("content-type")
        .is_some_and(|t| t.contains("text/event-stream"));
    if stream {
        if let Some(message) = sse_message(&body, id) {
            return done(Some(message));
        }
        return if complete {
            Err(fail("The server's event stream ended without an answer"))
        } else {
            Ok(None)
        };
    }
    if !complete {
        return Ok(None);
    }
    match serde_json::from_slice::<Value>(&body) {
        Ok(message) if message["id"].as_u64() == Some(id) => done(Some(message)),
        Ok(_) => Err(fail("The server answered with another message")),
        Err(_) => Err(fail("The server did not answer with JSON")),
    }
}

/// POST `message` and read the reply, within `deadline`.
fn post(
    to: &Target,
    headers: &[(String, String)],
    message: &Value,
    deadline: Instant,
    limit: Duration,
) -> Result<Reply, Fail> {
    let host = to.host.as_str();
    let addrs = (host, to.port)
        .to_socket_addrs()
        .map_err(|_| fail(format!("Could not find {host}")))?;
    let mut tcp = None;
    let mut last = None;
    for addr in addrs {
        if Instant::now() >= deadline {
            break;
        }
        match TcpStream::connect_timeout(&addr, left(deadline)) {
            Ok(stream) => {
                tcp = Some(stream);
                break;
            }
            Err(e) => last = Some(e),
        }
    }
    let tcp = match (tcp, last) {
        (Some(t), _) => t,
        (None, Some(e)) if e.kind() == io::ErrorKind::TimedOut => {
            return Err(timed_out(limit, host));
        }
        (None, Some(e)) if e.kind() == io::ErrorKind::ConnectionRefused => {
            return Err(fail(format!(
                "Nothing answers at {host}:{} (connection refused)",
                to.port
            )));
        }
        (None, Some(e)) => return Err(fail(format!("Could not reach {host}: {e}"))),
        (None, None) => return Err(timed_out(limit, host)),
    };
    let timer = tcp
        .try_clone()
        .map_err(|e| fail(format!("Could not reach {host}: {e}")))?;
    let mut conn: Box<dyn Conn> = if to.tls {
        let name = ServerName::try_from(to.host.clone())
            .map_err(|_| fail(format!("{host} is not a host name")))?;
        let tls = ClientConnection::new(crate::transport::tls_config(), name)
            .map_err(|e| fail(format!("Could not start TLS with {host}: {e}")))?;
        Box::new(StreamOwned::new(tls, tcp))
    } else {
        Box::new(tcp)
    };
    let body = message.to_string();
    let authority = match (to.tls, to.port) {
        (true, 443) | (false, 80) => host.to_string(),
        _ if host.contains(':') => format!("[{host}]:{}", to.port),
        _ => format!("{host}:{}", to.port),
    };
    let mut head = format!(
        "POST {} HTTP/1.1\r\nHost: {authority}\r\nUser-Agent: perch\r\nContent-Type: application/json\r\n\
         Accept: application/json, text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n",
        to.path,
        body.len()
    );
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    let _ = timer.set_write_timeout(Some(left(deadline)));
    let io_fail = |e: io::Error| match e.kind() {
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut => timed_out(limit, host),
        _ if e.to_string().contains("certificate") || e.to_string().contains("Certificate") => {
            fail(format!("{host}'s certificate is not trusted: {e}"))
        }
        _ => fail(format!("Lost the connection to {host}: {e}")),
    };
    conn.write_all(head.as_bytes())
        .and_then(|()| conn.write_all(body.as_bytes()))
        .and_then(|()| conn.flush())
        .map_err(io_fail)?;
    let id = message["id"].as_u64();
    let mut raw = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        if Instant::now() >= deadline {
            return Err(timed_out(limit, host));
        }
        let _ = timer.set_read_timeout(Some(left(deadline)));
        let eof = match conn.read(&mut chunk) {
            Ok(0) => true,
            Ok(n) => {
                raw.extend_from_slice(&chunk[..n]);
                false
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            // A server that closes without TLS close_notify has still sent all.
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => true,
            Err(e) => return Err(io_fail(e)),
        };
        if raw.len() > MAX_READ {
            return Err(fail("The server's reply is over 4 MiB"));
        }
        if let Some(reply) = parse_reply(&raw, id, eof)? {
            return Ok(reply);
        }
        if eof {
            return Err(fail("The server closed the connection without an answer"));
        }
    }
}

/// A status that is not a success, said plainly.
fn http_status(status: u16, server: &McpServer) -> Result<(), Fail> {
    match status {
        200..=299 => Ok(()),
        401 if server.headers.is_empty() => Err(Fail {
            status: Status::SignIn,
            reason: "It asks to sign in".into(),
        }),
        401 => Err(fail("It refused the headers set here (HTTP 401)")),
        403 => Err(fail("Access denied (HTTP 403)")),
        404 | 405 => Err(fail(format!(
            "No MCP server at this address (HTTP {status})"
        ))),
        _ => Err(fail(format!("The server answered HTTP {status}"))),
    }
}

fn http(
    server: &McpServer,
    url: &str,
    deadline: Instant,
    limit: Duration,
) -> Result<Vec<Tool>, Fail> {
    let to = target(url).ok_or_else(|| fail("The URL is not an http(s) address"))?;
    let mut headers: Vec<(String, String)> = server
        .headers
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let reply = post(&to, &headers, &initialize(), deadline, limit)?;
    http_status(reply.status, server)?;
    let init = reply
        .message
        .ok_or_else(|| fail("The server did not answer initialize"))?;
    let tools_offered = check_init(&init)?;
    if let Some(session) = reply
        .session
        .filter(|s| s.bytes().all(|b| b.is_ascii_graphic()))
    {
        headers.push(("Mcp-Session-Id".into(), session));
    }
    let version = init["result"]["protocolVersion"]
        .as_str()
        .filter(|v| v.len() <= 32 && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        .unwrap_or(PROTOCOL)
        .to_string();
    headers.push(("MCP-Protocol-Version".into(), version));
    // A notification gets 202 and no body; one that fails is not fatal yet.
    let _ = post(&to, &headers, &initialized(), deadline, limit);
    let mut tools = Vec::new();
    if !tools_offered {
        return Ok(tools);
    }
    let mut cursor: Option<String> = None;
    for page in 0..MAX_PAGES as u64 {
        let reply = post(
            &to,
            &headers,
            &tools_list(2 + page, cursor.as_deref()),
            deadline,
            limit,
        )?;
        http_status(reply.status, server)?;
        let message = reply
            .message
            .ok_or_else(|| fail("The server did not answer tools/list"))?;
        cursor = read_tools(&message, &mut tools)?;
        if cursor.is_none() {
            break;
        }
    }
    Ok(tools)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::net::TcpListener;
    use std::path::Path;

    use super::*;

    /// A fake MCP server: a shell script run by /bin/sh (never executed
    /// straight from a file just written, which can fail with "text file busy").
    fn script(dir: &Path, name: &str, body: &str) -> Vec<String> {
        std::fs::create_dir_all(dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, body).unwrap();
        vec!["/bin/sh".into(), path.display().to_string()]
    }

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("perch-mcp-probe-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn command(command: Vec<String>, env: &[(&str, &str)]) -> McpServer {
        McpServer {
            name: "fake".into(),
            command,
            env: env
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            ..McpServer::default()
        }
    }

    const FAKE: &str = r#"
read -r init
case "$init" in *'"initialize"'*) ;; *) echo "no initialize" >&2; exit 3;; esac
if [ "$FAKE_TOKEN" != "tok-123456" ]; then echo "bad token" >&2; exit 2; fi
pwd > "$FAKE_PWD"
echo "a log line, not JSON"
printf '%s\n' '{"jsonrpc":"2.0","method":"notifications/message","params":{}}'
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"fake","version":"1"}}}'
read -r note
read -r list
case "$list" in *'"tools/list"'*) ;; *) exit 4;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"echo","description":"Say it back\n\nLonger text for the model"},{"name":"add","description":"Add two numbers"}],"nextCursor":"p2"}}'
read -r list
case "$list" in *'"cursor":"p2"'*) ;; *) exit 5;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"tools":[{"name":"leak","description":"Uses tok-123456 to sign in"}]}}'
read -r rest
"#;

    #[test]
    fn a_command_server_lists_its_tools_over_pages_without_its_secrets() {
        let dir = scratch("ok");
        let folder = dir.join("project");
        std::fs::create_dir_all(&folder).unwrap();
        let pwd = dir.join("pwd").display().to_string();
        let mut server = command(
            script(&dir, "fake.sh", FAKE),
            &[("FAKE_TOKEN", "tok-123456"), ("FAKE_PWD", &pwd)],
        );
        server.projects = vec![folder.clone()];
        let probe = probe(&server, TIMEOUT);
        assert_eq!(probe.status, Status::Connected, "{}", probe.reason);
        let names: Vec<&str> = probe.tools.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, ["echo", "add", "leak"]);
        // Only the first line of a description; never a secret value.
        assert_eq!(probe.tools[0].description, "Say it back");
        assert_eq!(probe.tools[2].description, "Uses … to sign in");
        // It runs in its first folder.
        let ran_in = std::fs::read_to_string(&pwd).unwrap();
        assert_eq!(Path::new(ran_in.trim()), folder.canonicalize().unwrap());
        assert!(probe.took_ms < 10_000 && probe.checked_ms > 0);
    }

    #[test]
    fn a_server_that_exits_says_why_without_the_secret() {
        let dir = scratch("exit");
        let server = command(
            script(
                &dir,
                "exit.sh",
                "echo 'starting' >&2\necho \"boom: $FAKE_TOKEN was refused\" >&2\nexit 7\n",
            ),
            &[("FAKE_TOKEN", "tok-secret-9")],
        );
        let probe = probe(&server, TIMEOUT);
        assert_eq!(probe.status, Status::Failing);
        assert_eq!(
            probe.reason,
            "Exited at start (code 7): boom: … was refused"
        );
        assert!(probe.tools.is_empty());
    }

    #[test]
    fn a_server_that_hangs_is_stopped_with_its_whole_group() {
        let dir = scratch("hang");
        let pidfile = dir.join("child.pid");
        let server = command(
            script(
                &dir,
                "hang.sh",
                &format!(
                    "sleep 30 &\necho $! > '{}'\nread -r init\nsleep 30\n",
                    pidfile.display()
                ),
            ),
            &[],
        );
        let start = Instant::now();
        let probe = probe(&server, Duration::from_secs(1));
        assert!(
            start.elapsed() < Duration::from_secs(4),
            "{:?}",
            start.elapsed()
        );
        assert_eq!(probe.status, Status::Failing);
        assert_eq!(probe.reason, "Started but did not answer within 1 s");
        // The background child was in the server's group: it is gone too.
        let pid: i32 = std::fs::read_to_string(&pidfile)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let gone = (0..200).any(|_| {
            let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
            let state = stat
                .rsplit(')')
                .next()
                .unwrap_or("")
                .split_whitespace()
                .next();
            if stat.is_empty() || state == Some("Z") {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
            false
        });
        assert!(gone, "pid {pid} still runs");
    }

    #[test]
    fn output_is_capped_and_a_missing_program_is_named() {
        let dir = scratch("flood");
        let server = command(
            script(&dir, "flood.sh", "head -c 3000000 /dev/zero | tr '\\0' a\n"),
            &[],
        );
        let probe_flood = probe(&server, TIMEOUT);
        assert_eq!(probe_flood.status, Status::Failing);
        assert_eq!(probe_flood.reason, "Wrote a line longer than 1 MiB");
        let missing = command(vec!["/nonexistent/perch-test-mcp".into()], &[]);
        let probe = probe(&missing, TIMEOUT);
        assert_eq!(probe.reason, "/nonexistent/perch-test-mcp was not found");
    }

    /// A tiny HTTP MCP server on this machine: `answer` gets each request
    /// (head and body) and returns the raw reply, or None to never answer.
    fn http_server(
        answer: impl Fn(&str, &str) -> Option<String> + Send + 'static,
    ) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut raw = Vec::new();
                let mut chunk = [0u8; 4096];
                let (head, body) = loop {
                    let n = stream.read(&mut chunk).unwrap_or(0);
                    if n == 0 {
                        break (String::new(), String::new());
                    }
                    raw.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&raw).into_owned();
                    if let Some((head, body)) = text.split_once("\r\n\r\n") {
                        let length: usize = head
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|v| v.trim().parse().unwrap())
                            })
                            .unwrap_or(0);
                        if body.len() >= length {
                            break (head.to_string(), body.to_string());
                        }
                    }
                };
                log.lock().unwrap().push(format!("{head}\r\n\r\n{body}"));
                match answer(&head, &body) {
                    Some(reply) => {
                        let _ = stream.write_all(reply.as_bytes());
                    }
                    None => std::thread::sleep(Duration::from_secs(5)),
                }
            }
        });
        (url, seen)
    }

    fn url_server(url: &str, headers: &[(&str, &str)]) -> McpServer {
        McpServer {
            name: "remote".into(),
            url: Some(url.into()),
            headers: headers
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect::<BTreeMap<_, _>>(),
            ..McpServer::default()
        }
    }

    #[test]
    fn a_url_server_answers_json_then_an_event_stream_in_one_session() {
        let (url, seen) = http_server(|_, body| {
            Some(if body.contains("\"initialize\"") {
                let body = r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"f","version":"1"}}}"#;
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: sess-1\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
            } else if body.contains("notifications/initialized") {
                "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\n\r\n".into()
            } else {
                let event = "event: message\r\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"search\",\"description\":\"Find things\"}]}}\r\n\r\n";
                let (a, b) = event.split_at(20);
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{a}\r\n{:x}\r\n{b}\r\n0\r\n\r\n",
                    a.len(),
                    b.len()
                )
            })
        });
        let server = url_server(&url, &[("Authorization", "Bearer hdr-777")]);
        let probe = probe(&server, TIMEOUT);
        assert_eq!(probe.status, Status::Connected, "{}", probe.reason);
        assert_eq!(
            probe.tools,
            vec![Tool {
                name: "search".into(),
                description: "Find things".into()
            }]
        );
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 3, "{seen:?}");
        assert!(
            seen.iter()
                .all(|r| r.contains("Authorization: Bearer hdr-777"))
        );
        assert!(!seen[0].contains("Mcp-Session-Id"));
        assert!(
            seen[2].contains("Mcp-Session-Id: sess-1")
                && seen[2].contains("MCP-Protocol-Version: 2025-03-26")
        );
    }

    #[test]
    fn a_401_asks_to_sign_in_unless_headers_were_set() {
        let (url, _) = http_server(|_, _| {
            Some("HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Bearer\r\nContent-Length: 0\r\n\r\n".into())
        });
        let probe_plain = probe(&url_server(&url, &[]), TIMEOUT);
        assert_eq!(probe_plain.status, Status::SignIn);
        let probe_header = probe(
            &url_server(&url, &[("Authorization", "Bearer x-1234")]),
            TIMEOUT,
        );
        assert_eq!(probe_header.status, Status::Failing);
        assert_eq!(
            probe_header.reason,
            "It refused the headers set here (HTTP 401)"
        );
    }

    #[test]
    fn a_silent_or_missing_url_server_fails_in_time() {
        let (url, _) = http_server(|_, _| None);
        let start = Instant::now();
        let probe_silent = probe(&url_server(&url, &[]), Duration::from_secs(1));
        assert!(start.elapsed() < Duration::from_secs(4));
        assert_eq!(probe_silent.reason, "127.0.0.1 did not answer within 1 s");
        // A port nothing listens on.
        let free = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let probe_closed = probe(
            &url_server(&format!("http://127.0.0.1:{free}/mcp?key=q-secret-55"), &[]),
            TIMEOUT,
        );
        assert_eq!(probe_closed.status, Status::Failing);
        assert!(
            probe_closed.reason.contains("connection refused"),
            "{}",
            probe_closed.reason
        );
        assert!(!probe_closed.reason.contains("q-secret-55"));
    }

    #[test]
    fn urls_split_into_host_port_and_path() {
        let t = target("https://mcp.example.test/v1?x=1#frag").unwrap();
        assert!(t.tls && t.host == "mcp.example.test" && t.port == 443 && t.path == "/v1?x=1");
        let t = target("http://[::1]:8080").unwrap();
        assert!(!t.tls && t.host == "::1" && t.port == 8080 && t.path == "/");
        assert!(target("ftp://x/y").is_none() && target("http://:80/").is_none());
    }

    #[test]
    fn a_kept_result_is_dropped_when_the_config_changes() {
        let probes = Probes::default();
        let mut server = command(vec!["x".into()], &[]);
        let result = Probe {
            status: Status::Connected,
            reason: String::new(),
            tools: vec![],
            checked_ms: 1,
            took_ms: 1,
        };
        probes.put(&server, result);
        server.disabled = true;
        server.agents = vec!["claude".into()];
        assert!(probes.get(&server).is_some(), "on/off and agents keep it");
        server.command.push("--flag".into());
        assert!(probes.get(&server).is_none());
    }
}
