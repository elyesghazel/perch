// Settings screens for the rest of the daemon's config.toml (#173): agents,
// panes, background work, worktrees and limits. Each group lists its fields;
// DaemonFields draws and saves them.

import { DaemonFields } from "./daemon-fields";
import { type Field, useDaemonSettings } from "./daemon-settings";
import type { ReplyResult, Request } from "./protocol";
import { RowStatus, SettingsGroup } from "./ui";

type Ask = (req: Request) => Promise<ReplyResult>;

export const AGENT_GROUPS: { title: string; note?: string; fields: Field[] }[] = [
  {
    title: "Agents driving perch",
    note: "Claude panes get perch tools to start, read, message and close other panes.",
    fields: [
      { key: "agents.enabled", kind: "bool", label: "Perch tools", help: "give Claude panes the spawn, read, send and close tools" },
      { key: "agents.ask_before_spawn", kind: "bool", label: "Ask before each tool call", help: "Claude asks you before it spawns, sends or closes" },
      { key: "agents.preset", kind: "preset", agent: true, label: "Preset for new agents", help: "when the agent names none" },
      { key: "agents.control_any", kind: "bool", label: "Control any pane", help: "read and type into panes the agent did not start" },
      { key: "agents.max_agents", kind: "int", min: 1, max: 100, label: "Agents at once", help: "across all workspaces" },
      { key: "agents.max_per_workspace", kind: "int", min: 1, max: 50, label: "Panes per workspace", help: "more go to an overflow workspace" },
      { key: "agents.max_depth", kind: "int", min: 0, max: 10, label: "Nesting depth", help: "agents starting agents that start agents" },
    ],
  },
  {
    title: "Home assistant",
    fields: [
      { key: "agents.home_wakes", kind: "bool", label: "Wake Home on events", help: "one short update for a finished thread, failed checks, a waiting approval or your morning slot" },
      { key: "agents.home_approval_minutes", kind: "int", min: 1, max: 1440, label: "Approval wait", help: "minutes before Home checks a pending request" },
      { key: "agents.home_morning", kind: "text", label: "Morning slot", placeholder: "08:00", help: "server local time, HH:MM. Enter off to skip" },
    ],
  },
  {
    title: "Threads",
    fields: [
      { key: "agents.auto_title", kind: "bool", label: "Name new threads", help: "from the first message" },
      { key: "agents.handoff_at", kind: "int", min: 0, max: 100, label: "Offer a new thread at", help: "percent of context used; 0 turns it off" },
      { key: "agents.room_turns", kind: "int", min: 0, max: 20, label: "Turns between profiles", help: "before a room waits for you; 0: only you bring agents in" },
      { key: "agents.settle_after_days", kind: "int", min: 0, max: 3650, label: "Settle idle threads after", help: "days; 0 never" },
      { key: "agents.archive_after_days", kind: "int", min: 0, max: 3650, label: "Archive idle threads after", help: "days; 0 never" },
    ],
  },
  {
    title: "Folder trust",
    note: "Off by default. Without it a folder you have not trusted starts agents without its hooks, permission rules and MCP servers, and shows a Trust folder banner.",
    fields: [
      { key: "agents.trust_all_folders", kind: "bool", label: "Trust every folder", help: "loads hooks, permission rules and MCP servers from every folder an agent starts in, including cloned repositories you have not read" },
    ],
  },
  {
    title: "Thread access",
    note: "Off by default. Only a top-level thread you started gets these tools: not sub-agents, profiles, schedules or watchers. What an agent reads comes back marked as untrusted data, and what it proposes waits on Overview until you accept.",
    fields: [
      { key: "agents.thread_access", kind: "bool", label: "Let agents search, read and propose threads", help: "the messages of your other threads, closed ones included, never tool output; new threads, settle and archive only as proposals" },
      { key: "agents.thread_access_archived", kind: "bool", label: "Include archived threads", help: "off: an agent cannot find or read a thread you archived. A closed thread is not archived and stays readable" },
    ],
  },
  {
    title: "Usage limits",
    fields: [
      { key: "agents.auto_resume", kind: "bool", label: "Resume after a limit resets", help: "when the provider says when" },
      { key: "agents.resume_margin_secs", kind: "int", min: 30, max: 3600, label: "Wait after the reset", help: "seconds" },
      {
        key: "agents.fallback", kind: "list", placeholder: "codex", label: "Continue on another provider",
        help: "claude, codex or acp, in order. The conversation, tool output included, goes to that provider without asking",
      },
    ],
  },
  {
    title: "Idle detection",
    note: "For agents without hooks: a pane that goes quiet counts as waiting for you.",
    fields: [
      { key: "rings.on_idle", kind: "bool", label: "Ring when an agent goes quiet" },
      { key: "rings.idle_secs", kind: "int", min: 1, max: 3600, label: "Quiet for", help: "seconds after its last output" },
      { key: "rings.agents", kind: "list", placeholder: "claude, codex, aider", label: "Agent programs", help: "process names, comma-separated" },
    ],
  },
];

export const GENERAL_GROUPS: { title: string; note?: string; fields: Field[] }[] = [
  {
    title: "Panes",
    fields: [
      { key: "default_preset", kind: "preset", label: "New pane runs", help: "the preset a new pane starts with" },
      { key: "inherit_cwd", kind: "bool", label: "Open in the focused pane's folder" },
      { key: "close_on_clean_exit", kind: "bool", label: "Close a pane when its program exits cleanly" },
      { key: "scrollback", kind: "int", min: 100, max: 1_000_000, label: "Scrollback", help: "lines kept per pane" },
    ],
  },
  {
    title: "Schedules and watchers",
    fields: [
      { key: "schedules.max_concurrent", kind: "int", min: 1, max: 20, label: "Scheduled runs at once", help: "a run beyond it is skipped" },
      { key: "schedules.missed_grace_secs", kind: "int", min: 0, max: 86_400, label: "Catch up a missed run within", help: "seconds after perch comes back" },
      { key: "watchers.max_concurrent", kind: "int", min: 1, max: 20, label: "Watcher items at once" },
      { key: "watchers.gh", kind: "text", mono: true, placeholder: "gh", label: "GitHub CLI", help: "a program name or an absolute path" },
    ],
  },
  {
    title: "Worktrees",
    fields: [
      {
        key: "worktrees.dir", kind: "text", mono: true, placeholder: "next to the repository", label: "Where worktrees go",
        help: "absolute, or relative inside the repository",
      },
      {
        key: "worktrees.env_keys", kind: "list", placeholder: "DATABASE_URL, PORT", label: "Keys taken from .env",
        help: "names only, read from a trusted worktree's root .env",
      },
    ],
  },
  {
    title: "Scratch",
    fields: [
      {
        key: "scratch.keep_days", kind: "int", min: 0, max: 3650, label: "Keep scratch files for",
        help: "days without a change; 0 keeps them until the thread is purged or archived",
      },
      { key: "scratch.max_mb", kind: "int", min: 1, max: 1_048_576, label: "Largest scratch area", help: "MB, all threads together" },
    ],
  },
  {
    title: "Server",
    fields: [
      { key: "server.max_upload_mb", kind: "int", min: 1, max: 10_240, label: "Largest upload", help: "MB" },
      { key: "server.max_download_mb", kind: "int", min: 1, max: 10_240, label: "Largest download", help: "MB" },
      { key: "server.exit_when_empty", kind: "bool", label: "Stop when the last pane closes" },
    ],
  },
];

export const NOTIFY_FIELDS: Field[] = [
  {
    key: "notify.command", kind: "text", mono: true, placeholder: "notify-send \"$PERCH_TITLE\" \"$PERCH_MESSAGE\"",
    label: "Run a command",
    help: "a shell command perch runs on every notification, with PERCH_TITLE and PERCH_MESSAGE set. Every full device that opens Settings sees it, so keep secrets out of it",
  },
];

export const DICTATION_FIELDS: Field[] = [
  { key: "dictation.enabled", kind: "bool", label: "Dictation on this machine" },
  { key: "dictation.max_seconds", kind: "int", min: 5, max: 600, label: "Longest recording", help: "seconds" },
];

/** Groups of daemon settings, sharing one read of `settings`. */
export function DaemonGroups({ request, live, groups }: {
  request: Ask;
  live: boolean;
  groups: { title: string; note?: string; fields: Field[] }[];
}) {
  const { settings, error, busy, save } = useDaemonSettings(request, live);
  return (
    <>
      {error && <RowStatus tone="bad">{error}</RowStatus>}
      {groups.map((group) => (
        <SettingsGroup key={group.title} title={group.title} note={group.note}>
          <DaemonFields fields={group.fields} settings={settings} live={live} busy={busy} save={save} />
        </SettingsGroup>
      ))}
    </>
  );
}
