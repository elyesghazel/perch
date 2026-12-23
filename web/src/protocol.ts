// The daemon's wire protocol (docs/v2-daemon.md, src/proto.rs): JSON text
// frames tagged with `t`, PTY bytes in binary frames
// `[u8 kind][u32 pane][u64 offset][bytes]`, big endian.

import type { ProfileFields } from "./profiles";
import type { Appearance, AppearanceEdit } from "./appearance";

export const PROTOCOL_VERSION = 2;

export const OUTPUT = 0;
export const SNAPSHOT = 1;
export const INPUT = 2;
const HEADER_LEN = 13;

export type PaneId = number;

/** Horizontal: side by side (a | b). Vertical: stacked (a over b). */
export type Split = "Horizontal" | "Vertical";

export type Node = { Leaf: PaneId } | { Split: { split: Split; ratio: number; a: Node; b: Node } };

export type RingKind = "attention" | "done";
export type AgentState = "starting" | "working" | "done" | "needs_input" | "exited";

export interface Ring {
  kind: RingKind;
  message: string;
  /** serde's SystemTime. */
  at?: { secs_since_epoch: number; nanos_since_epoch: number };
}

export interface PaneMeta {
  id: PaneId;
  title: string;
  name: string | null;
  cwd: string | null;
  branch: string | null;
  /** Git repository root; absent outside a repository or from older daemons. */
  project?: string | null;
  fg: string;
  ring: Ring | null;
  working: boolean;
  exited: number | null;
  last_message: string | null;
  parent: PaneId | null;
  state: AgentState;
  size: [number, number];
  /** A terminal pane that rang with an agent CLI in the foreground: Enter /
   * Esc answer its prompt. Absent for a plain shell and from older daemons. */
  asking?: boolean;
  /** Set for structured agent panes (a chat, not a terminal). */
  agent?: AgentMeta | null;
}

export interface AgentQuestion {
  question: string;
  multiSelect: boolean;
  options: { label: string; description: string }[];
}

/** A tool call an agent waits on you for. Every string is the agent's:
 * untrusted, render as text only. */
export interface PendingPermission {
  home_note?: string;
  request_id: string;
  tool_use_id: string | null;
  tool_name: string;
  description: string | null;
  input: unknown;
  blocked_path: string | null;
  suggestions: unknown[];
  event: number;
  /** Counts the agent's requests from 1; the terminal view answers by it. */
  number?: number;
  /** `input` here is clipped; the `permission` event has it whole. */
  truncated?: boolean;
  /** A one-line summary can hide part of the input: allow only from a view
   * that shows all of it (the daemon refuses otherwise). */
  needs_review?: boolean;
  questions?: AgentQuestion[];
}

export interface AgentMeta {
  home?: boolean;
  finished_ms?: number;
  changed_lines?: [number, number];
  generated_title?: string;
  /** Set on a mentioned profile's session (#34). */
  profile?: { handle: string; name: string; avatar?: string | null } | null;
  id: string;
  provider: string;
  session_id?: string;
  model?: string;
  /** The name of the model it runs, e.g. "Opus 5.5" (#174): the provider's
   * own or perch's fallback table's. Absent: unknown, show the id. */
  model_name?: string;
  /** The agent preset (provider account) it runs from (#174). */
  preset?: string;
  /** The model picked for it (#77); `model` is what it reports running. */
  picked_model?: string;
  /** Reasoning effort picked for it (#77); absent: the default. */
  effort?: string;
  permission_mode: string;
  last_event: number;
  /** Runs without its folder's project settings: the folder is not trusted in perch. */
  untrusted?: boolean;
  busy: boolean;
  /** A Codex pet's process opens its thread for a queued prompt; Stop ends the start. */
  starting?: boolean;
  running: boolean;
  pending: PendingPermission[];
  /** The provider stopped at a usage limit; `agent_handoff` continues elsewhere. */
  limit?: AgentLimit;
  /** Providers this thread ran on before; switching back resumes their session. */
  parked?: string[];
  /** Context, tokens, cost and run time, as far as they are known. */
  meters?: AgentMeters;
  /** Usage of open helpers, derived by the client. */
  helperUsage?: { tokens?: number; microUsd?: number };
  /** The agent's newest todo list (#46), its own text: show it as text only. */
  plan?: AgentPlan;
  /** Prompts waiting for the running turn to end, next first (#80). */
  queue?: QueuedPrompt[];
  /** The user stopped a turn: the queue waits until a prompt is added or sent. */
  queue_held?: boolean;
  /** Held because a perch restart found the queue. */
  queue_held_restart?: boolean;
  /** Context use in percent from which the pane offers "Continue in new thread" (#57). */
  continue_at?: number;
  /** The handoff brief asked for with `agent_brief`. */
  brief?: AgentBrief;
  /** The thread this one was continued in. */
  continued_to?: AgentLink;
  /** The thread this one continues. */
  continued_from?: AgentLink;
  /** The thread this one is a side chat of (#234). */
  side_of?: AgentLink;
  /** Put aside until the next prompt or a restore: listed under Settled. */
  settled?: boolean;
  /** Out of the layout until restored (#32): listed under Archived. */
  archived?: boolean;
  /** Never archived automatically. */
  pinned?: boolean;
  memory_notice?: MemoryNotice;
  /** Sub-agents the provider runs inside this thread (#121). */
  subagents?: SubAgent[];
  /** Pull requests whose reviews, comments, CI and merge wake this thread (#182). */
  pull_requests?: PrLinkMeta[];
  /** The thread waits for its helpers in the background and is woken when they settle (#240). */
  waiting_for?: HelperWaitMeta;
}

/** A background wait for helpers (#240): how many still work and their names (plain text). */
export interface HelperWaitMeta {
  count: number;
  names?: string[];
}

export type PrAction = "link" | "unlink" | "stop" | "resume" | "deliver" | "allow_elevated" | "deny_elevated";

/** A pull request a thread watches (#182). */
export interface PrLinkMeta {
  repo: string;
  number: number;
  url: string;
  /** "created": the thread opened it; "manual": a person linked it. */
  how: "created" | "manual";
  watching: boolean;
  ended?: "merged" | "closed";
  /** The Auto or Bypass mode a person let events wake the thread in. */
  allowed_mode?: string;
  waiting: number;
  held?: string;
  ignored: number;
  error?: string;
  /** What waits, as it would be sent; GitHub text inside `text`. */
  pending?: PrPendingMeta[];
}

export interface PrPendingMeta {
  /** Named back in a confirmed "Send now": only these go. */
  key: string;
  kind: string;
  /** Exactly what the message carries for it, fences aside. */
  text: string;
  /** Written by the daemon's own GitHub account outside any thread's work. */
  own?: boolean;
  /** Past what one message holds: it keeps waiting. */
  left_out?: boolean;
}

/** A provider's own sub-agent: no pane of its own, listed under its thread. */
export interface SubAgent {
  id: string;
  title: string;
  state: "working" | "done" | "failed" | "unknown";
}

/** A prompt waiting in an agent's queue (#80). */
export interface QueuedPrompt {
  id: number;
  text: string;
  /** A parked Codex pet's resume. */
  resume?: boolean;
}

/** `item` is a queued prompt's id; `id` belongs to the request. */
export type QueueAction =
  | { action: "add"; text: string }
  | { action: "edit"; item: number; text: string }
  | { action: "remove"; item: number }
  | { action: "move"; item: number; to: number }
  | { action: "send"; item: number };

export type MemoryMode = "off" | "ask" | "automatic";

export type MemoryNotice =
  | { state: "offer"; id: string; text: string }
  | { state: "saved"; id: string };

export type MemoryAction =
  | { action: "list" | "scan" }
  | { action: "import"; sources: string[] }
  | { action: "set_mode"; mode: MemoryMode; expect: MemoryMode }
  | { action: "save" | "dismiss" | "undo"; pane: PaneId; id: string }
  | { action: "edit"; id: string; rev: number; text: string }
  | { action: "delete"; id: string; rev: number };

export type ThreadAction = "settle" | "archive" | "restore" | "pin" | "unpin";

/** A handoff brief (#57). The text is the agent's, untrusted: show it as text
 * and never send it without the person pressing Send. */
export interface AgentBrief {
  state: "waiting" | "writing" | "ready";
  since_ms: number;
  text?: string;
  /** The id of the `brief` event, once ready. */
  event?: number;
}

/** The other end of a "continued in" / "continued from" link, by agent id. */
export interface AgentLink {
  agent: string;
  provider: string;
  title: string;
}

export interface AgentCompaction {
  /** The id of the newest `compaction` event. */
  event: number;
  count: number;
  /** "auto" or "manual", when the provider says. */
  trigger?: string;
  pre_tokens?: number;
  post_tokens?: number;
}

export type AgentPlanStatus = "pending" | "in_progress" | "completed";

export interface AgentPlanItem {
  text: string;
  /** Claude's present-tense form, for the item in progress. */
  active?: string;
  status: AgentPlanStatus;
}

/** The todo list an agent keeps (#46): Claude's TodoWrite, Codex's plan. */
export interface AgentPlan {
  items: AgentPlanItem[];
  /** Codex's note on why the plan changed. */
  explanation?: string;
  /** Who wrote it; after a handoff it may be the previous provider. */
  provider: string;
  updated_ms: number;
}

/** What an agent has used. Everything but the run times is the provider's own
 * report; a field it didn't report is absent. */
export interface AgentMeters {
  context_tokens?: number;
  context_window?: number;
  /** The context size at which the provider compacts on its own. */
  compact_at?: number;
  /** Tokens the provider session used in total. */
  total_tokens?: number;
  /** The newest compaction of the current provider session. */
  compaction?: AgentCompaction;
  /** The newest session cost, and the provider that reported it. */
  cost?: { micro_usd: number; provider: string };
  /** Time in finished turns, measured by the daemon. */
  run_ms: number;
  last_turn_ms?: number;
  /** When the running turn started (Unix ms). */
  turn_started_ms?: number;
}

export interface AgentLimit {
  provider: string;
  /** The id of the `limit` event. */
  event: number;
  reason: string;
  /** Unix seconds, when the provider said. */
  resets_at?: number;
  /** Unix seconds: when perch resumes the parked session by itself. */
  resume_at?: number;
}

/** One structured agent event; `kind` picks the other fields. */
export interface AgentEvent {
  id: number;
  ts: number;
  kind: string;
  [field: string]: unknown;
}

export interface WorkspaceMeta {
  id: number;
  name: string | null;
  root: Node;
  focus: PaneId;
  /** The git worktree perch created for this workspace (#40). */
  worktree?: WorktreeMeta;
}

export interface WorktreeMeta {
  path: string;
  branch: string;
  /** The main repository's working tree. */
  repo: string;
  /** The commit it branched from. */
  base: string;
}

export interface WorktreeSpec {
  branch: string;
  base?: string;
  path?: string;
}

export type ServerMsg =
  | {
      t: "welcome";
      proto: number;
      version: string;
      env: string;
      client_id: number;
      instance?: string;
      features?: string[];
      /** Where No folder chats live (#111); older daemons leave it out. */
      chats_dir?: string;
      /** Something wrong that holds as long as the daemon runs. */
      warning?: string;
    }
  | { t: "state"; rev: number; workspaces: WorkspaceMeta[]; panes: PaneMeta[]; usage?: ProviderUsage[]; clients?: number; appearance?: Appearance; default_modes?: Record<string, string> }
  | { t: "snapshot_begin"; pane: PaneId; epoch: number; offset: number; rows: number; cols: number }
  | { t: "size"; pane: PaneId; rows: number; cols: number; epoch: number; owner: number | null }
  | { t: "error"; message: string }
  | {
      t: "ring";
      pane: PaneId;
      kind: RingKind;
      title: string;
      message: string;
      /** "done", "attention" or "failed" (#85); older daemons send none. */
      notice?: string;
      /** Whether the notification may make a sound (#85). */
      sound?: boolean;
    }
  | { t: "reply"; id: number; result: ReplyResult }
  | { t: "spawned"; pane: PaneId; activate: boolean; agent: boolean }
  | { t: "exited"; pane: PaneId; code: number }
  | { t: "agent_events"; pane: PaneId; agent: string; reset: boolean; events: AgentEvent[] }
  /** `agent_subscribe` was refused for these panes: not subscribed. */
  | { t: "agent_refused"; panes: PaneId[]; message: string }
  | { t: "schedules"; schedules: ScheduleMeta[] }
  | { t: "watchers"; watchers: WatcherMeta[] }
  /** Schedules agents proposed for their own thread (#183), waiting for a person. Full devices outside every pane only. */
  | { t: "proposals"; proposals: ProposalMeta[] }
  /** Secret requests of agents waiting for a person (#184): labels and reasons, never a value. Full devices outside every pane only. */
  | { t: "secrets"; secrets: SecretRequestMeta[] };

/** What a proposal asks for (#186): a schedule for its own thread (#183), a
 * new thread, or to settle or archive a thread. Absent means a schedule. */
export type ProposalKind = "schedule" | "thread" | "settle" | "archive";

/** `proto::ProposalMeta`: something an agent proposed, waiting for a person. */
export interface ProposalMeta {
  id: number;
  /** The proposing thread's agent id. */
  agent: string;
  pane?: PaneId;
  kind?: ProposalKind;
  /** A schedule's or new thread's prompt; "" for settle and archive. */
  prompt: string;
  /** A new thread's folder, resolved by the daemon. */
  folder?: string;
  /** A new thread's title, as the agent suggested it. */
  title?: string;
  /** The thread to settle or archive: its agent id, perch's own title for
   * it, and its pane while it is open. */
  target?: string;
  target_title?: string;
  target_pane?: PaneId;
  /** Local `YYYY-MM-DDTHH:MM` for a one-time proposal. */
  once?: string;
  /** Five-field cron, "" for a one-time proposal. */
  cron?: string;
  reason?: string;
  created_ms: number;
}

/** `proto::SecretField`: one value an agent asks for. */
export interface SecretField {
  /** `[a-z0-9_]`, the file name the value is written to. */
  name: string;
  label: string;
}

/** `proto::SecretRequestMeta`: an agent asks the person for secret values (#184). */
export interface SecretRequestMeta {
  id: number;
  /** The asking thread's agent id. */
  agent: string;
  pane?: PaneId;
  fields: SecretField[];
  reason: string;
  created_ms: number;
  expires_ms: number;
}

/** `proto::ProviderUsage`: where one account's plan stands, by its provider's own report (#65). */
export interface ProviderUsage {
  provider: string;
  /** The daemon's id of the account, valid while it runs. */
  account: string;
  /** The preset of the agent that reported last. */
  label: string;
  /** The agent panes on this account. */
  agents: PaneId[];
  windows: UsageWindow[];
  /** Free limit resets that can be spent; absent when not reported. */
  resets?: number;
  /** The newest attempt to spend one. */
  reset?: { state: "pending" | "done" | "failed"; message: string };
  /** Unix seconds of the last read; 0 while nothing was ever read. */
  updated_at: number;
  /** Why there are no numbers, or why the last read failed (#135). */
  note?: string;
  /** A hash of the sign-in, the same for one login on every daemon (#135);
   * absent while unknown, for an API key or an older CLI. */
  identity?: string;
}

export interface UsageWindow {
  kind: "five_hour" | "weekly" | "other";
  /** Percent, 0 to 100. */
  used: number;
  /** Unix seconds. */
  resets_at?: number;
}

export type Command =
  | {
      op: "new_workspace";
      preset: string;
      cwd_from: PaneId | null;
      cwd?: string;
      area: { width: number; height: number };
      worktree?: WorktreeSpec;
    }
  | { op: "close_workspace"; ws: number; remove_worktree?: boolean; force?: boolean }
  | { op: "set_ratio"; ws: number; path: string; ratio: number }
  | { op: "move_pane"; pane: PaneId; target: PaneId; side: "Left" | "Right" | "Up" | "Down" }
  | { op: "split"; pane: PaneId; preset: string; split: "Horizontal" | "Vertical"; rows: number; cols: number }
  | { op: "close"; pane: PaneId }
  | { op: "rename"; ws: number; name: string | null }
  | {
      op: "new_agent";
      provider?: string;
      preset?: string;
      /** Start in this folder instead of the focused pane's. */
      cwd?: string;
      /** No folder (#111): start in a new empty folder under the chats dir,
       * named after `title` or the prompt's first line. Never with a cwd. */
      chat?: { title?: string };
      cwd_from: PaneId | null;
      prompt?: string;
      area: { width: number; height: number };
      /** Start in this mode instead of the preset's; Bypass needs `confirm_bypass`. */
      permission_mode?: string;
      confirm_bypass?: boolean;
      /** Model for the new agent (checked by the daemon). */
      model?: string;
      /** Reasoning effort, one of the provider's levels (#77). */
      effort?: string;
      /** Continue this agent pane's thread with its ready brief (#57). */
      continue_from?: PaneId;
      /** Ids from `PUT /files/new` (#181), for the first prompt. */
      attachments?: string[];
      /** How Auto model chose `model` (#159); `model` is the resolved one. */
      model_route?: { suggested: string; why: string; overridden?: boolean };
    }
  | { op: "agent_brief"; pane: PaneId }
  | { op: "agent_rename"; pane: PaneId; agent: string; title: string }
  | { op: "agent_fork_latest"; pane: PaneId; agent: string }
  | { op: "agent_side"; pane: PaneId; agent: string; question?: string }
  | { op: "agent_side_keep"; pane: PaneId; agent: string }
  | { op: "pane_folder_trust"; pane: PaneId; folder: string; identity: string; instance: string; trusted: boolean }
  | { op: "pane_context_close"; pane: PaneId; instance: string; agent: string | null }
  | { op: "agent_fork"; pane: PaneId; agent: string; event: number; replacement?: string }
  | { op: "agent_set_mode"; pane: PaneId; agent?: string; mode: string; confirm_bypass?: boolean }
  /** Save Auto or Bypass (null: none) as new threads' mode (#137); Bypass needs the confirm. */
  | { op: "agent_default_mode"; provider: string; mode: string | null; confirm_bypass?: boolean }
  /** Switch model and effort from the next turn on (#77); null: the default. */
  | { op: "agent_set_model"; pane: PaneId; model: string | null; effort: string | null }
  /** Let a schedule or watcher run in Auto or Bypass (#183); null: Ask. */
  | { op: "automation_mode"; kind: "schedule" | "watcher"; automation: number; rev: number; mode: string | null; confirm?: boolean }
  | { op: "agent_prompt"; pane: PaneId; text: string }
  | { op: "agent_interrupt"; pane: PaneId }
  | { op: "agent_question_answer"; pane: PaneId; agent: string; request_id: string; event: number; selections: number[][] | null; other?: (string | null)[] }
  | ({ op: "agent_queue"; pane: PaneId } & QueueAction)
  | { op: "trust_folder"; pane: PaneId }
  | { op: "agent_handoff"; pane: PaneId; provider: string; preset?: string }
  | { op: "agent_resume"; pane: PaneId }
  /** A pull request that wakes the thread in `pane` (#182). */
  | { op: "pr_watch"; pane: PaneId; pr: string; action: PrAction; confirm?: boolean; mode?: string; events?: string[] }
  /** Settle, archive, restore or pin the thread `agent` in `pane` (#32). */
  | { op: "agent_thread"; pane: PaneId; agent: string; action: ThreadAction }
  /** Spend a free limit reset (#65); `expect` is the count the person saw. */
  | { op: "usage_refresh" }
  | { op: "usage_reset"; provider: string; account: string; expect: number }
  /** Open a terminal pane running the sign-in of an agent CLI or Tailscale (#35). */
  /** A provider, Tailscale, or one agent preset (an account, #76). */
  | { op: "setup_sign_in"; target: string; area: { width: number; height: number } }
  | {
      op: "agent_answer";
      pane: PaneId;
      request_id: string;
      tool_use_id?: string;
      decision: AgentDecision;
      suggestion?: number;
      message?: string;
      /** This client showed the whole input; needed to allow a `needs_review` request. */
      full_view?: boolean;
    };

export type AgentDecision = "allow" | "deny" | "always";

/** The control requests a browser uses (`proto::Request`), always as the user. */
export type SmallModelTask = "test" | "title" | "branch" | "commit" | "pull_request";

export type Request =
  | { op: "home_prompt"; text: string }
  | { op: "chat_to_workspace"; path: string; dest: string; check?: boolean }
  | { op: "read"; pane: PaneId; lines?: number }
  | { op: "send"; pane: PaneId; text: string; enter: boolean }
  | { op: "presets" }
  | { op: "appearance_set"; edit: AppearanceEdit }
  | { op: "schedule_save"; schedule: ScheduleSpec }
  | { op: "schedule_delete"; id: number; rev?: number }
  | { op: "schedule_run"; id: number; rev?: number }
  | { op: "schedule_get"; id: number }
  | { op: "schedule_enable"; id: number; enabled: boolean; rev: number }
  | { op: "proposal_accept"; id: number; schedule?: ScheduleSpec }
  | { op: "proposal_reject"; id: number }
  /** Answer a secret request: one value per field name. Full devices outside every pane only. */
  | { op: "secret_answer"; id: number; values: Record<string, string> }
  | { op: "secret_decline"; id: number }
  | { op: "pane_folder_trust_info"; pane: PaneId }
  | { op: "agent_reply"; pane: PaneId; agent: string }
  | { op: "watcher_get"; id: number }
  | { op: "watcher_item_get"; item: number }
  | { op: "watcher_save"; watcher: WatcherSpec; new_secret?: boolean }
  | { op: "watcher_enable"; id: number; enabled: boolean; rev: number }
  | { op: "watcher_delete"; id: number; rev: number }
  | { op: "watcher_poll"; id: number; rev?: number }
  | { op: "watcher_decide"; item: number; status: "pending" | "review"; approve: boolean }
  | { op: "watcher_draft"; text: string; cwd?: string }
  /** GitHub repositories for the watcher form (#74): names only. */
  | { op: "repo_suggest"; query: string }
  | { op: "repo_check"; repo: string }
  | { op: "worktree_info"; pane: PaneId }
  | { op: "workspace_diff"; ws: number }
  | { op: "diff_hunk"; ws: number; path: string; action: "stage" | "unstage" | "revert" | "stage_file"; hunk: string }
  | { op: "diff_comment"; ws: number; path: string; text: string; line?: number; quote?: string; pane?: PaneId }
  | { op: "workspace_git"; ws: number }
  | { op: "workspace_commit"; ws: number; message: string; all?: boolean }
  | { op: "workspace_push"; ws: number; lease?: string; dropping?: number }
  | { op: "workspace_pr"; ws: number }
  | { op: "workspace_pr_create"; ws: number; title: string; body?: string; base?: string; draft?: boolean }
  | { op: "pane_ports"; pane: PaneId }
  | { op: "agent_commands"; pane: PaneId }
  | { op: "scratch_list"; pane: PaneId }
  /** Delete one plain file of a thread's scratch folder (#113). */
  | { op: "scratch_delete"; pane: PaneId; path: string }
  | { op: "folder_commands"; provider: string; cwd: string | null }
  /** The sub-folders of `path` (null: home) on the daemon's machine (#75). */
  | { op: "browse_folders"; path: string | null; prefix?: string; hidden?: boolean }
  | { op: "agent_files"; pane: PaneId; query: string }
  | { op: "remote_status" }
  | { op: "remote_set"; enabled: boolean; method?: RemoteMethod; public_url?: string }
  | { op: "setup_status" }
  /** Whether setup was done on any device (#227); `mark` saves that it was. */
  | { op: "setup_seen"; mark?: boolean }
  | { op: "providers" }
  | ({ op: "provider_set"; preset: string } & ProviderChange)
  | { op: "provider_account_add"; from: string; name: string }
  /** Sign in from the app (#248): the CLI's page and code come back. */
  | { op: "provider_login"; preset: string; action: "start" | "poll" | "input" | "cancel"; code?: string }
  | { op: "dictation_setup" }
  | { op: "dictation_install"; model: string; confirm?: string }
  | { op: "dictation_cancel" }
  | { op: "dictation_remove"; model: string }
  | { op: "mcp" }
  | ({ op: "mcp_set"; name: string } & McpChange)
  | { op: "mcp_remove"; name: string }
  | { op: "mcp_test"; name?: string; draft?: McpChange }
  | { op: "skill_set"; name: string; hidden: boolean }
  | { op: "provider_suggest" }
  | { op: "settings" }
  | { op: "settings_set"; values: Record<string, string | number | boolean | string[] | null> }
  | { op: "small_model_status" }
  | { op: "small_model_generate"; task: SmallModelTask; text?: string }
  /** Auto model (#159): which model a new thread's first message needs. */
  | { op: "route_model"; text: string; preset?: string }
  | {
      op: "provider_install";
      package: string;
      runtime?: string;
      model?: string;
      base_url?: string;
      confirm?: string;
    }
  | { op: "setup_defaults"; preset: string; model?: string; mode?: string }
  | { op: "notify_status" }
  | { op: "push_subscribe"; endpoint: string; p256dh: string; auth: string }
  | { op: "push_unsubscribe"; endpoint: string }
  | { op: "ntfy_set"; url: string | null; token?: string | null }
  | { op: "notify_test" }
  | ({ op: "notify_kinds" } & Partial<NotifyKinds>)
  | { op: "pair"; label?: string; scope: "full" | "view" }
  | { op: "revoke"; device: string }
  | ({ op: "search" } & SearchQuery)
  | ({ op: "memory" } & MemoryAction)
  | { op: "profiles" }
  | { op: "profile_get"; handle: string }
  | { op: "profile_save"; handle: string; profile: ProfileFields; create: boolean; rev?: string }
  | { op: "profile_delete"; handle: string; rev: string }
  /** A pet's own picture: `{ ok, mime, data }` with base64 data. */
  | { op: "profile_picture"; handle: string }
  /** Sets (base64 PNG, WebP or JPEG) or, with no data, removes a pet's picture. */
  | { op: "profile_picture_set"; handle: string; rev: string; data: string | null }
  | { op: "room_say"; thread: PaneId; handles: string[]; text: string }
  /** Token history (#220); any client may read it. */
  | { op: "usage_history"; offsets?: UtcOffset[]; since?: number; sessions?: boolean }
  /** Read new log lines now (#220); full scope, outside panes. */
  | { op: "usage_scan" };

/** The viewer's UTC offset from `from_ms` on, for day boundaries (#220). */
export interface UtcOffset {
  from_ms: number;
  minutes: number;
}

/** One day, account, model and tier of token history (#220). */
export interface UsageHistoryRow {
  /** The viewer's day, `YYYY-MM-DD`. */
  day: string;
  account: string;
  model: string;
  /** "standard", or "fast", "long" and "us" joined by "+". */
  tier: string;
  input: number;
  output: number;
  cache_write_5m: number;
  cache_write_1h: number;
  /** A cache write whose duration the log doesn't give (Codex). */
  cache_write_other: number;
  cache_read: number;
  web_searches: number;
  /** API-equivalent USD at list prices; null when a price is unknown. */
  cost_usd: number | null;
}

export interface UsageHistoryAccount {
  id: string;
  provider: "claude" | "codex";
  label: string;
  /** Used by the current config; false for a folder no preset uses any more. */
  configured: boolean;
  /** The environment it belongs to: only on accounts of several environments added up (#226). */
  env?: string;
}

/** The reply to `usage_history`. */
export interface UsageHistory {
  ok: true;
  rows: UsageHistoryRow[];
  accounts: UsageHistoryAccount[];
  /** The viewer's day of the oldest record, or null with no history yet. */
  since: string | null;
  since_ms: number | null;
  scan: {
    running: boolean;
    started_ms: number | null;
    finished_ms: number | null;
    /** A scan finished since the daemon started. */
    done_once: boolean;
    error: string | null;
  };
  prices: { checked: string; sources: string[] };
  models: { provider: "claude" | "codex"; model: string; priced: boolean }[];
  unpriced_models: string[];
  /** The same counts split by session, when asked for with `sessions` (#226). */
  sessions?: (UsageHistoryRow & { session: string })[];
  /** The daemon sent `sessions`; false from an older one. */
  sessions_known?: boolean;
}

/** The reply to `usage_scan`. */
export interface UsageScanReply {
  ok: true;
  started: boolean;
  running: boolean;
}

export type WatcherSource =
  | { type: "github_issues" | "github_review_comments" | "github_ci"; repo: string }
  | { type: "mail"; dir: string }
  | { type: "webhook" }
  | { type: "mcp" }
  | { type: "schedule"; cron: string }
  | { type: "files"; dir: string; pattern?: string };

export interface WatcherSpec {
  id?: number;
  rev: number;
  name: string;
  source: WatcherSource;
  filter: { authors: string[]; labels: string[]; contains?: string };
  action: { preset: string; cwd: string; prompt: string; worktree: boolean };
  gate: "ask" | "auto";
  limits: { max_concurrent: number; max_minutes: number; max_subagents: number; max_cost_cents?: number };
  result: { kind: "none" | "notify" | "comment" | "pr"; review: boolean };
  enabled: boolean;
  interval_secs?: number;
}

export interface WatcherItem {
  id: number;
  status: "pending" | "queued" | "starting" | "running" | "needs_you" | "finishing" |
    "review" | "publishing" | "done" | "failed" | "rejected";
  title: string;
  author?: string;
  url?: string;
  prompt: string;
  created_ms: number;
  reason?: string;
  pane?: PaneId;
  branch?: string;
  summary?: string;
  commit?: string;
  result_url?: string;
}

export interface WatcherMeta extends WatcherSpec {
  id: number;
  prompt_clipped?: boolean;
  last_poll?: number;
  error?: string;
  ignored: number;
  last_ignored?: string;
  /** `auto` or `bypassPermissions` when a person picked it (#183). */
  permission_mode?: string;
  /** An edit put the mode back to Ask. */
  mode_dropped?: boolean;
  items: WatcherItem[];
}

/** A schedule as created or edited (#26): an agent preset, a prompt and a
 * folder, on a five-field cron expression in the daemon's local time. */
export interface ScheduleSpec {
  id?: number;
  name: string;
  /** Five fields; "" for a one-time schedule (`once`). */
  cron: string;
  /** Run once at this local date and time, YYYY-MM-DDTHH:MM, instead of on
   * `cron`. */
  once?: string;
  /** An existing thread's agent id: the prompt goes in there as a new turn
   * instead of starting an agent. */
  thread?: string;
  preset: string;
  prompt: string;
  cwd: string;
  enabled: boolean;
  /** The daemon bumps it on every change; edits carry the one they started
   * from, and a stale one is refused. */
  rev?: number;
}

export type RunStatus = "running" | "needs_you" | "done" | "failed" | "limit" | "skipped";

export interface RunMeta {
  id: number;
  schedule: number;
  scheduled_ms: number;
  started_ms: number;
  ended_ms?: number;
  status: RunStatus;
  manual?: boolean;
  reason?: string;
  agent?: string;
  /** The run's pane, while it is open. */
  pane?: PaneId;
  /** The agent's last message (agent output: untrusted). */
  summary?: string;
}

export interface ScheduleMeta extends ScheduleSpec {
  id: number;
  /** Unix ms. */
  next_run?: number;
  /** `prompt` is cut short; `schedule_get` has the whole one. */
  prompt_clipped?: boolean;
  /** `auto` or `bypassPermissions` when a person picked it (#183). */
  permission_mode?: string;
  /** An edit put the mode back to Ask. */
  mode_dropped?: boolean;
  /** A one-time schedule that has fired; it stays listed. */
  done?: boolean;
  /** Newest first. */
  runs: RunMeta[];
}

/** The `worktree_info` reply: the pane's repository and its trust in perch. */
export interface WorktreeInfo {
  ok: boolean;
  repo?: string;
  trusted?: boolean;
}

/** A TCP port a process started in a pane listens on (#47). */
export interface ForwardedPort {
  port: number;
  /** The listening process's name; untrusted text. */
  name: string;
}

/** A `pane_ports` reply: the preview of port P is `${base}${P}/` on the
 * daemon's origin. */
export type PanePortsReply = { ok: true; base: string | null; ports: ForwardedPort[] } | { ok: false; error: string };

/** Why closing a workspace with `remove_worktree` was refused. `workLoss`:
 * removing would lose work, so forcing it can be offered. */
export interface CloseRefusal {
  error: string;
  workLoss: boolean;
}

/** `proto::SearchReq`: full-text search over stored agent events. */
export interface SearchQuery {
  query: string;
  /** "words" (default): the text as plain words; "fts": SQLite FTS5 syntax. */
  mode?: "words" | "fts";
  provider?: string;
  agent?: string;
  pane?: PaneId;
  /** A workspace id or name. */
  workspace?: string;
  /** Unix milliseconds, inclusive / exclusive. */
  since?: number;
  until?: number;
  /** `next` of the previous page. */
  cursor?: string;
  limit?: number;
}

/** One search result. Every string except `marks` is the agent's or the
 * user's: untrusted, render as text only. */
export interface SearchHit {
  agent: string;
  label: string;
  /** The thread's stored title (a rename, else the generated one); older
   * daemons leave it out. */
  title?: string | null;
  provider: string;
  kind: string;
  event: number;
  ts: number;
  cwd: string | null;
  /** The agent's pane is gone. */
  closed: boolean;
  pane: PaneId | null;
  workspace: { id: number; name: string } | null;
  /** The thread is archived: `pane` is set, but in no workspace until restored. */
  archived?: boolean;
  snippet: string;
  /** [start, end) UTF-16 offsets of the matches in `snippet`. */
  marks: [number, number][];
}

/** The `search` reply. */
export interface SearchReply {
  ok: boolean;
  results: SearchHit[];
  next: string | null;
}

/** The `presets` reply. */
export interface Presets {
  presets: {
    name: string;
    command: string[];
    agent?: string | null;
    model?: string | null;
    permission_mode?: string | null;
    /** Agent presets (#174): extra model ids from the Providers tab. */
    models?: string[];
    /** `#rrggbb`, telling accounts of one provider apart. */
    color?: string | null;
    /** The models its provider reported last, or perch's fallback table. */
    catalog?: { source: "reported" | "fallback"; models: CatalogModel[] };
    /** Whether its CLI is on the daemon's machine (#227); missing on an older daemon. */
    installed?: boolean;
  }[];
  default: string;
  /** The saved Auto or Bypass default per provider (#137); missing on an older daemon. */
  default_modes?: Record<string, string | null>;
}

/** A model as a provider reported it (#174). Every string is the
 * provider's: render as text only. */
export interface CatalogModel {
  id: string;
  name: string;
  /** The full id an alias stands for. */
  resolved?: string;
  efforts?: string[];
  default?: boolean;
  /** Listed apart by the provider (older models). */
  more?: boolean;
}

/** serde's `Result<Value, String>`. */
export type ReplyResult = { Ok: unknown } | { Err: string };

export type ClientMsg =
  | { t: "hello"; proto: number; kind: string; name: string }
  | { t: "subscribe"; panes: { id: PaneId }[] }
  | { t: "unsubscribe"; panes: PaneId[] }
  | {
      t: "resize_report";
      ws: number;
      area: { width: number; height: number };
      panes: { id: PaneId; rows: number; cols: number }[];
    }
  | { t: "focus"; pane: PaneId; window_focused: boolean }
  | { t: "ack_ring"; pane: PaneId; dismiss?: boolean }
  | ({ t: "cmd"; id: number } & Command)
  | { t: "request"; id: number; req: Request }
  | { t: "agent_subscribe"; panes: { id: PaneId; agent?: string; after?: number }[] }
  | { t: "agent_unsubscribe"; panes: PaneId[] }
  | { t: "schedule_subscribe" }
  | { t: "watcher_subscribe" };

export interface Frame {
  kind: number;
  pane: PaneId;
  /** Exclusive end of these PTY bytes. Offsets stay far below 2^53. */
  offset: number;
  bytes: Uint8Array;
}

export function decodeFrame(data: ArrayBuffer): Frame | null {
  if (data.byteLength < HEADER_LEN) return null;
  const view = new DataView(data);
  return {
    kind: view.getUint8(0),
    pane: view.getUint32(1),
    offset: Number(view.getBigUint64(5)),
    bytes: new Uint8Array(data, HEADER_LEN),
  };
}

const encoder = new TextEncoder();

export function inputFrame(pane: PaneId, data: string | Uint8Array): ArrayBuffer {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const frame = new ArrayBuffer(HEADER_LEN + bytes.length);
  const view = new DataView(frame);
  view.setUint8(0, INPUT);
  view.setUint32(1, pane);
  view.setBigUint64(5, 0n);
  new Uint8Array(frame, HEADER_LEN).set(bytes);
  return frame;
}

/** Panes of a layout tree, left to right. */
export function leaves(node: Node, out: PaneId[] = []): PaneId[] {
  if ("Leaf" in node) out.push(node.Leaf);
  else {
    leaves(node.Split.a, out);
    leaves(node.Split.b, out);
  }
  return out;
}

/** How other devices reach the loopback listener (#64). */
export type RemoteMethod = "tailscale" | "loopback";

export interface PairedDevice {
  id: string;
  label: string;
  scope: "full" | "view";
  created: number;
  last_used: number | null;
}

/** `remote_status` and `remote_set` replies. */
export interface RemoteStatus {
  ok: true;
  enabled: boolean;
  /** Off, but still reachable through what perch did not set up. */
  still_reachable: string[];
  method: RemoteMethod | null;
  listening: boolean;
  listen: string | null;
  url: string | null;
  tailscale: { found: boolean; error?: string };
  can_control: boolean;
  control_error: string | null;
  this_device: string | null;
  devices: PairedDevice[];
}

/** A `pair` reply: a single-use code and its QR modules. */
export interface PairCode {
  ok: true;
  code: string;
  url: string;
  pair_url: string;
  scope: "full" | "view";
  expires_in: number;
  qr: { size: number; modules: string } | null;
}

/** `setup_status` (#35): the agent CLIs and Tailscale on the daemon's machine. */
export interface SetupProvider {
  id: "claude" | "codex";
  name: string;
  preset: string | null;
  installed: boolean;
  version: string | null;
  signed_in: boolean | null;
  plan: string | null;
  error: string | null;
}

export interface SetupStatus {
  ok: true;
  providers: SetupProvider[];
  tailscale: { installed: boolean; version: string | null; state: string | null; error: string | null } | null;
}

/** `mcp` (#84): one MCP server. Env and header values never come back. */
export interface McpServerCard {
  name: string;
  kind: "command" | "url";
  command: string[];
  url: string | null;
  env: string[];
  headers: string[];
  projects: string[];
  enabled: boolean;
  /** The agents it goes to (#344). */
  agents: McpAgent[];
  /** The last connection test while the config is unchanged. */
  probe: McpProbe | null;
}

export type McpAgent = "claude" | "codex";

/** `mcp_test` (#344): one connection test. */
export interface McpProbe {
  status: "connected" | "sign_in" | "failing";
  /** One line on why it is not connected; empty when it is. */
  reason: string;
  tools: { name: string; description: string }[];
  checked_ms: number;
  took_ms: number;
}

export interface McpSkill {
  name: string;
  hidden: boolean;
  /** From the SKILL.md front matter. */
  description: string | null;
  /** The agents whose skill folders hold it. */
  agents: McpAgent[];
}

/** What `mcp_set` changes; a field left out stays as it is. */
export interface McpChange {
  command?: string[];
  url?: string;
  projects?: string[];
  enabled?: boolean;
  agents?: McpAgent[];
  env_set?: Record<string, string>;
  env_remove?: string[];
  header_set?: Record<string, string>;
  header_remove?: string[];
}

/** `providers` (#76): one card per agent preset. Env values never come back. */
export interface ProviderCard {
  preset: string;
  provider: string;
  name: string | null;
  enabled: boolean;
  default: boolean;
  program: string | null;
  args: string[];
  /** Names of the variables set; their values are write-only. */
  env: string[];
  model: string | null;
  models: string[];
  permission_mode: string | null;
  /** `#rrggbb` in the model picker (#174). */
  color?: string | null;
  own_account: boolean;
  /** The documented install command (#248); perch shows it, never runs it. */
  install_command?: string | null;
  installed: boolean | null;
  version: string | null;
  signed_in: boolean | null;
  plan: string | null;
  error: string | null;
}

/** `provider_suggest` (#79): local runtimes and vetted packages. */
export interface ProviderSuggest {
  ok: true;
  runtimes: { id: string; name: string; base_url: string; models: string[]; local: boolean }[];
  packages: ProviderPackage[];
  clis: Record<string, boolean>;
}

export interface ProviderPackage {
  package: string;
  name: string;
  version: string;
  url: string;
  sha256: string;
  installed: { version: string; sha256: string } | null;
  suggested: boolean;
  runtime: string | null;
  model: string | null;
  reason: string;
}

/** The daemon's install plan (#79), shown before anything runs. */
export interface InstallPlan {
  artifact: { package: string; name: string; version: string; url: string; sha256: string };
  folder: string;
  program: string;
  commands: string[][];
  preset: string;
  preset_command: string[];
  agent_config: [string, unknown] | null;
  notes: string[];
}

export interface ProviderChange {
  enabled?: boolean;
  program?: string;
  args?: string[];
  /** "" clears it. */
  model?: string;
  models?: string[];
  /** `#rrggbb`; "" clears it (#174). */
  color?: string;
  env_set?: Record<string, string>;
  env_remove?: string[];
}

/** `notify_status` (#35): Web Push key and subscriptions, optional ntfy. */
export interface NotifyStatus {
  ok: true;
  push: { key: string; subscriptions: number };
  ntfy: { url: string | null; token: boolean };
  /** Which rings notify, and whether with a sound (#85). */
  kinds?: NotifyKinds;
}

/** `[notify]` kinds and sound (#85), set with `notify_kinds`. */
export interface NotifyKinds {
  finished: boolean;
  needs_you: boolean;
  failed: boolean;
  sound: boolean;
}
