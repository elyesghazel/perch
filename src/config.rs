//! Config file (~/.config/perch/config.toml). Every field has a default, so an
//! empty or partial file is fine. The settings overlay writes it back.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

use ratatui::style::Color;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    /// Prefix key, tmux style. Press it, then a key from [keys.prefix].
    pub prefix: String,
    /// Preset started for new workspaces and splits.
    pub default_preset: String,
    /// New splits start in the cwd of the focused pane.
    pub inherit_cwd: bool,
    /// Lines of scrollback kept per pane.
    pub scrollback: usize,
    /// Mouse: click to focus, wheel to scroll, forwarded to apps that ask for it.
    pub mouse: bool,
    /// Ask the outer terminal for the kitty keyboard protocol (shift+enter etc.).
    pub keyboard_enhancement: bool,
    /// Close a pane when its process exits with status 0.
    pub close_on_clean_exit: bool,
    /// Show each hotkey you press as a caption, for screencasts and demos.
    pub show_keys: bool,
    /// Ask before closing a pane or quitting the TUI.
    pub confirm_close: bool,
    pub sidebar: SidebarConfig,
    pub rings: RingConfig,
    pub notify: NotifyConfig,
    pub agents: AgentsConfig,
    pub schedules: ScheduleConfig,
    pub watchers: WatcherConfig,
    pub server: ServerConfig,
    pub connector: ConnectorConfig,
    pub dictation: DictationConfig,
    pub speech: SpeechConfig,
    pub small_model: SmallModelConfig,
    pub worktrees: WorktreesConfig,
    pub chats: ChatsConfig,
    pub scratch: ScratchConfig,
    pub theme: Theme,
    pub presets: Vec<Preset>,
    /// MCP servers handed to Claude and Codex agent panes (#84).
    pub mcp: Vec<McpServer>,
    pub skills: SkillsConfig,
    pub keys: Keys,
}

/// Optional text generation on the daemon (#88). The credential stays in
/// a private file; the client sees only the model and provider.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SmallModelConfig {
    pub provider: SmallModelProvider,
    pub model: String,
    pub base_url: Option<String>,
    pub api_key_file: Option<PathBuf>,
    pub allow_loopback_http: bool,
    pub thread_titles: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SmallModelProvider {
    Anthropic,
    #[serde(rename = "openai")]
    OpenAi,
    #[serde(rename = "openrouter")]
    OpenRouter,
    #[default]
    Compatible,
}

/// One `[[mcp]]` server (#84): a command (stdio) or a URL (streamable HTTP).
/// `env` and `headers` hold secrets: write-only, never sent to a client.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct McpServer {
    pub name: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub command: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub headers: BTreeMap<String, String>,
    /// Folders it is used in (and below); empty = every folder.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub projects: Vec<PathBuf>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub disabled: bool,
    /// The agents it goes to, `claude` and `codex` (#344); empty = both, as
    /// before the list existed.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub agents: Vec<String>,
}

/// `[skills]` (#84): skills left out of the composer's slash menu.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SkillsConfig {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub hidden: Vec<String>,
}

/// `[watchers]` (#30).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct WatcherConfig {
    /// Watcher items running at once, over all watchers.
    pub max_concurrent: usize,
    /// The GitHub CLI.
    pub gh: String,
}

impl Default for WatcherConfig {
    fn default() -> Self {
        Self {
            max_concurrent: 2,
            gh: "gh".into(),
        }
    }
}

/// Scheduled agents (#26).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ScheduleConfig {
    /// Scheduled runs going at once; a run beyond it is skipped.
    pub max_concurrent: usize,
    /// A run missed while perch was down still starts (once) when perch
    /// comes back within this many seconds of it (at most a day).
    pub missed_grace_secs: u64,
}

impl Default for ScheduleConfig {
    fn default() -> Self {
        Self {
            max_concurrent: 2,
            missed_grace_secs: 3600,
        }
    }
}

/// The remote connector (#39): MCP over HTTP for Claude web or ChatGPT. Only
/// `perch serve` opens it. Read at daemon start.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ConnectorConfig {
    /// Its own loopback listener, e.g. "127.0.0.1:7879". Off when unset.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listen: Option<String>,
    /// The https URL clients reach it under.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public_url: Option<String>,
    /// Hosts a sign-in may return to, besides claude.ai, claude.com and
    /// chatgpt.com.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub redirect_hosts: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ServerConfig {
    /// Stop the daemon after the last pane is closed.
    pub exit_when_empty: bool,
    /// Loopback TCP listener for paired devices, e.g. "127.0.0.1:7878". Off when
    /// unset. Only `perch serve` opens it, never the auto-started daemon, and only
    /// on a loopback address: remote access goes through `tailscale serve`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listen: Option<String>,
    /// The URL clients use to reach the listener, e.g. the `tailscale serve`
    /// https URL. Its host and origin are allowed, and pairing QR codes use it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public_url: Option<String>,
    /// Extra `Host` values (host:port) the listener accepts, against DNS rebinding.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub allowed_hosts: Vec<String>,
    /// Extra browser origins allowed to open a WebSocket, e.g. "tauri://localhost".
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub allowed_origins: Vec<String>,
    /// Largest file a client may upload into an agent pane's folder, in MiB.
    pub max_upload_mb: u64,
    /// Largest file a client may download from an agent pane's folder, in MiB.
    pub max_download_mb: u64,
    /// How other devices reach the listener, set from Settings or `perch remote`
    /// (#64). Unset: remote access is off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote: Option<RemoteMethod>,
    /// The `tailscale` binary. Unset: looked up on `PATH`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tailscale: Option<PathBuf>,
    /// The HTTPS port `tailscale serve` uses for perch.
    pub tailscale_https_port: u16,
    /// Let `listen` be a non-loopback address. Never read from or written to
    /// the config file: the daemon sets it from `PERCH_ALLOW_NON_LOOPBACK_LISTEN=1`
    /// at start, which only the container image does (#59).
    #[serde(skip)]
    pub allow_non_loopback_listen: bool,
}

/// How other devices reach the loopback listener (#64). perch never binds a
/// non-loopback address: both methods put something in front of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RemoteMethod {
    /// perch runs `tailscale serve` with HTTPS to the listener.
    Tailscale,
    /// Only the loopback listener, for a reverse proxy the user runs.
    Loopback,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            exit_when_empty: true,
            listen: None,
            public_url: None,
            allowed_hosts: Vec::new(),
            allowed_origins: Vec::new(),
            max_upload_mb: 25,
            max_download_mb: 100,
            remote: None,
            tailscale: None,
            tailscale_https_port: 443,
            allow_non_loopback_listen: false,
        }
    }
}

/// Local text to speech. Configure an absolute voice model path for piper,
/// or a command that reads plain text on stdin and writes a WAV to {audio}.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SpeechConfig {
    pub voice: Option<PathBuf>,
    pub command: Vec<String>,
}

/// Dictation (#63): speech to text on the daemon's host. Read at daemon start,
/// and only from this file: no client can change what runs.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DictationConfig {
    pub enabled: bool,
    /// The speech engine as an argument list (never run through a shell). It
    /// gets `{audio}` (a 16 kHz mono WAV), `{model}` (the model file), `{size}`
    /// and `{language}` filled in, and prints the text. Empty: `whisper-cli`
    /// from whisper.cpp.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub command: Vec<String>,
    /// Where `ggml-<size>.bin` Whisper models lie. Unset:
    /// `~/.local/share/perch/whisper`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models_dir: Option<PathBuf>,
    /// The longest recording taken, in seconds (at most 600).
    pub max_seconds: u64,
}

impl Default for DictationConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            command: Vec::new(),
            models_dir: None,
            max_seconds: 300,
        }
    }
}

/// Git worktrees perch creates for workspaces (#40). Read at daemon start.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct WorktreesConfig {
    /// Where new worktrees go. Absolute: `<dir>/<repo>/<branch>`. Relative:
    /// `<repo>/<dir>/<branch>`, inside the repository (add it to
    /// `.gitignore`). Unset: `<repo>.worktrees/<branch>` next to the repository.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dir: Option<PathBuf>,
    /// Keys perch may import from a trusted worktree's root .env. An empty
    /// list leaves dotenv loading to the project.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub env_keys: Vec<String>,
}

/// `[scratch]` (#113): the per-thread folder agents keep temporary files in
/// (`PERCH_SCRATCH`). Both keys are read where they are used.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ScratchConfig {
    /// Remove a thread's scratch folder when nothing in it changed for this
    /// many days. 0 keeps it until the thread is purged or archived.
    pub keep_days: u32,
    /// Most MiB all scratch folders of this daemon may hold together. Past
    /// it perch refuses its own scratch writes and tells the thread.
    pub max_mb: u64,
}

impl Default for ScratchConfig {
    fn default() -> Self {
        Self {
            keep_days: 30,
            max_mb: 1024,
        }
    }
}

/// `[chats]` (#111): where a "No folder" chat gets its own empty folder.
/// Read from config.toml only: no client sets it.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ChatsConfig {
    /// Absolute, or starting with `~/`. Unset: `~/perch/chats`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dir: Option<PathBuf>,
}

impl ChatsConfig {
    /// The chats folder with `~` expanded, or why there is none (a relative
    /// path would depend on the daemon's own folder).
    pub fn resolved(&self) -> Result<PathBuf, String> {
        let home = || dirs::home_dir().ok_or_else(|| "no home folder for [chats] dir".to_string());
        let Some(dir) = &self.dir else {
            return Ok(home()?.join("perch").join("chats"));
        };
        let dir = if dir == Path::new("~") {
            home()?
        } else if let Ok(rest) = dir.strip_prefix("~") {
            home()?.join(rest)
        } else {
            dir.clone()
        };
        if !dir.is_absolute() {
            return Err(format!(
                "[chats] dir must be absolute or start with ~/: {}",
                dir.display()
            ));
        }
        // Chats move out of this folder by name: never the home folder or /.
        if dir.parent().is_none() || dirs::home_dir().is_some_and(|h| h == dir) {
            return Err(format!(
                "[chats] dir must be a folder of its own, not {}",
                dir.display()
            ));
        }
        Ok(dir)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SidebarConfig {
    pub visible: bool,
    pub width: u16,
    /// "left" or "right"
    pub position: String,
    pub show_cwd: bool,
    pub show_branch: bool,
    pub show_message: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct RingConfig {
    /// Animate the attention ring.
    pub pulse: bool,
    /// Clear a ring as soon as you focus the pane (otherwise on first keypress).
    pub clear_on_focus: bool,
    /// Ring on terminal bell (BEL).
    pub on_bell: bool,
    /// Ring on OSC 9 / 99 / 777 desktop notifications from the app.
    pub on_osc: bool,
    /// Ring when an agent pane goes quiet (for agents without hooks).
    pub on_idle: bool,
    /// Seconds of silence after output before an agent counts as idle.
    pub idle_secs: u64,
    /// Process names treated as agents for idle detection.
    pub agents: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct NotifyConfig {
    /// Forward rings to the outer terminal so it can raise a desktop
    /// notification, also across ssh: "osc9", "osc777", "osc99", "bell", "none".
    pub terminal: String,
    /// Only forward terminal notifications while the pane is not focused.
    pub only_unfocused: bool,
    /// Optional shell command run by the daemon on every ring, even when detached.
    /// Gets PERCH_TITLE, PERCH_MESSAGE, PERCH_RING_KIND, PERCH_NOTICE,
    /// PERCH_NOTIFY_SOUND, PERCH_PANE and PERCH_WORKSPACE.
    pub command: String,
    /// An ntfy topic URL (https) the daemon posts every ring to (#35).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ntfy_url: Option<String>,
    /// A bearer token for `ntfy_url`. Never sent to clients.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ntfy_token: Option<String>,
    /// Notify when an agent finishes its turn (#85).
    pub finished: bool,
    /// Notify when an agent needs you: a question, a permission, a bell.
    pub needs_you: bool,
    /// Notify when an agent or a pane fails (exit code, failed turn).
    pub failed: bool,
    /// Notifications make a sound (phones, desktop and browser).
    pub sound: bool,
}

impl NotifyConfig {
    /// Whether rings of this notice kind ("done", "attention", "failed")
    /// go out at all (#85).
    pub fn wants(&self, notice: &str) -> bool {
        match notice {
            "done" => self.finished,
            "failed" => self.failed,
            _ => self.needs_you,
        }
    }
}

/// Agents driving perch themselves (the `perch mcp` tools and `perch spawn`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentsConfig {
    /// Give Claude panes the perch tools (spawn, list, read, send, wait, close).
    pub enabled: bool,
    /// Preset a spawned agent runs when the caller names none.
    pub preset: String,
    /// Most spawned agents alive at once, across all workspaces.
    pub max_agents: usize,
    /// Panes per workspace before spawned agents go to an overflow workspace.
    pub max_per_workspace: usize,
    /// How deep agents may nest (an agent spawning agents that spawn agents).
    pub max_depth: usize,
    /// Let agents read and type into any pane, not only the ones they spawned.
    pub control_any: bool,
    /// Ask before an agent's spawn/send/close tool call (Claude's own permission prompt).
    pub ask_before_spawn: bool,
    /// Providers an agent pane continues on, in order, when its provider
    /// stops at a usage limit (e.g. `["codex"]`). Empty (the default): the
    /// pane only offers it. On, the transcript of the conversation, including
    /// tool output the old provider saw (file contents, command output),
    /// goes to the other vendor as soon as a limit hits, without a click.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub fallback: Vec<String>,
    /// Resume an agent parked at a usage limit once the limit resets (#31),
    /// when the provider said when; otherwise the pane offers "Resume now".
    pub auto_resume: bool,
    /// Seconds after the reported reset before perch resumes (30 to 3600).
    pub resume_margin_secs: u64,
    /// Context use, in percent, from which an agent pane offers "Continue in
    /// new thread" (#57): a short brief the agent writes, to start a fresh
    /// thread from. 0 turns the offer off; values over 100 count as 100.
    pub handoff_at: u8,
    /// Settle or archive idle agent threads after this many days. Zero disables each rule.
    pub settle_after_days: u16,
    pub archive_after_days: u16,
    /// Turns mentioned profiles may start for each other before the room
    /// waits for you (#36). 0: only you bring agents in; at most 20.
    pub room_turns: u8,
    /// Name a new thread from its first message (#150): with `[small_model]`
    /// when its `thread_titles` is on, else with a one-shot `claude -p` on
    /// the user's login; the message's first words when that fails.
    pub auto_title: bool,
    /// Give top-level threads a person started tools to search and read
    /// other threads and to propose a new thread or settling or archiving
    /// one, each confirmed in the inbox (#186). Off by default.
    pub thread_access: bool,
    /// The Home assistant thread, as the app shows it: on, off, or unset,
    /// where the app keeps it on only while a Home thread already exists.
    /// Explicitly off also stops Home's wake-ups.
    pub home: Option<bool>,
    pub home_wakes: bool,
    pub home_approval_minutes: u32,
    pub home_morning: String,
    /// With `thread_access`: archived threads can be searched and read too.
    pub thread_access_archived: bool,
    /// Treat every folder as trusted when an agent starts: its project
    /// settings (hooks, permission rules, MCP servers) load without a click.
    /// Off by default: a cloned repository can then run code through them.
    pub trust_all_folders: bool,
}

impl AgentsConfig {
    /// `handoff_at` as a percentage, or None when the offer is off.
    pub fn continue_at(&self) -> Option<u8> {
        (self.handoff_at > 0).then_some(self.handoff_at.min(100))
    }

    /// Home writes updates on events: wake-ups are on and Home is not off.
    pub fn wakes_home(&self) -> bool {
        self.home_wakes && self.home != Some(false)
    }
}

impl Default for AgentsConfig {
    fn default() -> Self {
        AgentsConfig {
            enabled: true,
            preset: "claude".into(),
            max_agents: 12,
            max_per_workspace: 6,
            max_depth: 2,
            control_any: false,
            ask_before_spawn: true,
            fallback: Vec::new(),
            auto_resume: true,
            resume_margin_secs: 60,
            handoff_at: 70,
            settle_after_days: 0,
            archive_after_days: 0,
            room_turns: 4,
            auto_title: true,
            thread_access: false,
            home: None,
            home_wakes: false,
            home_approval_minutes: 15,
            home_morning: "08:00".into(),
            thread_access_archived: false,
            trust_all_folders: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Theme {
    /// "dark" or "light": which set of the web client's colour tokens.
    pub variant: String,
    /// Colours below: empty follows the variant's token.
    pub accent: String,
    pub attention: String,
    pub working: String,
    pub done: String,
    pub error: String,
    pub muted: String,
    pub border: String,
    pub sidebar_bg: String,
    pub status_bg: String,
    /// "rounded", "plain", "thick", "double"
    pub border_style: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Preset {
    pub name: String,
    /// Empty = $SHELL.
    #[serde(default)]
    pub command: Vec<String>,
    /// Launch claude with perch hooks (`--settings`), so rings come from
    /// Claude Code itself instead of heuristics.
    #[serde(default)]
    pub claude_hooks: bool,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// Run as a structured agent pane with this provider ("claude", "codex"
    /// or "acp") instead of a terminal; `command` is then the agent's program
    /// (for codex only the program, e.g. a full path; perch adds `app-server`;
    /// for acp the agent's whole ACP command, e.g. `["opencode", "acp"]`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// Agent panes: `--model`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Agent panes: the permission mode. Claude: `--permission-mode` (default,
    /// acceptEdits or plan). Codex: default, untrusted or read-only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    /// Switched off in the Providers tab (#76): nothing new starts from it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub disabled: bool,
    /// Agent panes: extra model ids offered next to the provider's own (#76).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub models: Vec<String>,
    /// An ACP mode the operator has configured and verified asks for
    /// actions. Agent-initiated delegation requires the adapter to offer
    /// this mode and confirm setting it before perch sends the task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acp_delegate_mode: Option<String>,
    /// Tells accounts of one provider apart in the model picker (#174):
    /// `#rrggbb`, set in the Providers tab.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// A colour a preset may carry: `#rrggbb`, nothing a stylesheet could read
/// as anything else.
pub fn color_ok(color: &str) -> bool {
    color.len() == 7 && color.starts_with('#') && color[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Keys {
    /// action = [keys] after the prefix
    pub prefix: BTreeMap<String, Vec<String>>,
    /// action = [keys] without prefix
    pub direct: BTreeMap<String, Vec<String>>,
}

fn map(pairs: &[(&str, &[&str])]) -> BTreeMap<String, Vec<String>> {
    pairs
        .iter()
        .map(|(a, ks)| (a.to_string(), ks.iter().map(|k| k.to_string()).collect()))
        .collect()
}

impl Default for Keys {
    fn default() -> Self {
        Keys {
            prefix: map(&[
                ("new_workspace", &["c"]),
                ("launcher", &["a"]),
                ("split_right", &["|", "%"]),
                ("split_down", &["-", "\""]),
                ("close_pane", &["x"]),
                ("focus_left", &["left", "h"]),
                ("focus_right", &["right", "l"]),
                ("focus_up", &["up", "k"]),
                ("focus_down", &["down", "j"]),
                ("resize_left", &["H", "shift+left"]),
                ("resize_right", &["L", "shift+right"]),
                ("resize_up", &["K", "shift+up"]),
                ("resize_down", &["J", "shift+down"]),
                ("zoom", &["z"]),
                ("next_workspace", &["n"]),
                ("prev_workspace", &["p"]),
                ("next_attention", &["u"]),
                ("inbox", &["i"]),
                ("rename_workspace", &["r", ","]),
                ("settings", &["s"]),
                ("scroll_mode", &["["]),
                ("toggle_sidebar", &["b"]),
                ("focus_sidebar", &["tab", "w"]),
                ("palette", &["ctrl+k"]),
                ("help", &["?"]),
                ("mode_picker", &["m"]),
                ("continue_thread", &["N"]),
                ("home", &["o"]),
                ("detach", &["d"]),
                ("quit", &["q"]),
                ("workspace_1", &["1"]),
                ("workspace_2", &["2"]),
                ("workspace_3", &["3"]),
                ("workspace_4", &["4"]),
                ("workspace_5", &["5"]),
                ("workspace_6", &["6"]),
                ("workspace_7", &["7"]),
                ("workspace_8", &["8"]),
                ("workspace_9", &["9"]),
            ]),
            direct: map(&[
                ("focus_left", &["alt+left"]),
                ("focus_right", &["alt+right"]),
                ("focus_up", &["alt+up"]),
                ("focus_down", &["alt+down"]),
                ("next_attention", &["alt+u"]),
                ("toggle_sidebar", &["f2"]),
                ("palette", &["ctrl+k"]),
                ("workspace_1", &["alt+1"]),
                ("workspace_2", &["alt+2"]),
                ("workspace_3", &["alt+3"]),
                ("workspace_4", &["alt+4"]),
                ("workspace_5", &["alt+5"]),
                ("workspace_6", &["alt+6"]),
                ("workspace_7", &["alt+7"]),
                ("workspace_8", &["alt+8"]),
                ("workspace_9", &["alt+9"]),
            ]),
        }
    }
}

impl Config {
    /// Whether config.toml holds a secret, so it must stay private (0600).
    pub fn has_secrets(&self) -> bool {
        self.notify.ntfy_token.is_some()
            || self.presets.iter().any(|p| !p.env.is_empty())
            || self
                .mcp
                .iter()
                .any(|m| !m.env.is_empty() || !m.headers.is_empty())
    }
}

impl Default for Config {
    fn default() -> Self {
        Config {
            prefix: "ctrl+b".into(),
            default_preset: "shell".into(),
            inherit_cwd: true,
            scrollback: 10_000,
            mouse: true,
            keyboard_enhancement: true,
            close_on_clean_exit: true,
            show_keys: false,
            confirm_close: true,
            sidebar: SidebarConfig::default(),
            rings: RingConfig::default(),
            notify: NotifyConfig::default(),
            agents: AgentsConfig::default(),
            schedules: ScheduleConfig::default(),
            watchers: WatcherConfig::default(),
            server: ServerConfig::default(),
            connector: ConnectorConfig::default(),
            dictation: DictationConfig::default(),
            speech: SpeechConfig::default(),
            small_model: SmallModelConfig::default(),
            worktrees: WorktreesConfig::default(),
            chats: ChatsConfig::default(),
            scratch: ScratchConfig::default(),
            theme: Theme::default(),
            mcp: Vec::new(),
            skills: SkillsConfig::default(),
            presets: vec![
                Preset {
                    name: "shell".into(),
                    command: vec![],
                    claude_hooks: false,
                    env: BTreeMap::new(),
                    ..Preset::default()
                },
                Preset {
                    name: "claude".into(),
                    command: vec!["claude".into()],
                    claude_hooks: true,
                    env: BTreeMap::new(),
                    ..Preset::default()
                },
                Preset {
                    name: "codex".into(),
                    command: vec!["codex".into()],
                    claude_hooks: false,
                    env: BTreeMap::new(),
                    ..Preset::default()
                },
                Preset {
                    name: "claude-agent".into(),
                    command: vec!["claude".into()],
                    agent: Some("claude".into()),
                    permission_mode: Some("default".into()),
                    ..Preset::default()
                },
                Preset {
                    name: "codex-agent".into(),
                    command: vec!["codex".into()],
                    agent: Some("codex".into()),
                    permission_mode: Some("default".into()),
                    ..Preset::default()
                },
                Preset {
                    name: "opencode-agent".into(),
                    command: vec!["opencode".into(), "acp".into()],
                    agent: Some("acp".into()),
                    permission_mode: Some("default".into()),
                    ..Preset::default()
                },
            ],
            keys: Keys::default(),
        }
    }
}

impl Default for SidebarConfig {
    fn default() -> Self {
        SidebarConfig {
            visible: true,
            width: 30,
            position: "left".into(),
            show_cwd: true,
            show_branch: true,
            show_message: true,
        }
    }
}

impl Default for RingConfig {
    fn default() -> Self {
        RingConfig {
            pulse: true,
            clear_on_focus: true,
            on_bell: true,
            on_osc: true,
            on_idle: true,
            idle_secs: 6,
            agents: [
                "claude",
                "codex",
                "gemini",
                "aider",
                "opencode",
                "amp",
                "goose",
                "cursor-agent",
            ]
            .iter()
            .map(|s| s.to_string())
            .collect(),
        }
    }
}

impl Default for NotifyConfig {
    fn default() -> Self {
        NotifyConfig {
            terminal: "osc9".into(),
            only_unfocused: true,
            command: String::new(),
            ntfy_url: None,
            ntfy_token: None,
            finished: true,
            needs_you: true,
            failed: true,
            sound: true,
        }
    }
}

impl Default for Theme {
    fn default() -> Self {
        Theme {
            variant: "dark".into(),
            accent: String::new(),
            attention: String::new(),
            working: String::new(),
            done: String::new(),
            error: String::new(),
            muted: String::new(),
            border: String::new(),
            sidebar_bg: String::new(),
            status_bg: String::new(),
            border_style: "rounded".into(),
        }
    }
}

/// Where the config is saved: $PERCH_CONFIG_DIR or ~/.config/perch.
pub fn config_dir() -> PathBuf {
    if let Some(d) = crate::compat::env_var_os("CONFIG_DIR") {
        return PathBuf::from(d);
    }
    base_config_dir().join("perch")
}

fn base_config_dir() -> PathBuf {
    dirs::config_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn config_path() -> PathBuf {
    config_dir().join("config.toml")
}

/// Where the config is read from: like [`config_path`], but falls back to the
/// legacy dir while the new one does not exist yet.
fn read_config_path() -> PathBuf {
    let new = config_dir();
    if crate::compat::env_var_os("CONFIG_DIR").is_some() {
        return new.join("config.toml");
    }
    let (dir, legacy) = crate::compat::read_config_dir(&base_config_dir(), &new);
    if legacy {
        crate::compat::hint_legacy_config(&dir, &new);
    }
    dir.join("config.toml")
}

pub struct ConfigWriteLock(std::fs::File);

impl Drop for ConfigWriteLock {
    fn drop(&mut self) {
        // A concurrent fork can still hold a copy of the descriptor until
        // exec. Release the lock even while that descriptor is open.
        let _ = self.0.unlock();
    }
}

/// Serialize config read-modify-write across daemons and TUI processes.
pub fn config_write_lock(path: &Path) -> Result<ConfigWriteLock> {
    use std::os::unix::fs::OpenOptionsExt as _;

    let dir = path.parent().context("config path has no parent")?;
    std::fs::create_dir_all(dir)?;
    let lock = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path.with_extension("lock"))
        .context("opening the config write lock")?;
    lock.try_lock()
        .context("config is busy; try saving again")?;
    Ok(ConfigWriteLock(lock))
}

impl Config {
    pub fn load() -> Result<(Config, Option<String>)> {
        Config::load_from(&read_config_path())
    }

    pub fn load_from(path: &Path) -> Result<(Config, Option<String>)> {
        match std::fs::read_to_string(path) {
            Ok(text) => match toml::from_str::<Config>(&text) {
                Ok(c) => Ok((c, None)),
                // A broken config should not lock you out: run on defaults, say why.
                Err(e) => Ok((
                    Config::default(),
                    Some(format!("config error, using defaults: {}", e.message())),
                )),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok((Config::default(), None)),
            Err(e) => Err(e).with_context(|| format!("reading {}", path.display())),
        }
    }

    /// Save the TUI's edits: only the `keys` it changed, edited in place
    /// ([`edit_file`]), so comments, keys perch doesn't know and settings
    /// changed elsewhere since this copy was loaded (the app's Settings,
    /// #173) are kept.
    pub fn save_client_settings(&self, path: &Path, keys: &BTreeSet<String>) -> Result<()> {
        let _lock = config_write_lock(path)?;
        let mut edits = Vec::new();
        for key in keys {
            edits.push((key.as_str(), self.key_value(key)?));
        }
        if !edits.is_empty() {
            edit_file(path, &edits)?;
        }
        Ok(())
    }

    /// The TOML value of the dotted `key`; `None` when it is left out (its
    /// default).
    pub fn key_value(&self, key: &str) -> Result<Option<toml_edit::Value>> {
        let mut value = toml::Value::try_from(self)?;
        for part in key.split('.') {
            match value.get(part) {
                Some(next) => value = next.clone(),
                None => return Ok(None),
            }
        }
        anyhow::ensure!(!value.is_table(), "{key} is a table, not a setting");
        let text = value.to_string();
        Ok(Some(
            text.parse().with_context(|| format!("writing {key}"))?,
        ))
    }

    /// Take the dotted `key` from `from`, leaving every other setting as it
    /// is. Only the keys a client may change live are known here.
    pub fn copy_key(&mut self, from: &Config, key: &str) -> Result<()> {
        match key.split_once('.') {
            None => match key {
                "default_preset" => self.default_preset = from.default_preset.clone(),
                "inherit_cwd" => self.inherit_cwd = from.inherit_cwd,
                "close_on_clean_exit" => self.close_on_clean_exit = from.close_on_clean_exit,
                "scrollback" => self.scrollback = from.scrollback,
                _ => anyhow::bail!("{key} is not a live setting"),
            },
            Some(("agents", field)) => copy_field(&mut self.agents, &from.agents, field)?,
            Some(("rings", field)) => copy_field(&mut self.rings, &from.rings, field)?,
            Some(("notify", "command")) => self.notify.command = from.notify.command.clone(),
            _ => anyhow::bail!("{key} is not a live setting"),
        }
        Ok(())
    }

    pub fn save_to(&self, path: &Path) -> Result<()> {
        self.save_to_mode(path, false)
    }

    /// Write the whole config with [`write_atomic`]: comments and keys perch
    /// doesn't know are not kept. [`edit_file`] keeps them.
    pub fn save_to_mode(&self, path: &Path, private: bool) -> Result<()> {
        let body = toml::to_string_pretty(self)?;
        let body = format!("# perch config - edit here or with prefix + s\n\n{body}");
        write_atomic(path, &body, private)
    }

    /// The preset called `name`, unless it is switched off.
    pub fn preset(&self, name: &str) -> Option<&Preset> {
        self.presets.iter().find(|p| p.name == name && !p.disabled)
    }
}

/// Change single keys of config.toml in place (#173): the user's comments,
/// layout and keys perch doesn't know stay as they are. Each edit is a
/// dotted path (`agents.max_agents`) and the new value, or `None` to remove
/// the key so its default applies. The file must parse before and after;
/// the caller holds [`config_write_lock`]. Returns the config now on disk.
pub fn edit_file(path: &Path, edits: &[(&str, Option<toml_edit::Value>)]) -> Result<Config> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    if let Err(e) = toml::from_str::<Config>(&text) {
        anyhow::bail!("config.toml has an error, fix it first: {}", e.message());
    }
    let mut doc: toml_edit::DocumentMut = text.parse().context("reading config.toml")?;
    for (key, value) in edits {
        let mut parts: Vec<&str> = key.split('.').collect();
        let last = parts.pop().context("empty setting key")?;
        let mut table: &mut dyn toml_edit::TableLike = doc.as_table_mut();
        for part in parts {
            let item = table.entry(part).or_insert(toml_edit::table());
            table = item
                .as_table_like_mut()
                .with_context(|| format!("[{part}] in config.toml is not a table"))?;
        }
        match value {
            None => {
                table.remove(last);
            }
            Some(value) => {
                let mut value = value.clone();
                if let Some(toml_edit::Item::Value(old)) = table.get_mut(last) {
                    // The comment after the old value stays with the new one.
                    *value.decor_mut() = old.decor().clone();
                    *old = value;
                    continue;
                }
                anyhow::ensure!(
                    table.get(last).is_none_or(toml_edit::Item::is_none),
                    "{key} in config.toml is a table, not a value"
                );
                table.insert(last, toml_edit::Item::Value(value));
            }
        }
    }
    let body = doc.to_string();
    let cfg = toml::from_str::<Config>(&body)
        .map_err(|e| anyhow::anyhow!("the change would break config.toml: {}", e.message()))?;
    write_atomic(path, &body, cfg.has_secrets())?;
    Ok(cfg)
}

/// Set `field` of `to` to its value in `from`, through serde, so a section
/// needs no list of its fields here.
fn copy_field<T: Serialize + serde::de::DeserializeOwned>(
    to: &mut T,
    from: &T,
    field: &str,
) -> Result<()> {
    let value = serde_json::to_value(from)?;
    let mut mine = serde_json::to_value(&*to)?;
    let mine_map = mine.as_object_mut().context("not a section")?;
    anyhow::ensure!(
        value.get(field).is_some() || mine_map.contains_key(field),
        "{field} is not a setting"
    );
    match value.get(field) {
        Some(v) => {
            mine_map.insert(field.to_string(), v.clone());
        }
        None => {
            mine_map.remove(field);
        }
    }
    *to = serde_json::from_value(mine)?;
    Ok(())
}

/// `path` with its symlinks followed, to the file they end at (which may
/// not exist yet). A loop of links is an error.
fn resolve_links(path: &Path) -> Result<PathBuf> {
    let mut path = path.to_path_buf();
    for _ in 0..40 {
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.file_type().is_symlink() => {
                let link = std::fs::read_link(&path)?;
                path = match path.parent() {
                    Some(dir) if link.is_relative() => dir.join(link),
                    _ => link,
                };
            }
            _ => return Ok(path),
        }
    }
    anyhow::bail!("{} is a loop of links", path.display())
}

/// Write `body` to `path` atomically: a private temp file in the same
/// folder, synced, then renamed over `path`, so no reader sees half a file
/// (#35). The file keeps its mode; `private` (it holds a secret) makes it
/// 0600 before a single byte is written.
pub fn write_atomic(path: &Path, body: &str, private: bool) -> Result<()> {
    use std::io::Write;
    // A config.toml linked from a dotfiles repo (stow) stays a link: the
    // file it points at is the one replaced.
    let real = resolve_links(path)?;
    let path = real.as_path();
    let dir = path.parent().context("config path has no parent")?;
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        let kept = std::fs::metadata(path).map(|m| m.permissions().mode() & 0o777);
        if private {
            0o600
        } else {
            kept.unwrap_or(0o644)
        }
    };
    let name = path.file_name().context("config path has no file name")?;
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.subsec_nanos());
    let tmp = dir.join(format!(
        ".{}.{}-{nanos}.tmp",
        name.to_string_lossy(),
        std::process::id()
    ));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = (|| -> Result<()> {
        let mut file = options
            .open(&tmp)
            .with_context(|| format!("creating {}", tmp.display()))?;
        file.write_all(body.as_bytes())?;
        file.sync_all()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(mode))?;
        }
        std::fs::rename(&tmp, path)?;
        Ok(())
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

pub fn parse_color(s: &str) -> Color {
    let s = s.trim();
    if let Some(hex) = s.strip_prefix('#')
        && hex.len() == 6
        && let Ok(v) = u32::from_str_radix(hex, 16)
    {
        return Color::Rgb((v >> 16) as u8, (v >> 8) as u8, v as u8);
    }
    if let Ok(i) = s.parse::<u8>() {
        return Color::Indexed(i);
    }
    s.parse::<Color>().unwrap_or(Color::Reset)
}

pub use crate::theme::Palette;

pub fn shorten_path(p: &Path) -> String {
    let s = p.display().to_string();
    if let Ok(home) = std::env::var("HOME") {
        if s == home {
            return "~".into();
        }
        if let Some(rest) = s.strip_prefix(&format!("{home}/")) {
            return format!("~/{rest}");
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_legacy_config_and_saves_to_new_dir() {
        let base = tempfile::tempdir().unwrap();
        let new = base.path().join("perch");
        let legacy = base.path().join("amux");
        std::fs::create_dir(&legacy).unwrap();
        std::fs::write(legacy.join("config.toml"), "default_preset = \"legacy\"\n").unwrap();

        let (dir, is_legacy) = crate::compat::read_config_dir(base.path(), &new);
        assert!(is_legacy);
        let (cfg, warning) = Config::load_from(&dir.join("config.toml")).unwrap();
        assert!(warning.is_none());
        assert_eq!(cfg.default_preset, "legacy");

        cfg.save_to(&new.join("config.toml")).unwrap();
        assert_eq!(
            std::fs::read_to_string(legacy.join("config.toml")).unwrap(),
            "default_preset = \"legacy\"\n"
        );
        let (dir, is_legacy) = crate::compat::read_config_dir(base.path(), &new);
        assert_eq!((dir.as_path(), is_legacy), (new.as_path(), false));
        let (cfg, _) = Config::load_from(&dir.join("config.toml")).unwrap();
        assert_eq!(cfg.default_preset, "legacy");
    }
}

#[cfg(all(test, unix))]
mod save_tests {
    use std::os::unix::fs::PermissionsExt;

    use super::Config;

    #[test]
    fn config_unlocks_even_when_the_descriptor_has_been_copied() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.toml");
        let lock = super::config_write_lock(&path).unwrap();
        let inherited = lock.0.try_clone().unwrap();
        assert!(super::config_write_lock(&path).is_err());
        drop(lock);
        assert!(super::config_write_lock(&path).is_ok());
        drop(inherited);
    }

    #[test]
    fn client_save_keeps_notification_preferences_written_after_it_loaded() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.toml");
        let mut client = Config::default();
        let mut daemon = client.clone();
        daemon.notify.finished = false;
        daemon.notify.needs_you = false;
        daemon.notify.failed = false;
        daemon.notify.sound = false;
        daemon.notify.ntfy_url = Some("https://ntfy.sh/example".into());
        daemon.notify.ntfy_token = Some("test-token".into());
        daemon.save_to_mode(&path, true).unwrap();

        let changed = ["notify.only_unfocused".to_string()].into();
        let lock = super::config_write_lock(&path).unwrap();
        assert!(client.save_client_settings(&path, &changed).is_err());
        drop(lock);

        client.notify.only_unfocused = false;
        client.save_client_settings(&path, &changed).unwrap();
        let (saved, _) = Config::load_from(&path).unwrap();
        let n = saved.notify;
        assert!(!n.finished && !n.needs_you && !n.failed && !n.sound);
        assert!(!n.only_unfocused);
        assert_eq!(n.ntfy_url, daemon.notify.ntfy_url);
        assert_eq!(n.ntfy_token, daemon.notify.ntfy_token);
    }

    #[test]
    fn a_tui_save_from_a_stale_copy_keeps_app_changes_and_comments() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.toml");
        std::fs::write(
            &path,
            "# my config\nscrollback = 5000 # lines\n\n[agents]\nmax_agents = 3\nfuture = 1\n",
        )
        .unwrap();
        // The TUI loads its copy, then the app changes a key.
        let (mut tui, _) = Config::load_from(&path).unwrap();
        super::edit_file(&path, &[("agents.max_agents", Some(9.into()))]).unwrap();
        // The TUI changes another key and saves from its stale copy.
        tui.rings.idle_secs = 42;
        tui.scrollback = 777;
        let changed = ["rings.idle_secs".to_string(), "scrollback".to_string()].into();
        tui.save_client_settings(&path, &changed).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        for kept in [
            "# my config",
            "scrollback = 777 # lines",
            "max_agents = 9",
            "future = 1",
            "idle_secs = 42",
        ] {
            assert!(text.contains(kept), "{kept} lost:\n{text}");
        }
        // Nothing changed: nothing written.
        let before = std::fs::metadata(&path).unwrap().modified().unwrap();
        tui.save_client_settings(&path, &Default::default())
            .unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().modified().unwrap(),
            before
        );
    }

    #[test]
    fn copying_one_key_leaves_the_rest_and_the_start_only_flag() {
        let mut running = Config::default();
        running.server.allow_non_loopback_listen = true;
        running.agents.max_agents = 9;
        let mut stale = Config::default();
        stale.rings.on_idle = !running.rings.on_idle;
        stale.notify.command = "notify-send hi".into();
        running.copy_key(&stale, "rings.on_idle").unwrap();
        running.copy_key(&stale, "notify.command").unwrap();
        assert_eq!(running.rings.on_idle, stale.rings.on_idle);
        assert_eq!(running.notify.command, "notify-send hi");
        assert_eq!(running.agents.max_agents, 9);
        assert!(running.server.allow_non_loopback_listen);
        for key in [
            "server.listen",
            "presets",
            "agents.nope",
            "notify.ntfy_token",
        ] {
            assert!(running.copy_key(&stale, key).is_err(), "{key}");
        }
    }

    #[test]
    fn saving_is_atomic_keeps_the_mode_and_goes_private_for_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.toml");
        Config::default().save_to(&path).unwrap();
        let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&path), 0o644);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o640)).unwrap();
        Config::default().save_to(&path).unwrap();
        assert_eq!(mode(&path), 0o640);
        Config::default().save_to_mode(&path, true).unwrap();
        assert_eq!(mode(&path), 0o600);
        let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().collect();
        assert_eq!(left.len(), 1, "no temp file stays behind");
    }
}
