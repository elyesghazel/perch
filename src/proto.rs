//! Messages shared by the terminal client and the session server.

use std::collections::BTreeMap;
use std::fmt;
use std::path::PathBuf;
use std::time::SystemTime;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ratatui::layout::Rect;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_json::value::RawValue;
use subtle::ConstantTimeEq;

use crate::auth::Scope;
use crate::config::Config;
use crate::layout::{Dir, Node, PaneId, Split};

fn default_true() -> bool {
    true
}

pub type WorkspaceId = u32;
pub use crate::protocol_version::PROTOCOL_VERSION;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Resume {
    pub epoch: u32,
    /// Exclusive end of the last PTY output applied by the client.
    pub offset: u64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Subscription {
    pub id: PaneId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume: Option<Resume>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Area {
    pub width: u16,
    pub height: u16,
}

impl From<Rect> for Area {
    fn from(rect: Rect) -> Self {
        Self {
            width: rect.width,
            height: rect.height,
        }
    }
}

impl From<Area> for Rect {
    fn from(area: Area) -> Self {
        Rect::new(0, 0, area.width, area.height)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PaneSize {
    pub id: PaneId,
    pub rows: u16,
    pub cols: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResizeReport {
    pub ws: WorkspaceId,
    pub area: Area,
    pub panes: Vec<PaneSize>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Command {
    NewWorkspace {
        preset: String,
        cwd_from: Option<PaneId>,
        area: Area,
        #[serde(default)]
        if_empty: bool,
        #[serde(default)]
        cwd: Option<PathBuf>,
        #[serde(default)]
        argv: Option<Vec<String>>,
        /// Create a git worktree and branch first and start the workspace
        /// there (#40). Full scope, and never from inside a pane.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        worktree: Option<WorktreeSpec>,
    },
    /// Close every pane of workspace `ws`. With `remove_worktree`, also remove
    /// the git worktree perch created for it, which is refused while it has
    /// uncommitted, untracked or ignored files or commits on a detached HEAD
    /// that no branch or remote has, unless `force`; such a refusal is an `Ok`
    /// reply `{ok:false, refusal:"work_loss", error}`. The branch is never
    /// deleted. Removing (not closing) is refused from inside a pane.
    CloseWorkspace {
        ws: WorkspaceId,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        remove_worktree: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        force: bool,
    },
    Split {
        pane: PaneId,
        preset: String,
        split: Split,
        rows: u16,
        cols: u16,
    },
    Close {
        pane: PaneId,
    },
    /// Move an open pane next to `target`, on `side` of it (#123), also from
    /// another workspace; a workspace left empty goes. Panes never move into
    /// or out of a worktree workspace. Full scope, refused inside a pane.
    MovePane {
        pane: PaneId,
        target: PaneId,
        side: Dir,
    },
    Rename {
        ws: WorkspaceId,
        name: Option<String>,
    },
    ResizeSplit {
        pane: PaneId,
        dir: Dir,
    },
    /// Set one split's ratio (drag to resize). `path` walks from the root of
    /// workspace `ws`, one `a` or `b` per step; the ratio is clamped to 0.1..0.9.
    SetRatio {
        ws: WorkspaceId,
        path: String,
        ratio: f32,
    },
    /// A structured agent pane in a new workspace (docs/v2-daemon.md, agent panes).
    NewAgent {
        /// "claude"; other providers are refused for now.
        #[serde(default)]
        provider: Option<String>,
        /// An agent preset to take the command, model and mode from.
        #[serde(default)]
        preset: Option<String>,
        #[serde(default)]
        cwd: Option<PathBuf>,
        #[serde(default)]
        cwd_from: Option<PaneId>,
        #[serde(default)]
        model: Option<String>,
        /// Reasoning effort, one of the provider's levels (#77).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
        /// First prompt, sent once the agent runs.
        #[serde(default)]
        prompt: Option<String>,
        area: Area,
        /// Start in this permission mode instead of the preset's (#62).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        permission_mode: Option<String>,
        /// The user confirmed Bypass; needed for `bypassPermissions`.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        confirm_bypass: bool,
        /// Continue agent pane `continue_from`'s thread (#57): it needs a
        /// ready brief; both threads are linked and the old one settles. The
        /// prompt, folder, model and mode are whatever the client sends,
        /// checked like any new agent's: nothing is carried by the daemon.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        continue_from: Option<PaneId>,
        /// A "No folder" chat (#111): the daemon makes a fresh empty folder
        /// under `[chats] dir` and starts the agent there. Never with `cwd`
        /// or `cwd_from`; the folder is not trusted.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chat: Option<NewChat>,
        /// Files the same device put up with `PUT /files/new` (#181), by
        /// the ids it got back. They are placed in the agent's uploads
        /// folder and named in the first prompt; images also go to the
        /// model as images where the provider takes them.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<String>,
        /// How Auto model (#159) chose `model`: the client asked
        /// `route_model` and sends the resolved model above, never "auto".
        /// The daemon notes it as the thread's first event and keeps the
        /// model across restarts. Claude only.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model_route: Option<ModelRoute>,
    },
    /// Open a terminal pane running the sign-in of `target` ("claude",
    /// "codex" or "tailscale") in a new workspace (#35). The command is the
    /// daemon's own; refused inside a pane.
    SetupSignIn {
        target: String,
        area: Area,
    },
    /// Read the plan usage of every account without a running agent (#135),
    /// as the Usage popup opens. Rate limited per account in the daemon, so a
    /// client may ask as often as it likes. Full scope, outside panes.
    UsageRefresh,
    /// Spend one free limit reset of `provider`'s `account` (#65), as named
    /// in `ProviderUsage`. `expect`: the count the person saw when
    /// confirming. Full scope, outside panes.
    UsageReset {
        provider: String,
        account: String,
        expect: u32,
    },
    /// Switch agent pane `pane` to another permission mode (#62). Full
    /// scope, never from inside a pane; Bypass needs `confirm_bypass`.
    AgentSetMode {
        pane: PaneId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
        mode: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        confirm_bypass: bool,
    },
    /// Save Auto or Bypass (`None`: no saved default) as the mode new
    /// `provider` threads start in when the client names none (#137). Full
    /// scope, never from inside a pane; Bypass needs `confirm_bypass`. There
    /// is no request, CLI or MCP tool for it.
    AgentDefaultMode {
        provider: String,
        #[serde(default)]
        mode: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        confirm_bypass: bool,
    },
    /// Switch agent pane `pane` to another model and reasoning effort (#77),
    /// from its next turn on; `None` is the provider's default. Full scope,
    /// never from inside a pane.
    AgentSetModel {
        pane: PaneId,
        #[serde(default)]
        model: Option<String>,
        #[serde(default)]
        effort: Option<String>,
    },
    /// Let schedule or watcher `id` start its agents in Auto or Bypass
    /// (`None`: Ask, the preset's own mode) (#183), when it is still at
    /// revision `rev`. Full scope, never from inside a pane, and there is no
    /// request, CLI or MCP tool for it. `confirm`: the person confirmed it;
    /// needed for Bypass, and for either mode on a watcher whose events
    /// carry outside text.
    AutomationMode {
        kind: AutomationKind,
        /// The schedule's or watcher's id. Not `id`: `ClientMsg::Cmd`
        /// flattens commands next to its own `id`.
        automation: u64,
        rev: u64,
        #[serde(default)]
        mode: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        confirm: bool,
    },
    /// A pull request that wakes this thread (#182): link, stop or resume
    /// watching, deliver what waits now, or let events wake the thread while
    /// it runs in Auto, Accept edits or Bypass (`confirm`: the person
    /// confirmed that outside text then reaches an agent that doesn't ask).
    /// `mode`: the thread's mode the person saw when they confirmed; Deliver
    /// and AllowElevated in such a mode are refused if it changed since. `pr`
    /// is a pull request URL or `owner/repo#number`. A command, so only a
    /// full-scope client outside every pane sends it.
    PrWatch {
        pane: PaneId,
        pr: String,
        action: PrAction,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        confirm: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<String>,
        /// Deliver: the keys of the waiting events the person saw; only
        /// those go. Needed when the thread runs unattended.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        events: Vec<String>,
    },
    /// Send a user prompt to an agent pane.
    AgentPrompt {
        pane: PaneId,
        text: String,
    },
    /// Change the prompts waiting for agent pane `pane` (#80): they go out
    /// one per turn, in order. `send` sends one now, into the running turn
    /// where the provider allows it. Full scope, and never from inside a pane.
    AgentQueue {
        pane: PaneId,
        action: QueueAction,
        /// The queued prompt (`QueuedPrompt::id`); not `id`, which the
        /// request itself uses.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        item: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        /// New position for `move`, 0 = next.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<usize>,
    },
    /// Change the lifecycle of the named agent thread (#32).
    AgentThread {
        pane: PaneId,
        agent: String,
        action: ThreadAction,
    },
    /// Persist a user-provided title for the named thread.
    AgentRename {
        pane: PaneId,
        agent: String,
        title: String,
    },
    /// Fork the last completed native turn, through the same checks as AgentFork.
    AgentForkLatest {
        pane: PaneId,
        agent: String,
    },
    /// Update trust for the exact folder shown when the user confirmed.
    PaneFolderTrust {
        pane: PaneId,
        folder: PathBuf,
        identity: String,
        instance: String,
        trusted: bool,
    },
    /// Close only the thread and daemon instance shown in the confirmation.
    PaneContextClose {
        pane: PaneId,
        instance: String,
        agent: Option<String>,
    },
    /// Stop the agent's current turn.
    AgentInterrupt {
        pane: PaneId,
    },
    /// Trust the folder agent pane `pane` runs in: agents started there load
    /// its project settings. Full scope, and never from inside a pane.
    TrustFolder {
        pane: PaneId,
    },
    /// Answer an open permission request of an agent pane. Needs the full
    /// scope; the first answer wins.
    AgentAnswer {
        pane: PaneId,
        request_id: String,
        /// Checked against the request when given.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_use_id: Option<String>,
        decision: AgentDecision,
        /// Index into the request's `suggestions`, for `always`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        suggestion: Option<usize>,
        /// The reason given to the agent, for `deny`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
        /// The client showed the request's whole input, as in its `permission`
        /// event. Needed to allow a request that `needs_review`.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        full_view: bool,
    },
    /// Submit the displayed options of an open Claude question, or skip it.
    /// Full scope, outside panes.
    AgentQuestionAnswer {
        pane: PaneId,
        agent: String,
        request_id: String,
        event: u64,
        selections: Option<Vec<Vec<usize>>>,
        /// A typed "Other" answer per question, or nothing at all.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        other: Vec<Option<String>>,
    },
    /// Continue agent pane `pane`'s thread on `provider` (#55): after a usage
    /// limit, or to switch back to a provider it ran on before (resuming that
    /// provider's own session). Full scope, and never from inside a pane.
    AgentHandoff {
        pane: PaneId,
        provider: String,
        /// The agent preset to start on when the thread has no parked session
        /// of `provider`; none: its first enabled one (#185).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        preset: Option<String>,
    },
    /// Branch from a server-owned transcript event. A replacement edits
    /// the selected user turn in the new thread. Full scope, outside panes.
    AgentFork {
        pane: PaneId,
        agent: String,
        event: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        replacement: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        revert_files: bool,
    },
    /// Open a side chat of the named thread (#234): a new, read-only thread
    /// that starts from this one's context and never writes into it. With a
    /// `question` it is sent at once. Full scope, outside panes.
    AgentSide {
        pane: PaneId,
        agent: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        question: Option<String>,
    },
    /// Turn the side chat `pane` into a normal thread, linked to its parent.
    AgentSideKeep {
        pane: PaneId,
        agent: String,
    },
    /// Ask agent pane `pane` for a handoff brief (#57): one short turn
    /// without tools, sent when the agent is idle (a running turn is never
    /// interrupted). Full scope, and never from inside a pane.
    AgentBrief {
        pane: PaneId,
    },
    /// Resume agent pane `pane`, parked at a usage limit, now (#31): its
    /// session continues with a short continuation prompt. Full scope, and
    /// never from inside a pane.
    AgentResume {
        pane: PaneId,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentDecision {
    Allow,
    Deny,
    /// Allow, and send the chosen suggestion back as `updatedPermissions`.
    Always,
}

impl AgentDecision {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Deny => "deny",
            Self::Always => "always",
        }
    }
}

// The transport frames PTY data as binary messages. Other messages use JSON.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ClientMsg {
    Hello {
        proto: u32,
        kind: String,
        name: String,
        /// Device token, for TCP clients that cannot send headers (browsers).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token: Option<String>,
    },
    #[serde(skip)]
    Input {
        pane: PaneId,
        bytes: Vec<u8>,
    },
    Subscribe {
        panes: Vec<Subscription>,
    },
    Unsubscribe {
        panes: Vec<PaneId>,
    },
    ResizeReport(ResizeReport),
    Focus {
        pane: PaneId,
        window_focused: bool,
    },
    /// Without `dismiss`, the daemon clears the ring only when this client
    /// reported the pane as focused in a focused window.
    AckRing {
        pane: PaneId,
        /// Explicitly dismissed (inbox), not just looked at.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        dismiss: bool,
    },
    Cmd {
        id: u64,
        #[serde(flatten)]
        command: Command,
    },
    Request {
        id: u64,
        req: Request,
    },
    ConfigSet {
        cfg: Box<Config>,
        /// The keys this client changed (#173): only these are taken. An
        /// older client sends none, and the whole live part is taken.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        keys: Option<Vec<String>>,
    },
    /// Structured events of agent panes, from after each cursor on.
    AgentSubscribe {
        panes: Vec<AgentCursor>,
    },
    AgentUnsubscribe {
        panes: Vec<PaneId>,
    },
    /// Watch the schedules and their run history (#26): a `schedules` message
    /// now and after every change. Read access, so view devices may list.
    ScheduleSubscribe,
    /// Watch the watchers and their items (#30). Read access.
    WatcherSubscribe,
}

/// Where a client's copy of an agent's events ends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentCursor {
    pub id: PaneId,
    /// The `AgentMeta.id` the cursor belongs to. A different agent (or none)
    /// means the client has nothing yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// The last event id the client has.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ServerMsg {
    Welcome {
        proto: u32,
        version: String,
        env: String,
        client_id: u64,
        instance: String,
        /// Optional protocol features, e.g. "agents". Absent from older daemons.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        features: Vec<String>,
        /// Where "No folder" chats get their folders (#111), for grouping
        /// them under "Chats". Absent from older daemons.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chats_dir: Option<String>,
        /// Something wrong with the daemon that the user must know about for
        /// as long as it runs, e.g. history it can't read.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        warning: Option<String>,
    },
    State {
        rev: u64,
        workspaces: Vec<WorkspaceMeta>,
        panes: Vec<PaneMeta>,
        /// Plan usage per provider (#65), as far as agents reported it.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        usage: Vec<ProviderUsage>,
        /// Connections attached from outside the panes (#99), for the
        /// clients' footers. 0 from older daemons.
        #[serde(default)]
        clients: u32,
        /// Shared display preferences for this environment (#86).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        appearance: Option<crate::appearance::Appearance>,
        /// The saved default permission mode per provider (#137), only for
        /// providers that have one. Clients show it on new threads and send
        /// it as `permission_mode`: the daemon never applies it by itself.
        #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
        default_modes: std::collections::BTreeMap<String, String>,
    },
    #[serde(skip)]
    Output {
        pane: PaneId,
        /// Exclusive end of these PTY bytes.
        offset: u64,
        bytes: Vec<u8>,
    },
    SnapshotBegin {
        pane: PaneId,
        epoch: u32,
        offset: u64,
        rows: u16,
        cols: u16,
    },
    #[serde(skip)]
    Snapshot {
        pane: PaneId,
        offset: u64,
        bytes: Vec<u8>,
    },
    Size {
        pane: PaneId,
        rows: u16,
        cols: u16,
        epoch: u32,
        /// Client whose reports size the PTY.
        owner: Option<u64>,
    },
    Error {
        message: String,
    },
    Ring {
        pane: PaneId,
        kind: RingKind,
        title: String,
        message: String,
        /// "done", "attention" or "failed" (#85).
        #[serde(default)]
        notice: String,
        /// Whether the notification should make a sound (#85).
        #[serde(default = "default_true")]
        sound: bool,
    },
    Reply {
        id: u64,
        result: Result<Value, String>,
    },
    Spawned {
        pane: PaneId,
        activate: bool,
        agent: bool,
    },
    Exited {
        pane: PaneId,
        code: u32,
    },
    /// Every watcher with its recent items (#30), only to clients that sent
    /// `watcher_subscribe`.
    Watchers {
        watchers: Vec<WatcherMeta>,
    },
    /// Every schedule with its recent runs (#26), only to clients that sent
    /// `schedule_subscribe`.
    Schedules {
        schedules: Vec<ScheduleMeta>,
    },
    /// The schedule proposals waiting for a person (#183), only to clients
    /// that sent `watcher_subscribe` (full devices outside every pane).
    Proposals {
        proposals: Vec<ProposalMeta>,
    },
    /// The secret requests waiting for a person (#184): labels and reasons,
    /// never a value. Only to clients that sent `watcher_subscribe` (full
    /// devices outside every pane).
    Secrets {
        secrets: Vec<SecretRequestMeta>,
    },
    /// Events of an agent pane, in id order, only to clients that sent
    /// `agent_subscribe`. `reset`: drop what you have, this starts over.
    AgentEvents {
        pane: PaneId,
        agent: String,
        reset: bool,
        events: Vec<Box<RawValue>>,
    },
    /// `agent_subscribe` was refused for these panes (too many history
    /// replays): they are not subscribed. Only to clients that sent it.
    AgentRefused {
        panes: Vec<PaneId>,
        message: String,
    },
}

/// Where one account's plan stands, by its provider's own report (#65).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderUsage {
    pub provider: String,
    /// Random id of the account: agents started with the same program and
    /// environment share it. Valid for this daemon's lifetime.
    pub account: String,
    /// The preset of the agent that reported last, to tell accounts apart.
    pub label: String,
    /// The agent panes on this account.
    pub agents: Vec<PaneId>,
    pub windows: Vec<UsageWindow>,
    /// Free limit resets that can be spent (`usage_reset`); absent when the
    /// provider doesn't report them to a client.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets: Option<u32>,
    /// The newest attempt to spend one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset: Option<ResetAttempt>,
    /// Unix seconds of the report; 0 while nothing was ever read.
    pub updated_at: u64,
    /// Why there are no numbers, or why the last read failed (#135); absent
    /// when there is nothing to say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// A hash of the sign-in (provider, organisation or workspace, user) the
    /// account uses, so clients can show one login once across daemons
    /// (#135); absent while unknown or when the provider names none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageWindow {
    /// `five_hour`, `weekly` or `other`.
    pub kind: String,
    /// Percent used, 0 to 100.
    pub used: u8,
    /// Unix seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResetAttempt {
    pub state: ResetState,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResetState {
    Pending,
    Done,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThreadAction {
    Settle,
    Archive,
    Restore,
    Pin,
    Unpin,
}

/// What a structured agent pane is and what it waits for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentMeta {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub home: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed_lines: Option<[u64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<AgentProfileMeta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generated_title: Option<String>,
    /// Stable across daemon restarts; event cursors belong to it.
    pub id: String,
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The name of the model it runs, e.g. "Opus 5.5" (#174), from the
    /// provider's own report or perch's fallback table; absent: unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
    /// The agent preset (provider account) it runs from (#174).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset: Option<String>,
    /// The model picked for it (#77), as given; `model` is what the agent
    /// reports running. Absent: the preset's or the provider's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picked_model: Option<String>,
    /// The reasoning effort picked for it (#77); absent: the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    pub permission_mode: String,
    /// Id of the newest event.
    pub last_event: u64,
    /// The agent runs without its folder's project settings, because the
    /// folder is not trusted in perch (`trust_folder` changes that).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub untrusted: bool,
    /// In a turn.
    pub busy: bool,
    /// A Codex pet's process opens its thread for a queued prompt; a stop
    /// ends the start and keeps the prompt queued.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub starting: bool,
    /// The agent process is up.
    pub running: bool,
    /// Open permission requests, oldest first.
    #[serde(default)]
    pub pending: Vec<PendingPermission>,
    /// The provider stopped at a usage limit; `agent_handoff` can continue
    /// the thread on another one. Cleared by the next prompt or a handoff.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<AgentLimit>,
    /// Providers this thread ran on before, whose sessions `agent_handoff`
    /// resumes when switching back.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub parked: Vec<String>,
    /// Context, tokens, cost and run time, as far as they are known.
    #[serde(default, skip_serializing_if = "AgentMeters::is_empty")]
    pub meters: AgentMeters,
    /// The agent's newest todo list (#46), from its own tool calls.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<AgentPlan>,
    /// Prompts waiting for the running turn to end, next first (#80).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub queue: Vec<QueuedPrompt>,
    /// The user stopped a turn: the queue waits until a prompt is added or sent.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub queue_held: bool,
    /// The queue is held because a restart found it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub queue_held_restart: bool,
    /// Context use in percent from which the pane offers "Continue in new
    /// thread" (#57, `[agents] handoff_at`); absent when the offer is off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continue_at: Option<u8>,
    /// The handoff brief asked for with `agent_brief` (#57), until a new
    /// thread continues from it or the agent gets another prompt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brief: Option<AgentBrief>,
    /// The thread this one was continued in (#57).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continued_to: Option<AgentLink>,
    /// The thread this one continues (#57).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continued_from: Option<AgentLink>,
    /// The thread this one is a side chat of (#234).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_of: Option<AgentLink>,
    /// Put aside until the next prompt or explicit restore.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub settled: bool,
    /// Hidden from the active workspace layout until restored.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
    /// Exempt from automatic archival.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_notice: Option<MemoryNotice>,
    /// Sub-agents the provider runs inside this thread (#121), oldest first:
    /// the running ones and those finished since the last prompt.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subagents: Vec<SubAgent>,
    /// Pull requests this thread watches (#182).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pull_requests: Vec<PrLinkMeta>,
    /// The thread waits for its helpers in the background (#240) and is
    /// woken when they settle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_for: Option<HelperWaitMeta>,
}

/// A background wait for helpers (#240): how many still work, and their
/// names (the helpers' own titles, plain text).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HelperWaitMeta {
    pub count: usize,
    #[serde(default)]
    pub names: Vec<String>,
}

/// A provider's own sub-agent (#121). The title is the agent's text, shown
/// as plain text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SubAgent {
    pub id: String,
    pub title: String,
    pub state: SubAgentState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubAgentState {
    Working,
    Done,
    Failed,
    /// A state a newer daemon reports.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryMode {
    #[default]
    Off,
    Ask,
    Automatic,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum MemoryNotice {
    Offer { id: String, text: String },
    Saved { id: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum MemoryRequest {
    List,
    /// Memory found on disk that could be imported (#306).
    Scan,
    /// Import the found facts with these source paths.
    Import {
        sources: Vec<String>,
    },
    SetMode {
        mode: MemoryMode,
        expect: MemoryMode,
    },
    Save {
        pane: PaneId,
        id: String,
    },
    Dismiss {
        pane: PaneId,
        id: String,
    },
    Undo {
        pane: PaneId,
        id: String,
    },
    Edit {
        id: String,
        rev: u64,
        text: String,
    },
    Delete {
        id: String,
        rev: u64,
    },
}

/// A handoff brief (#57). `waiting`: asked for during a turn, sent when the
/// agent is idle; `writing`: the agent's brief turn runs; `ready`: written.
/// A profile as it is edited (#120): the fields of its TOML file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfileFields {
    pub name: String,
    /// `claude` or `codex`; absent: Claude.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub instructions: String,
    /// Claude built-in tools the profile is limited to; absent: no limit.
    /// Claude only: Codex can't enforce a tool list, so a Codex profile with
    /// one is refused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory: Option<String>,
    /// The pet's job in a few words, shown beside its name ("Reviewer").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// The bird that draws the pet; absent: perch picks one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bird: Option<String>,
}

/// Display information for a named profile. Instructions and memory stay server-side.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentProfileMeta {
    pub handle: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// The bird that draws it: the profile's own, else one perch picked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bird: Option<String>,
    /// Set when it has its own picture: changes whenever the picture does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<String>,
    /// The provider it runs on: a session's own, else its profile's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentBrief {
    pub state: String,
    /// When it was asked for (Unix ms).
    pub since_ms: u64,
    /// `ready`: the agent's brief, untrusted text (clients show it as text
    /// and never send it on their own), and the id of its `brief` event.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event: Option<u64>,
}

/// The other end of a "continued in" / "continued from" link (#57), by the
/// agent's stable id (clients find its pane, if it is still open, by it).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentLink {
    pub agent: String,
    pub provider: String,
    /// The pane's title when the link was made.
    pub title: String,
}

/// What an agent has used. Every number but the run times is the provider's
/// own report; one it doesn't report is left out, never estimated by perch.
/// The daemon stores this per agent, so it survives a restart.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentMeters {
    /// Tokens in the context at the newest model request.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_tokens: Option<u64>,
    /// The model's context window in tokens.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    /// The context size in tokens at which the provider compacts on its own.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compact_at: Option<u64>,
    /// Tokens the provider session used in total.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_tokens: Option<u64>,
    /// The newest cost the provider reported for its session.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost: Option<AgentCost>,
    /// The newest compaction of the current provider session.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compaction: Option<AgentCompaction>,
    /// Time spent in finished turns, measured by perch (waiting for an
    /// approval included).
    pub run_ms: u64,
    /// How long the newest finished turn took.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_turn_ms: Option<u64>,
    /// When the running turn started (Unix ms).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_started_ms: Option<u64>,
}

impl AgentMeters {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// The todo list an agent keeps while it works (#46): Claude's `TodoWrite`
/// calls, Codex's `turn/plan/updated`. The newest list replaces the last.
/// It is the agent's own text, shown as plain text, never acted on.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentPlan {
    pub items: Vec<AgentPlanItem>,
    /// Codex's note on why the plan changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub explanation: Option<String>,
    /// Who wrote it: it stays after a handoff until the new provider writes one.
    pub provider: String,
    /// When perch saw it (Unix ms).
    pub updated_ms: u64,
}

/// What `agent_queue` does (#80).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QueueAction {
    /// Add `text` at the end; it goes out at once when the agent is idle.
    Add,
    /// Replace the text of `item`.
    Edit,
    Remove,
    /// Move `item` to position `to`.
    Move,
    /// Send `item` now: a new turn when idle, else steered into the running one.
    Send,
}

/// A prompt in an agent's queue (#80).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueuedPrompt {
    pub id: u64,
    pub text: String,
    /// A parked Codex pet's resume: reused, never queued twice.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub resume: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentPlanItem {
    pub text: String,
    /// Claude's present-tense form of an item in progress ("Running tests").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active: Option<String>,
    pub status: AgentPlanStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentPlanStatus {
    Pending,
    InProgress,
    Completed,
}

/// A session cost, in millionths of a US dollar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentCost {
    pub micro_usd: u64,
    /// Who reported it: it stays after a handoff to another provider.
    pub provider: String,
}

/// The provider compacted the conversation.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentCompaction {
    /// The id of the newest `compaction` event.
    pub event: u64,
    /// Compactions in this provider session so far.
    pub count: u32,
    /// "auto" or "manual", when the provider says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pre_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub post_tokens: Option<u64>,
}

/// A usage-limit stop of an agent pane's provider.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentLimit {
    pub provider: String,
    /// The id of the `limit` event.
    pub event: u64,
    /// The provider's own name for it (`usage_limit_reached`, `usageLimitExceeded`, ...).
    pub reason: String,
    /// When the limit resets (Unix seconds), when the provider said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<u64>,
    /// When perch resumes the parked session by itself (Unix seconds, #31):
    /// the reset plus a margin. None: only "Resume now" (`agent_resume`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume_at: Option<u64>,
}

/// A Claude question shown as plain text with numbered options.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentQuestion {
    pub question: String,
    #[serde(default)]
    pub multi_select: bool,
    pub options: Vec<AgentQuestionOption>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentQuestionOption {
    pub label: String,
    #[serde(default)]
    pub description: String,
}

/// A tool call the agent waits on you for (`can_use_tool`). Strings are the
/// agent's, untrusted, and clipped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingPermission {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home_note: Option<String>,
    pub request_id: String,
    #[serde(default)]
    pub tool_use_id: Option<String>,
    pub tool_name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub input: Value,
    #[serde(default)]
    pub blocked_path: Option<String>,
    /// `permission_suggestions` as offered, for "always allow" by index.
    #[serde(default)]
    pub suggestions: Vec<Value>,
    /// The id of the `permission` event that asked.
    pub event: u64,
    /// Numbered per agent from 1, for `/allow N` in the terminal view.
    #[serde(default)]
    pub number: u64,
    /// `input` here is shortened; the `permission` event has all of it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
    /// Long, multi-line or truncated input: allowing it needs a client that
    /// showed the whole input (`agent_answer` with `full_view`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub needs_review: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub questions: Vec<AgentQuestion>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkspaceMeta {
    pub id: WorkspaceId,
    pub name: Option<String>,
    pub root: Node,
    /// The server's last focus for this workspace.
    pub focus: PaneId,
    /// The git worktree perch created for this workspace; its panes start there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<WorktreeMeta>,
}

/// A new branch and worktree for a workspace (#40).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeSpec {
    /// The new branch; must pass `git check-ref-format --branch`.
    pub branch: String,
    /// Commit-ish to branch from; the folder's `HEAD` when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// Where the worktree goes (absolute, must not exist); the configured
    /// or default location when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<PathBuf>,
}

/// A worktree perch created for a workspace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeMeta {
    /// The worktree folder (resolved).
    pub path: PathBuf,
    /// The branch it was created with.
    pub branch: String,
    /// The main repository's working tree.
    pub repo: PathBuf,
    /// The commit it branched from.
    pub base: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PaneMeta {
    pub id: PaneId,
    pub title: String,
    pub name: Option<String>,
    pub cwd: Option<PathBuf>,
    pub branch: Option<String>,
    /// Root of the git repository the pane is in; a linked worktree reports
    /// its main repository. Groups workspaces by project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<PathBuf>,
    pub fg: String,
    pub ring: Option<Ring>,
    pub working: bool,
    pub exited: Option<u32>,
    pub last_message: Option<String>,
    pub parent: Option<PaneId>,
    pub state: AgentState,
    pub size: (u16, u16),
    pub scrollback: usize,
    /// A terminal pane that rang for attention with an agent CLI in the
    /// foreground, so its prompt takes Enter / Esc. A plain shell that rang
    /// leaves it false: clients must not offer Approve there (#132).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub asking: bool,
    /// Set for structured agent panes; terminal panes leave it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentMeta>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RingKind {
    /// The agent is blocked on you (permission, question, bell).
    Attention,
    /// The agent finished its turn.
    Done,
}

/// What an agent is doing, as other agents see it. Unlike a ring this is not
/// cleared when you look at the pane.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentState {
    /// Started, no hook or ring yet.
    Starting,
    Working,
    /// Finished its turn.
    Done,
    /// Blocked on a person: permission prompt, question.
    NeedsInput,
    Exited,
}

impl AgentState {
    pub fn as_str(self) -> &'static str {
        match self {
            AgentState::Starting => "running",
            AgentState::Working => "working",
            AgentState::Done => "done",
            AgentState::NeedsInput => "needs_input",
            AgentState::Exited => "exited",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ring {
    pub kind: RingKind,
    pub message: String,
    pub at: SystemTime,
    /// An attention ring because something failed (#85): notified as
    /// "failed", which can be turned off on its own.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub failed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotifyMsg {
    pub pane: Option<u32>,
    /// "attention" | "done" | "working" | "clear"
    pub kind: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
    /// Sent by an agent hook (switches the pane off heuristics).
    #[serde(default)]
    pub hook: bool,
    /// The agent's final message of the turn, if the hook could read it.
    #[serde(default)]
    pub reply: Option<String>,
    /// PERCH_PANE_TOKEN of `pane`. Required whenever `pane` is set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<PaneToken>,
}

/// The secret a pane gets as `PERCH_PANE_TOKEN`: 256 random bits, base64url.
/// The daemon keeps it in memory only and a request claiming `from: Some(pane)`
/// must carry it. `Debug` never prints the value.
#[derive(Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PaneToken(String);

impl PaneToken {
    pub fn generate() -> Result<Self, getrandom::Error> {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes)?;
        Ok(Self(URL_SAFE_NO_PAD.encode(bytes)))
    }

    pub fn new(value: String) -> Self {
        Self(value)
    }

    /// The value, for the pane's environment only.
    pub fn expose(&self) -> &str {
        &self.0
    }

    /// Constant-time comparison.
    pub fn matches(&self, other: &PaneToken) -> bool {
        self.0.as_bytes().ct_eq(other.0.as_bytes()).into()
    }
}

impl fmt::Debug for PaneToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("PaneToken(<redacted>)")
    }
}

/// `new_agent`'s `model_route` (#159): what Auto model suggested, why, and
/// whether the person picked another model before starting.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelRoute {
    /// `haiku`, `sonnet` or `opus`.
    pub suggested: String,
    #[serde(default)]
    pub why: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub overridden: bool,
}

/// `new_agent`'s `chat` (#111).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewChat {
    /// Names the folder (`<date>-<slug>`). Unset: the prompt's first line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct DelegateOptions {
    pub provider: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub mode: Option<String>,
    pub worktree: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SpawnReq {
    /// Pane asking (PERCH_PANE of the caller). Becomes the parent.
    #[serde(default)]
    pub from: Option<u32>,
    /// PERCH_PANE_TOKEN of the caller, proof that it really is pane `from`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<PaneToken>,
    #[serde(default)]
    pub name: Option<String>,
    /// Prompt handed to the agent as its first message.
    #[serde(default)]
    pub task: Option<String>,
    #[serde(default)]
    pub preset: Option<String>,
    /// Shell command to run instead of an agent preset.
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    /// "split" (next to the caller, tiled) or "workspace" (its own tab).
    #[serde(default)]
    pub placement: Option<String>,
    /// Move keyboard focus to the new pane.
    #[serde(default)]
    pub focus: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delegate: Option<DelegateOptions>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    KillServer,
    Notify(NotifyMsg),
    Spawn(SpawnReq),
    List,
    /// Pane-scoped listing for the MCP tools.
    ListAgents {
        from: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token: Option<PaneToken>,
    },
    /// The agent-facing provider catalog, without commands, paths or credentials.
    ListDelegateProviders {
        from: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token: Option<PaneToken>,
    },
    /// Recorded helper events of the authenticated parent.
    DelegateUpdates {
        from: u32,
        token: PaneToken,
        #[serde(default)]
        after: u64,
    },
    /// Wait for helpers without holding the turn (#240): the authenticated
    /// parent ends its turn and perch wakes it with their results. Empty
    /// `panes`: all of its helpers. Replaces an older wait of the parent.
    WatchAgents {
        from: u32,
        token: PaneToken,
        #[serde(default)]
        panes: Vec<u32>,
        /// Wake as soon as one settles instead of when all have.
        #[serde(default)]
        any: bool,
    },
    /// The configured presets and the default one, for a client's
    /// new-workspace menu.
    Presets,
    AppearanceSet {
        edit: crate::appearance::AppearanceEdit,
    },
    Read {
        #[serde(default)]
        from: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token: Option<PaneToken>,
        pane: u32,
        #[serde(default)]
        lines: Option<usize>,
    },
    Send {
        #[serde(default)]
        from: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token: Option<PaneToken>,
        pane: u32,
        text: String,
        #[serde(default = "yes")]
        enter: bool,
        /// Set by the daemon, never by a client: the sender runs inside a
        /// pane, so may not prompt an agent in Auto or Bypass (#62).
        #[serde(skip)]
        in_pane: bool,
    },
    Close {
        #[serde(default)]
        from: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        token: Option<PaneToken>,
        pane: u32,
    },
    /// Issue a pairing code. Local socket only.
    Pair {
        #[serde(default)]
        label: Option<String>,
        #[serde(default = "full_scope")]
        scope: Scope,
    },
    /// Mint or renew a same-UID cookie. Unix control socket outside panes only.
    DesktopLogin {
        listen: std::net::SocketAddr,
        #[serde(default)]
        device: Option<String>,
    },
    /// List paired devices. Local socket only.
    Devices,
    /// Revoke a device by id or label and drop its connections. Local socket only.
    Revoke {
        device: String,
    },
    /// The remote MCP connector (#39): `link` issues a sign-in code, `ls`
    /// lists clients, `revoke` removes `client`. Local socket only, never
    /// from inside a pane.
    Connector {
        action: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        client: Option<String>,
    },
    /// Whether other devices can connect, how, and the paired devices (#64).
    RemoteStatus,
    /// Turn remote access on or off, or change how devices reach it (#64).
    /// Only a local, full-scope client outside every pane.
    RemoteSet {
        enabled: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        method: Option<crate::config::RemoteMethod>,
        /// The user's own https domain in front of the loopback listener
        /// (#35); only with `method: loopback`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        public_url: Option<String>,
    },
    /// Delete the stored history of one agent pane, or of all agents (`all`).
    /// Refused from inside a pane.
    AgentsPurge {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pane: Option<u32>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        all: bool,
    },
    /// The schedules and their recent runs (#26).
    ScheduleList,
    /// Create a schedule, or edit the one with `schedule.id`. Refused from
    /// inside a pane.
    ScheduleSave {
        schedule: ScheduleSpec,
    },
    /// Delete a schedule and its run history. Refused from inside a pane.
    /// With `rev`, only when the schedule is still at that revision.
    ScheduleDelete {
        id: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rev: Option<u64>,
    },
    /// Start a schedule's run now (same rules as a timed run). Refused from
    /// inside a pane. With `rev`, only when the schedule is still at that
    /// revision.
    ScheduleRun {
        id: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rev: Option<u64>,
    },
    /// An agent proposes a schedule for its own thread (#183). It only becomes
    /// an inbox item: nothing is scheduled until a person accepts it. The
    /// thread is the authenticated calling pane's, there is no way to name
    /// another. From a pane only.
    ScheduleProposal {
        #[serde(default)]
        from: Option<u32>,
        #[serde(default)]
        token: Option<PaneToken>,
        prompt: String,
        /// Run once at this local date and time, `YYYY-MM-DDTHH:MM`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        once: Option<String>,
        /// Or repeat on this five-field cron expression (local time).
        #[serde(default, skip_serializing_if = "String::is_empty")]
        cron: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    /// Accept a proposal: it becomes a schedule for the proposing thread, in
    /// the default mode. `schedule` carries a person's edits of the prompt and
    /// timing; its thread, preset, folder and mode are ignored. Refused from
    /// inside a pane.
    ProposalAccept {
        id: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        schedule: Option<ScheduleSpec>,
    },
    /// Decline a proposal. Refused from inside a pane.
    ProposalReject {
        id: u64,
    },
    /// One schedule with its full prompt (watchers get it clipped).
    ScheduleGet {
        id: u64,
    },
    /// Switch a schedule on or off and change nothing else, when it is still
    /// at revision `rev`. Refused from inside a pane.
    ScheduleEnable {
        id: u64,
        enabled: bool,
        rev: u64,
    },
    /// An agent asks the person for one or more secret values (#184), for its
    /// own thread: the thread is the authenticated calling pane's. It returns
    /// at once with an id; `secret_status` says when it is answered. From a
    /// pane only.
    SecretAsk {
        #[serde(default)]
        from: Option<u32>,
        #[serde(default)]
        token: Option<PaneToken>,
        fields: Vec<SecretField>,
        #[serde(default)]
        reason: String,
        /// How long the person has, in seconds (default 600, at most 1800).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timeout_secs: Option<u64>,
    },
    /// The requesting pane asks where its secret request stands: waiting,
    /// answered (with a file path per field, never a value), declined or
    /// expired. Only the pane that asked, with its token.
    SecretStatus {
        #[serde(default)]
        from: Option<u32>,
        #[serde(default)]
        token: Option<PaneToken>,
        id: u64,
    },
    /// The person sends a message to the daemon owner's Home thread.
    HomePrompt {
        text: String,
    },
    HomeList {
        from: Option<u32>,
        token: Option<PaneToken>,
    },
    HomeStart {
        from: Option<u32>,
        token: Option<PaneToken>,
        folder: String,
        prompt: String,
    },
    HomeNote {
        from: Option<u32>,
        token: Option<PaneToken>,
        thread: String,
        event: u64,
        note: String,
    },
    HomeAnswer {
        from: Option<u32>,
        token: Option<PaneToken>,
        thread: String,
        request: String,
        event: u64,
        allow: bool,
    },
    /// Whether the calling pane gets the thread tools (#186): thread access
    /// is on and the pane is a top-level thread a person started. The MCP
    /// server asks before it lists its tools. From a pane only.
    ThreadTools {
        #[serde(default)]
        from: Option<u32>,
        #[serde(default)]
        token: Option<PaneToken>,
    },
    /// Search the messages of other threads in this daemon's history (#186).
    /// The answer is wrapped as untrusted data. From a pane only.
    ThreadSearch {
        #[serde(default)]
        from: Option<u32>,
        #[serde(default)]
        token: Option<PaneToken>,
        query: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<usize>,
    },
    /// Read one thread's messages after event `start` (#186), wrapped as
    /// untrusted data. From a pane only.
    ThreadRead {
        #[serde(default)]
        from: Option<u32>,
        #[serde(default)]
        token: Option<PaneToken>,
        /// The thread (agent id).
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        start: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<usize>,
    },
    /// An agent proposes a new top-level thread (#186). Only an inbox item:
    /// nothing starts until a person accepts it. From a pane only.
    ThreadPropose {
        #[serde(default)]
        from: Option<u32>,
        #[serde(default)]
        token: Option<PaneToken>,
        prompt: String,
        /// A folder perch already knows; default: the caller's own.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        folder: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
    },
    /// An agent proposes to settle or archive a thread (#186). Only an inbox
    /// item. From a pane only.
    ThreadActionPropose {
        #[serde(default)]
        from: Option<u32>,
        #[serde(default)]
        token: Option<PaneToken>,
        /// The thread (agent id).
        id: String,
        /// `settle` or `archive`.
        action: String,
    },
    /// A person answers a secret request: one value per field, written to
    /// private files at once. Refused from inside a pane and from a
    /// view-only device.
    SecretAnswer {
        id: u64,
        values: BTreeMap<String, SecretValue>,
    },
    /// A person declines a secret request. Refused from inside a pane.
    SecretDecline {
        id: u64,
    },
    /// Watcher summaries, with the same scope as the watcher subscription.
    WatcherList,
    /// One watcher configuration, or the prompt and result of one item.
    /// Resolve the pane's real folder for a folder-trust confirmation.
    PaneFolderTrustInfo {
        pane: PaneId,
    },
    /// The completed reply for the specified thread, as in read --reply.
    AgentReply {
        pane: PaneId,
        agent: String,
    },
    WatcherGet {
        id: u64,
    },
    WatcherItemGet {
        item: u64,
    },
    /// Create a watcher, or edit the one with `watcher.id`. Refused from
    /// inside a pane, like every change to watchers and their items. A new
    /// webhook watcher's secret is in this reply only; `new_secret` replaces it.
    WatcherSave {
        watcher: Box<WatcherSpec>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        new_secret: bool,
    },
    WatcherEnable {
        id: u64,
        enabled: bool,
        rev: u64,
    },
    WatcherDelete {
        id: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rev: Option<u64>,
    },
    /// Poll a watcher now.
    WatcherPoll {
        id: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rev: Option<u64>,
    },
    /// Approve or reject an item waiting in the inbox (to start, or to
    /// publish its result), as `status` says it was shown.
    WatcherDecide {
        item: u64,
        status: ItemStatus,
        approve: bool,
    },
    /// A watcher drafted from a plain-text description. Saves nothing.
    WatcherDraft {
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<PathBuf>,
    },
    /// GitHub repositories matching `query` (part of `owner/name`) for the
    /// watcher form (#74): the open folders' remotes and, when `gh` is signed
    /// in on the server, the account's. Names only. Full scope like creating
    /// a watcher; refused inside a pane.
    RepoSuggest {
        query: String,
    },
    /// Whether `gh` on the server can read `repo` (`owner/name`), before a
    /// watcher is saved (#74). Same gate as `repo_suggest`.
    RepoCheck {
        repo: String,
    },
    /// A new workspace in a new git worktree and branch of the repository at
    /// `cwd` (`perch new --worktree`). Refused from inside a pane.
    NewWorktree {
        cwd: PathBuf,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        preset: Option<String>,
        worktree: WorktreeSpec,
    },
    /// The workspaces with a worktree perch created.
    Worktrees,
    /// A fresh comparison of file paths in the daemon's linked worktrees (#43).
    /// Refused from inside a pane: it names files of sibling worktrees.
    WorktreeConflicts,
    /// The uncommitted changes of a git workspace (#41): files, staged and
    /// unstaged hunks. Refused from inside a pane.
    WorkspaceDiff {
        ws: WorkspaceId,
    },
    /// Stage, unstage or revert one hunk of `workspace_diff`, named by its
    /// exact text; refused when the file changed meanwhile. `stage_file`
    /// adds an untracked file (no hunk).
    DiffHunk {
        ws: WorkspaceId,
        path: String,
        action: HunkAction,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        hunk: String,
    },
    /// A comment on a diff line, sent to the workspace's agent as a prompt.
    DiffComment {
        ws: WorkspaceId,
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        line: Option<u32>,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        quote: String,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pane: Option<PaneId>,
    },
    /// Branch, remote, staged files and commit/PR drafts of a git
    /// workspace (#83). Refused from inside a pane.
    WorkspaceGit {
        ws: WorkspaceId,
    },
    /// Commit the staged changes (every change with `all`), running the
    /// repository's hooks. Trusted folders only.
    WorkspaceCommit {
        ws: WorkspaceId,
        message: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        all: bool,
    },
    /// Push the workspace's branch. Never forced: `lease` (the full hash
    /// the remote branch had) replaces it only while it still has that.
    WorkspacePush {
        ws: WorkspaceId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lease: Option<String>,
        /// With `lease`: how many remote commits the user was shown and
        /// agreed to drop; refused when there are more.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dropping: Option<u64>,
    },
    /// The branch's pull request and its checks, through `gh`.
    WorkspacePr {
        ws: WorkspaceId,
    },
    /// Open a pull request for the pushed branch through `gh`.
    WorkspacePrCreate {
        ws: WorkspaceId,
        title: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        body: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        base: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        draft: bool,
    },
    /// The repository of `pane` and whether it is trusted in perch.
    WorktreeInfo {
        pane: PaneId,
    },
    /// Move a chat's folder (#111), a direct child of `[chats] dir`, to
    /// `dest` (absolute, not there yet, its parent a folder), so it can be
    /// opened as a workspace. Refused while a pane still uses the folder, and
    /// from inside a pane. Answers `{ok:true, path}` with the new folder.
    /// With `check`, only validates (no busy check, nothing moves), so a
    /// client can stop the chat's agent only once the move would work.
    /// The destination never inherits an old trust entry.
    ChatToWorkspace {
        path: String,
        dest: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        check: bool,
    },
    /// `Command::CloseWorkspace` for the CLI. Like it, refused from inside a
    /// pane only with `remove_worktree`.
    CloseWorkspace {
        ws: WorkspaceId,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        remove_worktree: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        force: bool,
    },
    /// What setup finds on this machine (#35): the agent CLIs, whether they
    /// are installed and signed in, and Tailscale. Attached clients only;
    /// refused inside a pane.
    SetupStatus,
    /// Make `preset` the default, and for an agent preset set its model and
    /// permission mode (#35). Written to config.toml. Refused inside a pane.
    SetupDefaults {
        preset: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<String>,
    },
    /// Whether the setup wizard was finished or skipped on any device of
    /// this environment (#227), so a newly paired one doesn't show it again;
    /// `mark` records that it was. Refused inside a pane.
    SetupSeen {
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        mark: bool,
    },
    /// Every agent preset as a provider account (#76), with whether its CLI
    /// is installed and signed in. Env values never come back, only names.
    /// Attached clients only; refused inside a pane.
    Providers,
    /// Change one provider account (#76), written to config.toml.
    ProviderSet {
        preset: String,
        #[serde(flatten)]
        change: ProviderChange,
    },
    /// Sign in to a provider account from the app (#248): `action` is
    /// `start`, `poll`, `input` (a pasted `code`) or `cancel`. The CLI's own
    /// sign-in runs on the daemon; its page and code come back. Refused in a pane.
    ProviderLogin {
        preset: String,
        action: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<String>,
    },
    /// Another account of `from`'s provider (#76): a copy of the preset with
    /// its own config folder, so it signs in separately.
    ProviderAccountAdd {
        from: String,
        name: String,
    },
    /// Local model runtimes and agent CLIs on this machine, and the vetted
    /// packages that fit (#79). Attached clients only; refused in a pane.
    ProviderSuggest,
    /// The daemon settings a client may change (#173), as they are in
    /// config.toml. Secret values never come back. Refused inside a pane.
    Settings,
    /// Change daemon settings in config.toml (#173): setting key to its new
    /// value, null for its default. All or nothing. Refused inside a pane.
    SettingsSet {
        values: BTreeMap<String, Value>,
    },
    /// Read the configured text model, without credentials or URL.
    SmallModelStatus,
    /// Return editable text or test connectivity with a fixed message.
    SmallModelGenerate {
        task: SmallModelTask,
        #[serde(default)]
        text: String,
    },
    /// Auto model (#159): a one-shot Haiku call reads a new thread's first
    /// message and picks `haiku`, `sonnet` or `opus`. Replies `{ok, model,
    /// why, fallback}`; anything that fails is `sonnet` with `fallback` and
    /// the reason in `why`. `preset`: the Claude account to ask with (its
    /// command and env), else the first Claude preset. Full scope, refused
    /// inside a pane.
    RouteModel {
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        preset: Option<String>,
    },
    /// Install a vetted package (#79). Without `confirm` the reply is the
    /// plan (URL, pinned hash, folder, exact commands, preset) and its hash;
    /// sending that hash back as `confirm` runs exactly that plan.
    ProviderInstall {
        package: String,
        /// `ollama`, `lmstudio` or `openai` (with `base_url`) to point the
        /// agent at a local or own model.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        runtime: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        base_url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        confirm: Option<String>,
    },
    /// The speech engine and Whisper models on this server, and the running
    /// install if there is one (#72). Attached clients only; refused in a
    /// pane, like the three requests below.
    DictationSetup,
    /// Install the pinned whisper.cpp build (if the server has no engine)
    /// and `model`. Without `confirm` the reply is the plan (URLs, pinned
    /// hashes, sizes, folders) and its hash; sending that hash back as
    /// `confirm` starts exactly that plan. Progress is in `DictationSetup`.
    DictationInstall {
        model: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        confirm: Option<String>,
    },
    /// Stop the running install and remove what it downloaded so far.
    DictationCancel,
    /// Remove a model perch downloaded.
    DictationRemove {
        model: String,
    },
    /// The Web Push key, how many phones are subscribed and the ntfy topic
    /// (#35). The ntfy token itself is never sent back.
    NotifyStatus,
    /// Send rings to a browser's push subscription (#35). The endpoint must
    /// be one of the browsers' push services.
    PushSubscribe {
        endpoint: String,
        /// The subscription's P-256 key, base64url (65 bytes).
        p256dh: String,
        /// The subscription's auth secret, base64url (16 bytes).
        auth: String,
    },
    PushUnsubscribe {
        endpoint: String,
    },
    /// Set the ntfy topic URL and token in config.toml (#35); a null URL
    /// turns ntfy off. A null token keeps the one set, "" removes it.
    NtfySet {
        #[serde(default)]
        url: Option<String>,
        #[serde(default)]
        token: Option<String>,
    },
    /// Send a test notification to every phone and ntfy (#35).
    NotifyTest,
    /// Turn notification kinds and their sound on or off (#85); a missing
    /// field stays as it is.
    NotifyKinds {
        #[serde(default)]
        finished: Option<bool>,
        #[serde(default)]
        needs_you: Option<bool>,
        #[serde(default)]
        failed: Option<bool>,
        #[serde(default)]
        sound: Option<bool>,
    },
    /// Full-text search over the stored agent history (#29), newest first.
    /// Full scope like every request; history holds tool output.
    Search(SearchReq),
    /// A page of transcript updates. Local line protocol only.
    HistoryExport(HistoryExportReq),
    /// Address a named profile in this open agent thread (#34).
    ProfileMention {
        thread: PaneId,
        handle: String,
        text: String,
    },
    /// Agent memory is only available to attached full-scope clients.
    Memory(MemoryRequest),
    /// One message in a thread to one or more named profiles (#36). Their
    /// replies show in the thread, and they may bring each other in.
    RoomSay {
        thread: PaneId,
        handles: Vec<String>,
        text: String,
    },
    /// The profiles that can be mentioned: handle, name and avatar only.
    Profiles,
    /// Everything profile `handle` holds, to edit it (#120). Instructions and
    /// memory are private: full scope, refused inside a pane.
    ProfileGet {
        handle: String,
    },
    /// Write `profiles/<handle>.toml` as a `0600` file (#120). With `create`
    /// the handle must be free, without it the profile must exist.
    ProfileSave {
        handle: String,
        profile: ProfileFields,
        #[serde(default)]
        create: bool,
        /// The `rev` of the `ProfileGet` an edit started from.
        #[serde(default)]
        rev: Option<String>,
    },
    /// Delete profile `handle`'s file at the revision the client confirmed (#120).
    ProfileDelete {
        handle: String,
        rev: String,
    },
    /// Profile `handle`'s own picture, base64, and its type.
    ProfilePicture {
        handle: String,
    },
    /// Give profile `handle` its own picture (a square PNG, WebP or JPEG of
    /// at most 1 MiB, base64), or with no `data` take it away. `rev` is the
    /// `ProfileGet` revision the change starts from.
    ProfilePictureSet {
        handle: String,
        rev: String,
        #[serde(default)]
        data: Option<String>,
    },
    /// The TCP ports a pane's processes listen on and the pane's preview
    /// base path (#47). The path is the preview's only credential.
    PanePorts {
        pane: PaneId,
    },
    /// The slash commands agent pane `pane` offers (#82): name, description
    /// and argument hint, as its provider reported them.
    AgentCommands {
        pane: PaneId,
    },
    /// The files in agent pane `pane`'s scratch folder (#113) and how full
    /// the scratch area is. Download one with `GET /files/<pane>?area=scratch&path=`.
    ScratchList {
        pane: PaneId,
    },
    /// Delete one file from agent pane `pane`'s scratch folder (#113): a path
    /// relative to it, as `scratch_list` names it. Plain files only.
    ScratchDelete {
        pane: PaneId,
        path: String,
    },
    /// The slash commands a new agent of `provider` in `cwd` (none: a No
    /// folder chat) would offer, for the start screen (#122). Attached
    /// clients only; refused inside a pane.
    FolderCommands {
        provider: String,
        #[serde(default)]
        cwd: Option<PathBuf>,
    },
    /// The sub-folders of `path` (none: the home folder) on the machine the
    /// daemon runs on, for the start screen's folder browser (#75): folder
    /// names only, at most 200, those starting with `prefix`, hidden ones
    /// only with `hidden` (or a `.` prefix). Full scope like starting an
    /// agent in the folder; refused inside a pane.
    BrowseFolders {
        #[serde(default)]
        path: Option<PathBuf>,
        #[serde(default)]
        prefix: String,
        #[serde(default)]
        hidden: bool,
    },
    /// Files and folders in agent pane `pane`'s folder that fit `query`
    /// (#82), for `@path` in the composer. Names only, never contents.
    AgentFiles {
        pane: PaneId,
        #[serde(default)]
        query: String,
    },
    /// The MCP servers handed to agents and the skills on this machine
    /// (#84). Secret values never come back, only their names. Attached
    /// clients only; refused inside a pane.
    Mcp,
    /// Add MCP server `name`, or change it, in config.toml (#84).
    McpSet {
        name: String,
        #[serde(flatten)]
        change: McpChange,
    },
    McpRemove {
        name: String,
    },
    /// Start or request MCP server `name` and list its tools (#344), with a
    /// time limit. With `draft`, the saved server (or a new one) with that
    /// change applied is tried instead, and nothing is saved or kept.
    /// Without `name`, every enabled server is tried. Attached clients only;
    /// refused inside a pane.
    McpTest {
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        draft: Option<McpChange>,
    },
    /// Hide skill `name` from the composer's slash menu, or show it (#84).
    SkillSet {
        name: String,
        hidden: bool,
    },
    /// Token history per day, account and model with its API-equivalent
    /// cost (#220). Read-only: view devices and panes may ask; it never
    /// starts a scan. `offsets` turns stored UTC time into the viewer's days.
    UsageHistory {
        #[serde(default)]
        offsets: Vec<UtcOffset>,
        /// Leave out days before this time (ms since the epoch).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        since: Option<i64>,
        /// Also give the same counts split by session (#226), for a client
        /// that adds up several environments and counts a session in two of
        /// them once.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        sessions: bool,
    },
    /// Read new lines of the session logs now (#220). Refused inside a pane.
    UsageScan,
}

/// The viewer's UTC offset from `from_ms` on, for day boundaries (#220): a
/// client sends the offsets of its time zone over the range it shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct UtcOffset {
    pub from_ms: i64,
    pub minutes: i32,
}

/// What `McpSet` changes; a field left out stays as it is. A new server
/// needs `command` or `url`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct McpChange {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<Vec<String>>,
    /// "" switches the server back to a command.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub projects: Option<Vec<std::path::PathBuf>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    /// The agents it goes to (#344): `claude`, `codex` or both.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents: Option<Vec<String>>,
    /// Write-only, never sent back.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env_set: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub env_remove: Vec<String>,
    /// Write-only, never sent back.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub header_set: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub header_remove: Vec<String>,
}

/// One page of the local transcript feed. The date is inclusive, in Unix milliseconds.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct HistoryExportReq {
    pub cursor: Option<String>,
    pub since_ms: Option<u64>,
    pub agent: Option<String>,
}

/// What `ProviderSet` changes; a field left out stays as it is.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ProviderChange {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    /// The CLI: an absolute path or a name on `PATH`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<String>,
    /// Extra launch arguments, checked against the forbidden flags.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<String>>,
    /// The default model; "" clears it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<String>>,
    /// The account's colour in the model picker (#174), `#rrggbb`; "" clears it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Environment variables to set. Write-only: never sent back.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env_set: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub env_remove: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SmallModelTask {
    Test,
    Title,
    Branch,
    Commit,
    PullRequest,
}

impl Request {
    /// Requests a process inside a pane may not make: they start agents
    /// somewhere new, change what is on disk, delete or read every agent's
    /// stored history (#29), or read other worktrees' file names (#43).
    pub fn refused_in_pane(&self) -> bool {
        matches!(
            self,
            Request::AgentsPurge { .. }
                | Request::HomePrompt { .. }
                | Request::Search(_)
                | Request::AgentReply { .. }
                | Request::PaneFolderTrustInfo { .. }
                | Request::SetupStatus
                | Request::AppearanceSet { .. }
                | Request::SetupDefaults { .. }
                | Request::SetupSeen { .. }
                | Request::Providers
                | Request::ProviderSet { .. }
                | Request::ProviderAccountAdd { .. }
                | Request::ProviderLogin { .. }
                | Request::Mcp
                | Request::McpSet { .. }
                | Request::McpRemove { .. }
                | Request::McpTest { .. }
                | Request::SkillSet { .. }
                | Request::ProviderSuggest
                | Request::Settings
                | Request::SettingsSet { .. }
                | Request::SmallModelStatus
                | Request::SmallModelGenerate { .. }
                | Request::RouteModel { .. }
                | Request::ProviderInstall { .. }
                | Request::DictationSetup
                | Request::DictationInstall { .. }
                | Request::DictationCancel
                | Request::DictationRemove { .. }
                | Request::NotifyStatus
                | Request::PushSubscribe { .. }
                | Request::PushUnsubscribe { .. }
                | Request::NtfySet { .. }
                | Request::NotifyTest
                | Request::NotifyKinds { .. }
                | Request::ProfileMention { .. }
                | Request::RoomSay { .. }
                | Request::Profiles
                | Request::ProfileGet { .. }
                | Request::ProfileSave { .. }
                | Request::ProfileDelete { .. }
                | Request::ProfilePicture { .. }
                | Request::ProfilePictureSet { .. }
                | Request::PanePorts { .. }
                | Request::AgentCommands { .. }
                | Request::ScratchList { .. }
                | Request::ScratchDelete { .. }
                | Request::AgentFiles { .. }
                | Request::FolderCommands { .. }
                | Request::BrowseFolders { .. }
                | Request::ScheduleSave { .. }
                | Request::ScheduleDelete { .. }
                | Request::ScheduleRun { .. }
                | Request::ScheduleEnable { .. }
                | Request::ProposalAccept { .. }
                | Request::ProposalReject { .. }
                | Request::SecretAnswer { .. }
                | Request::SecretDecline { .. }
                | Request::WatcherList
                | Request::WatcherGet { .. }
                | Request::WatcherItemGet { .. }
                | Request::WatcherSave { .. }
                | Request::WatcherEnable { .. }
                | Request::WatcherDelete { .. }
                | Request::WatcherPoll { .. }
                | Request::WatcherDecide { .. }
                | Request::RepoSuggest { .. }
                | Request::RepoCheck { .. }
                | Request::NewWorktree { .. }
                | Request::WorktreeConflicts
                | Request::WorkspaceDiff { .. }
                | Request::DiffHunk { .. }
                | Request::DiffComment { .. }
                | Request::WorkspaceGit { .. }
                | Request::WorkspaceCommit { .. }
                | Request::WorkspacePush { .. }
                | Request::WorkspacePr { .. }
                | Request::WorkspacePrCreate { .. }
                | Request::CloseWorkspace {
                    remove_worktree: true,
                    ..
                }
                | Request::ChatToWorkspace { .. }
                | Request::UsageScan
        )
    }
}

/// What `diff_hunk` does (#41).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HunkAction {
    /// An unstaged hunk into the index.
    Stage,
    /// A staged hunk out of the index (the file keeps it).
    Unstage,
    /// Undo an unstaged hunk in the file.
    Revert,
    /// Add an untracked file to the index.
    StageFile,
}

/// What an `automation_mode` command names (#183).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutomationKind {
    Schedule,
    Watcher,
}

/// What a `pr_watch` command does (#182).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrAction {
    Link,
    Unlink,
    Stop,
    Resume,
    /// Send what waits as soon as the thread is idle, past a hold.
    Deliver,
    /// Let events wake the thread in the Auto or Bypass mode it runs in now.
    AllowElevated,
    DenyElevated,
}

/// A pull request a thread watches (#182), as clients see it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrLinkMeta {
    pub repo: String,
    pub number: u64,
    pub url: String,
    /// "created": the thread opened it; "manual": a person linked it.
    pub how: String,
    pub watching: bool,
    /// "merged" or "closed": watching ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended: Option<String>,
    /// The Auto or Bypass mode a person let events wake the thread in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_mode: Option<String>,
    /// Events waiting for the thread.
    pub waiting: usize,
    /// Why waiting events are not sent on their own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held: Option<String>,
    /// Comments and reviews skipped because their author can't write to the
    /// repository, or is a bot.
    pub ignored: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// What waits, clipped, so a person sees it before sending it on.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pending: Vec<PrPendingMeta>,
}

/// One waiting pull request event (#182). Every string but `kind` may come
/// from GitHub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrPendingMeta {
    /// Named in `pr_watch` `deliver`: the events the person saw.
    pub key: String,
    pub kind: String,
    /// The event as the message puts it, without the fences around GitHub
    /// text: everything of it the thread would get.
    pub text: String,
    /// Written by the daemon's own GitHub account outside the work of any
    /// perch thread.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub own: bool,
    /// Past the message's size limit: not sent, the thread is told to look.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub left_out: bool,
}

/// One value an agent asks for (#184): `name` (`[a-z0-9_]`, the file name)
/// and a `label` shown to the person.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SecretField {
    pub name: String,
    pub label: String,
}

/// A secret request waiting for a person (#184). Labels and the reason are
/// shown as plain text; there is no value in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SecretRequestMeta {
    pub id: u64,
    /// The asking thread (agent id) and its pane.
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pane: Option<PaneId>,
    pub fields: Vec<SecretField>,
    pub reason: String,
    pub created_ms: u64,
    /// Unanswered at this time, it expires and the agent is told.
    pub expires_ms: u64,
}

/// A secret value a person typed (#184). It is only ever read from a client
/// and written to a private file: `Debug` and `Serialize` never print it, it
/// has no `Display`, and its memory is zeroed when it is dropped.
#[derive(Clone, PartialEq, Eq)]
pub struct SecretValue(String);

impl SecretValue {
    #[cfg(test)]
    pub fn new(value: &str) -> Self {
        Self(value.to_string())
    }

    /// The bytes, for the private file only.
    pub fn expose(&self) -> &[u8] {
        self.0.as_bytes()
    }
}

impl Drop for SecretValue {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.0);
    }
}

impl fmt::Debug for SecretValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SecretValue(<redacted>)")
    }
}

impl Serialize for SecretValue {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str("<redacted>")
    }
}

impl<'de> Deserialize<'de> for SecretValue {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visit;
        impl serde::de::Visitor<'_> for Visit {
            type Value = SecretValue;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a secret value as a string")
            }
            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<SecretValue, E> {
                Ok(SecretValue(v.to_string()))
            }
            fn visit_string<E: serde::de::Error>(self, v: String) -> Result<SecretValue, E> {
                Ok(SecretValue(v))
            }
        }
        deserializer.deserialize_str(Visit)
    }
}

/// A schedule as a client creates or edits it (#26): an agent preset, a
/// prompt and a folder, started on a five-field cron expression in the
/// daemon's local time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduleSpec {
    /// None creates a schedule.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<u64>,
    pub name: String,
    /// Five fields, local time. Empty for a one-time schedule (`once`).
    pub cron: String,
    /// Run once at this local date and time, `YYYY-MM-DDTHH:MM`, instead of
    /// on `cron`. The schedule shows as done afterwards.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub once: Option<String>,
    /// An existing thread (its agent id): the prompt goes in as a new turn
    /// there, queued when it is busy, instead of starting a new agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
    /// An agent preset (`agent = "claude"` or `"codex"`).
    pub preset: String,
    pub prompt: String,
    /// The folder the agent runs in; it must exist (no fallback).
    pub cwd: PathBuf,
    #[serde(default = "yes")]
    pub enabled: bool,
    /// Bumped by the daemon on every change. An edit, run or delete naming a
    /// schedule must carry the revision it was made from; a stale one (the
    /// schedule changed or was replaced meanwhile) is refused.
    #[serde(default)]
    pub rev: u64,
}

/// What a proposal asks for: a schedule for the proposing thread (#183), a
/// new thread, or settling or archiving one (#186).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProposalKind {
    #[default]
    Schedule,
    Thread,
    Settle,
    Archive,
}

impl ProposalKind {
    pub fn is_schedule(&self) -> bool {
        *self == ProposalKind::Schedule
    }
}

/// A proposal an agent made, waiting in the inbox: a schedule for its own
/// thread (#183), a new thread or settling or archiving one (#186).
/// Rendered as plain text.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposalMeta {
    pub id: u64,
    /// The proposing thread (agent id) and its pane.
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pane: Option<PaneId>,
    pub prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub once: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub cron: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub created_ms: u64,
    #[serde(default, skip_serializing_if = "ProposalKind::is_schedule")]
    pub kind: ProposalKind,
    /// A new thread: the folder it starts in, resolved, and its title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Settle or archive: the thread (agent id), its title as perch has it
    /// (never the agent's words) and its pane.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_pane: Option<PaneId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduleMeta {
    #[serde(flatten)]
    pub spec: ScheduleSpec,
    /// The next run, Unix ms (None while disabled or never).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_run: Option<u64>,
    /// `prompt` is cut short (`schedules` to watchers); `schedule_get` has
    /// the whole one.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub prompt_clipped: bool,
    /// `auto` or `bypassPermissions` when a person let the schedule run in
    /// it (#183); None: the preset's mode. Not part of `ScheduleSpec`, so a
    /// save can't set it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    /// An edit put it back to Ask (#183).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mode_dropped: bool,
    /// A one-time schedule that has fired.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub done: bool,
    /// The newest runs first.
    pub runs: Vec<RunMeta>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Running,
    NeedsYou,
    Done,
    Failed,
    /// Stopped at a usage limit (parked, #31).
    Limit,
    /// Not started: the previous run was still going, too many were, or the
    /// time was missed while perch was down.
    Skipped,
}

impl RunStatus {
    /// Still going: counts against the concurrency limit and blocks the
    /// schedule's next run.
    pub fn active(self) -> bool {
        matches!(self, RunStatus::Running | RunStatus::NeedsYou)
    }

    /// Holds a slot: going, or parked at a usage limit and resuming later
    /// (#31). Counts against `max_concurrent` and blocks the schedule's next
    /// run, so parked runs never pile up and resume together.
    pub fn holds_slot(self) -> bool {
        self.active() || self == RunStatus::Limit
    }
}

/// One run of a schedule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunMeta {
    pub id: u64,
    pub schedule: u64,
    /// The slot it ran for (Unix ms); for a manual run, when it was asked.
    pub scheduled_ms: u64,
    pub started_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_ms: Option<u64>,
    pub status: RunStatus,
    /// Started by `schedule_run`, not by the clock.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub manual: bool,
    /// Why it was skipped or failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The agent pane's stable id (its events).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// The pane, while it is open.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pane: Option<PaneId>,
    /// The agent's last message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

/// A watcher (#30): a source of events, which of them count, and what an
/// agent does with each.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WatcherSpec {
    /// None creates a watcher.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<u64>,
    pub name: String,
    pub source: WatcherSource,
    #[serde(default)]
    pub filter: WatcherFilter,
    pub action: WatcherAction,
    #[serde(default)]
    pub gate: WatcherGate,
    #[serde(default)]
    pub limits: WatcherLimits,
    #[serde(default)]
    pub result: WatcherResult,
    /// Seconds between polls (the daemon raises it to the source's minimum).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval_secs: Option<u64>,
    #[serde(default = "yes")]
    pub enabled: bool,
    /// Bumped by the daemon on every change; see `ScheduleSpec::rev`.
    #[serde(default)]
    pub rev: u64,
}

impl WatcherSpec {
    /// Source, output kind and agent folder bound to a GitHub publishing decision.
    pub(crate) fn publication_target(
        &self,
    ) -> Option<(ResultKind, &WatcherSource, &std::path::Path)> {
        matches!(self.result.kind, ResultKind::Comment | ResultKind::Pr).then_some((
            self.result.kind,
            &self.source,
            self.action.cwd.as_path(),
        ))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WatcherSource {
    /// Open issues of `owner/name`, read with `gh`.
    GithubIssues { repo: String },
    /// Pull request review comments.
    GithubReviewComments { repo: String },
    /// Failed GitHub Actions runs.
    GithubCi { repo: String },
    /// New messages in a Maildir folder.
    Mail { dir: PathBuf },
    /// `POST /hook/<id>` on the daemon's listener.
    Webhook,
    /// A five-field cron expression in the daemon's local time.
    Schedule { cron: String },
    /// New and changed files under a folder.
    Files {
        dir: PathBuf,
        /// `*` matches any run of characters of the path below `dir`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pattern: Option<String>,
    },
    /// Tasks handed over by a remote MCP client (#39).
    Mcp,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct WatcherFilter {
    /// Who may trigger: GitHub logins or mail addresses. Everyone behind an
    /// event has to be listed.
    pub authors: Vec<String>,
    /// Every one of these labels has to be set.
    pub labels: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contains: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WatcherAction {
    /// An agent preset.
    pub preset: String,
    /// `{{title}}`, `{{body}}`, `{{author}}`, `{{url}}`, `{{number}}`.
    pub prompt: String,
    /// The folder the agent runs in, or the repository of its worktree.
    pub cwd: PathBuf,
    /// A new git worktree and branch per item.
    #[serde(default)]
    pub worktree: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WatcherGate {
    /// Each item waits in the inbox for approval.
    #[default]
    Ask,
    Auto,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct WatcherLimits {
    /// Items of this watcher running at once.
    pub max_concurrent: u32,
    /// Stop an item whose agent reports a higher cost (US cents).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_cost_cents: Option<u64>,
    /// Stop an item that runs longer.
    pub max_minutes: u32,
    /// Stop an item whose agent starts more sub-agents than this.
    pub max_subagents: u32,
}

impl Default for WatcherLimits {
    fn default() -> Self {
        Self {
            max_concurrent: 1,
            max_cost_cents: None,
            max_minutes: 60,
            max_subagents: 3,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct WatcherResult {
    pub kind: ResultKind,
    /// A comment or pull request waits in the inbox before it is published.
    pub review: bool,
}

impl Default for WatcherResult {
    fn default() -> Self {
        Self {
            kind: ResultKind::None,
            review: true,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResultKind {
    #[default]
    None,
    Notify,
    Comment,
    Pr,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WatcherMeta {
    #[serde(flatten)]
    pub spec: WatcherSpec,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_poll: Option<u64>,
    /// Why the last poll failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Events dropped by the author allowlist, and the newest reason.
    #[serde(default)]
    pub ignored: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_ignored: Option<String>,
    /// `spec.action.prompt` is cut short (`watchers` to subscribers).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub prompt_clipped: bool,
    /// See `ScheduleMeta::permission_mode` (#183).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mode_dropped: bool,
    /// The newest items first.
    pub items: Vec<ItemMeta>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemStatus {
    /// Waiting in the inbox for approval to start.
    Pending,
    /// Approved, waiting for a free slot.
    Queued,
    /// Its worktree is being made.
    Starting,
    Running,
    NeedsYou,
    /// Its result is being checked before review or publishing.
    Finishing,
    /// Waiting in the inbox for approval to publish the result.
    Review,
    Publishing,
    Done,
    Failed,
    Rejected,
}

impl ItemStatus {
    /// Counts against the concurrency limits.
    pub fn holds_slot(self) -> bool {
        use ItemStatus::*;
        matches!(self, Starting | Running | NeedsYou | Finishing | Publishing)
    }

    pub fn ended(self) -> bool {
        use ItemStatus::*;
        matches!(self, Done | Failed | Rejected)
    }
}

/// One event a watcher took, and what became of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ItemMeta {
    pub id: u64,
    pub watcher: u64,
    /// The watcher revision it was made from.
    pub rev: u64,
    pub status: ItemStatus,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number: Option<u64>,
    /// The whole first prompt: what approving it sends to the agent.
    pub prompt: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub prompt_clipped: bool,
    pub created_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pane: Option<PaneId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// The agent's last message: the text of a comment or pull request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// The commit a pull request publishes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SearchReq {
    pub query: String,
    /// `words` (the default): what was typed, as plain words and quoted
    /// phrases. `fts`: an FTS5 query expression.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    /// An agent id (`AgentMeta.id`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// The agent of this open pane.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pane: Option<u32>,
    /// The agents open in this workspace, by id or name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    /// Milliseconds since the epoch, inclusive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<u64>,
    /// Milliseconds since the epoch, exclusive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<u64>,
    /// The `next` of the previous page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<usize>,
}

fn full_scope() -> Scope {
    Scope::Full
}

fn yes() -> bool {
    true
}
