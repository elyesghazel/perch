import { contextTarget, type ContextAction } from "./context-menu";
import { messageMenu } from "./context-menus";
// Structured agent panes: the agent's events as a chat with tool-call cards.
// Everything an agent sends is untrusted. It is only ever rendered as React
// text (never as HTML), and JSON inputs are shown with JSON.stringify.

import { appended, dictationPrefs } from "./dictation";
import { DictationPanel, InstallOffer, MicButton, useDictation, useDictationKeys } from "./dictate";
import {
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  Fragment,
  useCallback,
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { follows, jumpLabel } from "./scroll-follow";
import { AttachmentList, FileLinks, FileThumbnail, SentFiles, splitAttached, useAttachments, withAttachments } from "./attachments";
import { FilePreview, type PreviewSelection } from "./file-preview";
import { carriesFiles, inFolder, previewFormat } from "./files";
import { Icon, ProviderMark } from "./icons";
import { providerName } from "./provider-hint";
import { ImageContext, Markdown } from "./md";
import { type WidgetAnswer, WidgetContext } from "./widget-view";
import { MemoryCard } from "./memory";
import { mentionAsks, takeMention, withMention } from "./mention-ask";
import { Dismiss } from "./dismiss";
import { profileOf, routeMessage } from "./mentions";
import type { ComposerDrafts } from "./composer-drafts";
import { ComposerMenu, useComposerMenu } from "./composer-menu";
import { DraftStash, PromptHistory, Recall } from "./prompt-history";
import type { SlashCommand } from "./completions";
import { RoomAsk, RoomHandoff, type RoomHost, RoomReply, RoomStatus } from "./rooms";
import { BYPASS, ModePicker, modeLabel, modeNote, nextSafeMode } from "./modes";
import { inheritsMode } from "./mode-badge";
import { ModelPicker } from "./model-picker";
import { PrBar } from "./pr-bar";
import { type Account, type ModelChoice, accountName, brandName, choiceLabel, rememberChoice } from "./model-choice";
import type { AgentDecision, AgentEvent, AgentLimit, MemoryAction, PaneId, PaneMeta, PendingPermission, PrAction, QueueAction, ReplyResult, Request, SecretRequestMeta, ThreadAction } from "./protocol";
import { SecretCard } from "./secrets";
import { QueueCards } from "./queue-cards";
import { composerQueues, stops } from "./queue";
import { PlanCard } from "./plan-card";
import { Meters, MetersToggle, compactedHow, compactionSizes, contextPercent, useNow } from "./meters";
import { offersContinue, pastContinueAt } from "./continuation";
import { canSwitchProvider, changesVendor, switchTargets } from "./switch-provider";
import { draftWithAnswer, parseSide, withSideCommand } from "./side";
import { canPutAside } from "./threads";
import type { PanePorts } from "./ports";
import { visible } from "./visible";
import { changedPaths, codexChanges, inputSummary, mainKey, mainText, quickAllow, showsAllInput } from "./request-view";
import { elapsed, waitingLabel, workingSince } from "./working";
import { ActivityRow, WorkedRow, Badge, Button, Dialog, Checkbox, IconButton, LinkButton, LongPath, MenuButton, MenuItem, MenuLabel, MenuSeparator, RadioCard, Select, StatusTag, Input, Textarea, ErrorText, EmptyState, toast } from "./ui";
import { type Item, type ToolItem, type StepRow, readImages, requestOf, transcriptRows, userItem } from "./turn-fold";
import { MIN_COMMAND, PLAN_TOOL, cardSqueezed, decisionBadge, foldApprovals, moreBelow, otherFields, planOutcome, planParts } from "./approvals";
import { runTitle, thoughtLine, toolLabel, toolView } from "./tool-view";

const KEEP_EVENTS = 2000;
/** How many events a window opened at an older event (a search result) loads
 * before it stops following the agent. */
const ANCHOR_KEEP = 500;
/** Events shown before the one a search result jumps to. */
const ANCHOR_BEFORE = 20;
/** A refused subscription is made again after this long: the daemon allows
 * 16 history replays per connection in 10 s. */
const RETRY_MS = 10_500;

interface Log {
  agent: string;
  events: AgentEvent[];
  /** Set while the log shows older history from this event on, not the latest. */
  anchor?: number;
  /** The anchored window is full: no longer subscribed. */
  paused?: boolean;
  /** An event to scroll to once it is loaded. */
  target?: number;
  /** While anchored: the log as it was before the jump, to go back to. */
  previous?: Log;
}

/** Every agent pane's events this page has seen, with the cursor to resume
 * from after a reconnect: (agent id, last event id). */
export class AgentLogs {
  private logs = new Map<PaneId, Log>();
  private gens = new Map<PaneId, number>();
  private errors = new Map<PaneId, string>();
  private retries = new Set<PaneId>();
  private listeners = new Set<() => void>();

  apply(pane: PaneId, agent: string, reset: boolean, events: AgentEvent[]) {
    const old = this.logs.get(pane);
    if (old?.paused) return;
    const base = reset || !old || old.agent !== agent ? [] : old.events;
    const last = base.length ? base[base.length - 1].id : old?.anchor !== undefined ? old.anchor - 1 : 0;
    const fresh = events.filter((e) => typeof e.id === "number" && e.id > last);
    const merged = base.concat(fresh);
    if (old?.anchor !== undefined && old.agent === agent) {
      const paused = merged.length >= ANCHOR_KEEP;
      this.logs.set(pane, { ...old, events: merged.slice(0, ANCHOR_KEEP), paused });
    } else {
      this.logs.set(pane, { agent, events: merged.slice(-KEEP_EVENTS), target: old?.target });
    }
    this.notify();
  }

  get(pane: PaneId): Log | undefined {
    return this.logs.get(pane);
  }

  /** Bumped when the pane has to subscribe again from a new cursor. */
  gen(pane: PaneId): number {
    return this.gens.get(pane) ?? 0;
  }

  cursor(pane: PaneId): { agent?: string; after?: number } {
    const log = this.logs.get(pane);
    if (!log) return {};
    const last = log.events[log.events.length - 1];
    return { agent: log.agent, after: last ? last.id : log.anchor !== undefined ? log.anchor - 1 : 0 };
  }

  /** Show `event` of `agent` in `pane`: scroll to it when the log holds it,
   * else load the history from a little before it. */
  jump(pane: PaneId, agent: string, event: number) {
    const log = this.logs.get(pane);
    const first = log?.events[0];
    const last = log?.events[log.events.length - 1];
    // A full older window no longer loads: past its end is a new jump.
    const loaded = first && last && first.id <= event && (!log.paused || event <= last.id);
    if (log && log.agent === agent && loaded) {
      this.logs.set(pane, { ...log, target: event });
    } else {
      const previous = log && log.anchor === undefined ? { ...log, target: undefined } : log?.previous;
      this.logs.set(pane, {
        agent,
        events: [],
        anchor: Math.max(1, event - ANCHOR_BEFORE),
        target: event,
        previous,
      });
      this.gens.set(pane, this.gen(pane) + 1);
    }
    this.errors.delete(pane);
    this.notify();
  }

  /** The target was shown (or can't be). */
  reached(pane: PaneId) {
    const log = this.logs.get(pane);
    if (log?.target === undefined) return;
    this.logs.set(pane, { ...log, target: undefined });
    this.notify();
  }

  /** The daemon refused to subscribe `pane` (too many history replays in
   * a short time). A jump to older history goes back to what the pane
   * showed before, subscribed again from there (usually no replay); without
   * that, or when that is refused too, it subscribes again once the daemon's
   * window has passed. The pane says why meanwhile. */
  refused(pane: PaneId, message: string) {
    const log = this.logs.get(pane);
    if (log?.anchor !== undefined) {
      if (log.previous) this.logs.set(pane, log.previous);
      else this.logs.delete(pane);
      this.errors.set(pane, `Older history not opened: ${message}`);
      this.gens.set(pane, this.gen(pane) + 1);
    } else {
      if (!this.errors.has(pane)) this.errors.set(pane, `History not loaded: ${message}`);
      if (!this.retries.has(pane)) {
        this.retries.add(pane);
        setTimeout(() => {
          this.retries.delete(pane);
          this.gens.set(pane, this.gen(pane) + 1);
          this.notify();
        }, RETRY_MS);
      }
    }
    this.notify();
  }

  /** Why the pane isn't showing what was asked, until dismissed. */
  error(pane: PaneId): string | undefined {
    return this.errors.get(pane);
  }

  dismiss(pane: PaneId) {
    if (this.errors.delete(pane)) this.notify();
  }

  /** Leave older history and follow the agent again from the latest events. */
  release(pane: PaneId) {
    if (this.logs.get(pane)?.anchor === undefined) return;
    this.logs.delete(pane);
    this.gens.set(pane, this.gen(pane) + 1);
    this.notify();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private notify() {
    this.listeners.forEach((l) => l());
  }
}

export interface AgentHost {
  /** Provider accounts and their models, for the model chip (#174). */
  accounts?: Account[];
  /** Ask the daemon again for the accounts' models. */
  refreshModels?(): void;
  logs: AgentLogs;
  drafts: ComposerDrafts;
  live: boolean;
  /** The daemon takes uploads and serves downloads (`/files/<pane>`). */
  files: boolean;
  /** Whether finished turns open their tool steps by default. */
  toolSteps?: "folded" | "expanded";
  subscribe(pane: PaneId): void;
  unsubscribe(pane: PaneId): void;
  prompt(pane: PaneId, text: string): Promise<ReplyResult>;
  interrupt(pane: PaneId): Promise<ReplyResult>;
  /** Change the prompts waiting for the running turn (#80). */
  queue(pane: PaneId, action: QueueAction): Promise<ReplyResult>;
  memory(action: MemoryAction): Promise<ReplyResult>;
  /** Trust the folder the agent runs in, so its project settings load. */
  trust(pane: PaneId): Promise<ReplyResult>;
  /** Continue the thread on another provider, or switch back to one it ran on. */
  handoff(pane: PaneId, provider: string, preset?: string): Promise<ReplyResult>;
  /** Resume a session parked at a usage limit now. */
  resume(pane: PaneId): Promise<ReplyResult>;
  /** Switch the permission mode (#62); resolves to an error to show, or null. */
  setMode(pane: PaneId, mode: string, confirmBypass: boolean): Promise<string | null>;
  /** Change a pull request this thread watches (#182); resolves to an error to show, or null. */
  prWatch?(
    pane: PaneId,
    pr: string,
    action: PrAction,
    confirm: boolean,
    mode?: string,
    events?: string[],
  ): Promise<string | null>;
  /** Switch model and effort from the next turn on (#77). */
  setModel(pane: PaneId, choice: ModelChoice): Promise<string | null>;
  /** Ask for a handoff brief (#57): written after the running turn, never
   * interrupting it. */
  brief(pane: PaneId): Promise<ReplyResult>;
  /** Open the home view with the pane's ready brief; nothing is sent. */
  continueIn(pane: PaneId): void;
  /** The pane agent `id` runs in, while it is open. */
  paneOf(agent: string): PaneId | null;
  openPane(pane: PaneId): void;
  /** Settle, archive, restore or pin a thread (#32); undefined with a daemon
   * that can't. Failures are shown by the host. */
  thread?: (meta: PaneMeta, action: ThreadAction) => void;
  fork?: (pane: PaneId, agent: string, event: number, replacement?: string) => Promise<ReplyResult>;
  /** Side chats (#234); undefined with a daemon that can't. `open` starts
   * one beside the thread (sending `question` at once), `keep` turns it into a
   * normal thread, `close` discards it. */
  side?: {
    open(pane: PaneId, agent: string, question?: string): Promise<ReplyResult>;
    keep(pane: PaneId, agent: string): Promise<ReplyResult>;
    close(pane: PaneId): Promise<string | null>;
  };
  /** Turn a No folder chat into a workspace (#111); undefined unless the
   * pane's folder is a chat and the daemon can move it. */
  chatMove?: (meta: PaneMeta) => void;
  chatsDir?: string | null;
  /** Secret requests of a thread (#184) and the way to answer them;
   * undefined with a daemon that can't, or on a device that may not answer. */
  secrets?: {
    of(agent: string): SecretRequestMeta[];
    send(req: Request): Promise<ReplyResult>;
  };
  /** Mentioning profiles (#36); undefined with a daemon that can't. */
  room?: RoomHost;
  /** The ports processes in a pane listen on (#47), or null when the
   * daemon didn't list them. */
  ports?: (pane: PaneId) => Promise<PanePorts | null>;
  /** The agent's slash commands (#82), or null when not listed; undefined
   * with a daemon that can't. */
  commands?: (pane: PaneId) => Promise<SlashCommand[] | null>;
  /** Files in the agent's folder that fit a query (#82). */
  findFiles?: (pane: PaneId, query: string) => Promise<string[] | null>;
  /** The machine the daemon runs on, as shown to people. */
  machine?: string;
}

/** The account a thread runs on, alone: its provider can't change there. */
function threadAccounts(accounts: Account[], provider: string, preset: string | undefined): Account[] {
  const own =
    accounts.find((a) => a.provider === provider && a.preset === preset) ?? accounts.find((a) => a.provider === provider);
  return own ? [own] : [];
}

export { providerName };

const promptHistory = new PromptHistory();
const draftStash = new DraftStash();

/** A prompt as one line for a menu row. */
function oneLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/** Recall and stash without a keyboard: the box's menu (#90). */
function PromptMenu({ text, close, fill }: { text: string; close: () => void; fill: (text: string) => void }) {
  const stashed = draftStash.entries();
  const recent = promptHistory.recent(8);
  return (
    <>
      <MenuItem disabledReason={text.trim() ? undefined : "Nothing in the box to stash"} onClick={() => {
        if (draftStash.put(text)) fill("");
        close();
      }}>Stash this draft</MenuItem>
      {stashed.length > 0 && <MenuSeparator />}
      {stashed.length > 0 && <MenuLabel>Stashed drafts</MenuLabel>}
      {stashed.map(({ index, text: draft }) => (
        <MenuItem key={`s${index}`} title={visible(draft)} onClick={() => {
          const taken = draftStash.take(index, text);
          if (taken !== null) fill(taken);
          close();
        }}><span className="menu-text">{visible(oneLine(draft))}</span></MenuItem>
      ))}
      <MenuSeparator />
      <MenuLabel>Earlier prompts</MenuLabel>
      {recent.length === 0 && <MenuItem disabledReason="Nothing sent yet">No earlier prompts</MenuItem>}
      {recent.map((prompt, i) => (
        <MenuItem key={`h${i}`} title={visible(prompt)} onClick={() => {
          fill(prompt);
          close();
        }}><span className="menu-text">{visible(oneLine(prompt))}</span></MenuItem>
      ))}
    </>
  );
}

/** When a usage limit resets, as local time. */
export function resetsAt(seconds: unknown): string {
  if (typeof seconds !== "number") return "";
  return new Date(seconds * 1000).toLocaleString([], {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function useLog(logs: AgentLogs, pane: PaneId): Log | undefined {
  return useSyncExternalStore(logs.subscribe, () => logs.get(pane));
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
export { inputSummary, quickAllow, showsAllInput };

export { visible };

/** Whether a tool call created its files: those are shown as output cards,
 * files it only read or edited as small links. */
function createsFiles(tool: string, input: unknown): boolean {
  const changes = codexChanges(tool, input);
  if (changes) return changes.length > 0 && changes.every((c) => c.kind.startsWith("add"));
  return tool === "Write";
}

/** The files a tool call read, wrote or changed that are still there to
 * download, relative to the agent's folder. */
function touchedFiles(tool: string, input: unknown, folder: string | null): string[] {
  const changes = codexChanges(tool, input);
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const paths = changes
    ? changes.filter((c) => !c.kind.startsWith("delete")).map((c) => c.movedTo || c.path)
    : [str(o.file_path) || str(o.notebook_path)];
  return [...new Set(paths.flatMap((p) => (p ? (inFolder(p, folder) ?? []) : [])))];
}

export function prettyJson(value: unknown): string {
  try {
    return visible(JSON.stringify(value, null, 2) ?? "");
  } catch {
    return visible(String(value));
  }
}

/** How many files the edit tools changed since the previous turn ended. */
function editedFiles(items: Item[]): number {
  const paths = new Set<string>();
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.type === "turn") break;
    if (item.type !== "tool" || !item.result || item.result.error) continue;
    const changed = changedPaths(item.name, item.input);
    if (changed) {
      for (const path of changed) paths.add(path);
      continue;
    }
    if (!["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(item.name)) continue;
    const input = item.input as { file_path?: unknown; notebook_path?: unknown } | null;
    const path = input?.file_path ?? input?.notebook_path;
    if (typeof path === "string") paths.add(path);
  }
  return paths.size;
}

function took(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Pair tool calls with their results and permission requests with answers. */
function toItems(events: AgentEvent[]): Item[] {
  const items: Item[] = [];
  const tools = new Map<string, Extract<Item, { type: "tool" }>>();
  const asks = new Map<string, Extract<Item, { type: "permission" }>>();
  let userTurn: Extract<Item, { type: "user" }> | undefined;
  // An edit needs the turn before it to be a fork point too, or none at all.
  let anchored = true;
  for (const e of events) {
    switch (e.kind) {
      case "user": {
        const user = userItem(e);
        if (e.steer !== true) userTurn = user;
        items.push(user);
        break;
      }
      case "text":
        items.push({ type: "text", id: e.id, ts: e.ts, text: str(e.text), inherited: e.fork_history === true });
        break;
      case "room_user": {
        if (e.steer !== true) userTurn = undefined;
        const to = Array.isArray(e.to) ? e.to.flatMap((p) => profileOf(p) ?? []) : [];
        items.push({ type: "ask", id: e.id, ts: e.ts, steer: e.steer === true, text: str(e.text), to });
        break;
      }
      case "delegate_update":
        items.push({
          type: "delegate", id: e.id, agent: str(e.agent), title: str(e.title),
          provider: str(e.provider), status: str(e.status), text: str(e.text),
        });
        break;
      case "room_reply": {
        const from = profileOf(e.from);
        if (from) items.push({ type: "reply", id: e.id, from, agent: str(e.agent), text: str(e.text), failed: e.is_error === true });
        break;
      }
      case "room_handoff": {
        const to = profileOf(e.to);
        const left = typeof e.left === "number" ? e.left : 0;
        if (to) items.push({ type: "pass", id: e.id, from: profileOf(e.from), to, left, joined: e.joined === true });
        break;
      }
      case "reasoning":
        items.push({ type: "reasoning", id: e.id, ts: e.ts, text: str(e.text) });
        break;
      case "tool_use": {
        const item = { type: "tool" as const, id: e.id, ts: e.ts, name: str(e.name), input: e.input, useId: str(e.tool_use_id) || null };
        if (item.useId) tools.set(item.useId, item);
        items.push(item);
        break;
      }
      case "tool_result": {
        const tool = tools.get(str(e.tool_use_id));
        const result = { id: e.id, ts: e.ts, text: str(e.text), error: e.is_error === true };
        if (tool) tool.result = result;
        else items.push({ type: "notice", id: e.id, text: result.text, level: result.error ? "error" : "info" });
        break;
      }
      case "permission": {
        const item = { type: "permission" as const, id: e.id, event: e };
        asks.set(str(e.request_id), item);
        items.push(item);
        break;
      }
      case "decision": {
        const ask = asks.get(str(e.request_id));
        if (ask) ask.decision = str(e.behavior);
        // A lost request's tool never runs and never gets a result.
        const tool = ask && tools.get(str(ask.event.tool_use_id));
        if (tool && !tool.result && e.behavior === "lost") {
          tool.result = { ts: e.ts, text: "Not run: the agent stopped while waiting for approval.", error: true };
        }
        break;
      }
      case "turn_end":
        if (userTurn) userTurn.editable = anchored && !!e.codex_turn;
        userTurn = undefined;
        anchored = !!e.codex_turn;
        items.push({ type: "turn", id: e.id, event: e, files: editedFiles(items) });
        break;
      case "notice":
        items.push({ type: "notice", id: e.id, text: str(e.text), level: str(e.level) });
        break;
      case "session":
        items.push({ type: "session", id: e.id, session: str(e.session_id), model: str(e.model) });
        break;
      case "limit":
        items.push({ type: "limit", id: e.id, event: e });
        break;
      case "handoff":
        items.push({ type: "handoff", id: e.id, event: e });
        break;
      case "compaction":
        items.push({ type: "compaction", id: e.id, event: e });
        break;
      case "mode":
        items.push({ type: "mode", id: e.id, event: e });
        break;
      case "model":
        items.push({ type: "model", id: e.id, event: e });
        break;
      case "brief":
        // Waiting and writing show in the bar above the composer.
        if (e.state !== "waiting" && e.state !== "writing") items.push({ type: "brief", id: e.id, event: e });
        break;
      case "continued_to":
      case "continued_from":
        items.push({ type: "link", id: e.id, event: e });
        break;
    }
  }
  return foldApprovals(items);
}

/** The `permission` event whose input a request item's card draws. */
function shownEvent(item: Item): AgentEvent | undefined {
  return item.type === "permission" ? item.event : item.type === "tool" ? item.approval?.event : undefined;
}

/** When the running turn started, re-rendering every second while it works. */
/** Idle, but waiting for helpers in the background (#240): a quiet row, no spinner. */
function WaitingRow({ wait }: { wait: { count: number; names?: string[] } }) {
  const { title, detail } = waitingLabel(wait);
  return (
    <div role="status" aria-live="polite" title={(wait.names ?? []).join(", ")}>
      <ActivityRow quiet icon={<Icon name="users" />} title={title} detail={detail} />
    </div>
  );
}

function useWorkingSince(busy: boolean, turnStartedMs: number | undefined): number | null {
  // Fallback for daemons that don't send turn_started_ms: when this client saw it busy.
  const [seen, setSeen] = useState<number | null>(busy ? Date.now() : null);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!busy) {
      setSeen(null);
      return;
    }
    setSeen((s) => s ?? Date.now());
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);
  return workingSince(busy, turnStartedMs, seen);
}

function failure(result: ReplyResult): string | null {
  return "Err" in result ? result.Err : null;
}

export interface PermissionActions {
  /** Renders the answer buttons for an open request; absent when the client can't answer. */
  render?(pane: PaneMeta, event: number, shown?: AgentEvent): React.ReactNode;
}

export function ChatView({
  meta,
  host,
  permissions,
}: {
  meta: PaneMeta;
  host: AgentHost;
  permissions?: PermissionActions;
}) {
  const pane = meta.id;
  const log = useLog(host.logs, pane);
  const items = useMemo(() => toItems(log?.events ?? []), [log]);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastTop = useRef(0);
  // Scrolled away from the end: offer the way back.
  const [away, setAway] = useState(false);
  const chatRef = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const agent = meta.agent!;
  const { drafts } = host;
  const { text, sending } = useSyncExternalStore(drafts.subscribe, () => drafts.get(agent.id));
  const setText = (change: string | ((now: string) => string)) => drafts.edit(agent.id, change);
  const [error, setError] = useState<string | null>(null);
  // Put away for as long as this pane stays on screen (#120).
  const [trustHidden, setTrustHidden] = useState(false);
  const [editing, setEditing] = useState<{ event: number; text: string } | null>(null);
  const [forking, setForking] = useState(false);
  const [forkError, setForkError] = useState<{ event: number; text: string } | null>(null);
  const hostRef = useRef(host);
  hostRef.current = host;
  const canFork = host.live && !!host.fork && agent.provider === "codex" && !agent.archived;

  async function fork(event: number, replacement?: string) {
    if (!canFork || !host.fork || forking) return;
    setForking(true);
    setForkError(null);
    const failed = failure(await host.fork(pane, agent.id, event, replacement));
    setForking(false);
    if (failed) setForkError({ event, text: failed });
    else setEditing(null);
  }

  function forkControls(item: Item) {
    if (!canFork) return null;
    const failure = forkError?.event === item.id && <ErrorText as="div" role="alert">{forkError.text}</ErrorText>;
    if (item.type === "user" && item.editable) {
      if (editing?.event !== item.id) {
        return <Button variant="quiet" disabled={forking} onClick={() => {
          setForkError(null);
          setEditing({ event: item.id, text: item.text });
        }}>Edit from here</Button>;
      }
      return (
        <form className="fork-edit" onSubmit={(event) => {
          event.preventDefault();
          void fork(item.id, editing.text);
        }}>
          <Textarea bare aria-label="Edited message" autoFocus value={editing.text} rows={3}
            disabled={forking} onChange={(event) => setEditing({ event: item.id, text: event.target.value })} />
          <div className="fork-actions">
            <Button variant="quiet" disabled={forking} onClick={() => {
              setEditing(null);
              setForkError(null);
            }}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={forking || !editing.text.trim()}>
              Run in new thread
            </Button>
          </div>
          {failure}
        </form>
      );
    }
    if (item.type === "turn" && item.event.codex_turn) {
      return <>
        <Button variant="quiet" disabled={forking} onClick={() => void fork(item.id)}>
          Fork from this reply
        </Button>
        {failure}
      </>;
    }
    return null;
  }

  const completedReplies = useMemo(() => {
    const replies = new Map<number, number>();
    let turn: number | undefined;
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      if (item.type === "user" && item.editable) turn = undefined;
      if (item.type === "turn") turn = item.event.codex_turn && item.event.is_error !== true ? item.id : undefined;
      if (item.type === "text" && !item.inherited && turn !== undefined) replies.set(item.id, turn);
    }
    return replies;
  }, [items]);

  function messageActions(item: Item): ((anchor: HTMLElement) => ContextAction[]) | undefined {
    if (!("text" in item)) return undefined;
    const content = visible(item.text);
    return (anchor) => messageMenu({
      shown: anchor.innerText, markdown: content, live: host.live, forking,
      rewindEdit: !!(canFork && item.type === "user" && item.editable),
      rewindTurn: !!(canFork && completedReplies.get(item.id) !== undefined),
      quote: (quote) => {
        setText((draft) => draft ? `${draft}\n\n${quote}\n\n` : `${quote}\n\n`);
        box.current?.focus();
      },
      rewind: () => {
        setForkError(null);
        setEditing({ event: item.id, text: "text" in item ? item.text : "" });
      },
      fork: () => fork(completedReplies.get(item.id)!),
    });
  }

  const attached = useAttachments(pane);
  // Profiles are mentioned from a thread's own pane, not from a profile's.
  const room = agent.profile ? undefined : host.room;
  const [caret, setCaret] = useState(0);
  const recall = useRef(new Recall());
  const picker = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const [dropping, setDropping] = useState(false);
  const canAttach = host.files && host.live;
  const sources = useMemo(
    () => ({
      room,
      pane,
      commands:
        host.commands &&
        (() =>
          host.commands!(pane).then((list) => (host.side && !agent.side_of && !agent.profile ? withSideCommand(list) : list))),
      files: host.findFiles && ((query: string) => host.findFiles!(pane, query)),
      folder: meta.cwd,
    }),
    [room, host, pane, agent.side_of, agent.profile, meta.cwd],
  );
  const mentions = useComposerMenu(sources, text, caret, (completed, at) => {
    setText(completed);
    setCaret(at);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(at, at);
    });
  });
  // "New room" in the sidebar: start a mention in this thread's box.
  const asks = useSyncExternalStore(mentionAsks.subscribe, mentionAsks.count);
  useEffect(() => {
    const handle = room ? takeMention(pane) : null;
    if (handle === null) return;
    const next = withMention(box.current?.value ?? "", handle);
    setText((draft) => withMention(draft, handle));
    setCaret(next.length);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.length, next.length);
    });
  }, [asks, pane, room]);
  const [preview, setPreview] = useState<{ file: PreviewSelection | null; attempt: number } | null>(null);
  const previewTrigger = useRef<HTMLButtonElement | null>(null);
  const shownPreview = host.files ? preview : null;
  useLayoutEffect(() => {
    if (!shownPreview && previewTrigger.current) {
      previewTrigger.current.focus({ preventScroll: true });
      previewTrigger.current = null;
    }
  }, [shownPreview]);

  function openSide() {
    void host.side!.open(pane, agent.id).then((r) => {
      const f = failure(r);
      if (f) setError(f);
    });
  }

  function showPreview(file: PreviewSelection | null, trigger: HTMLButtonElement) {
    previewTrigger.current = trigger;
    setPreview((current) => ({ file, attempt: (current?.attempt ?? 0) + 1 }));
  }

  // Events from the last cursor on; again after every reconnect.
  const live = host.live;
  // A jump to older history subscribes again from there (a new `gen`); a
  // full older window stops following the agent (`paused`).
  const gen = useSyncExternalStore(host.logs.subscribe, () => host.logs.gen(pane));
  const paused = log?.paused === true;
  const refusal = useSyncExternalStore(host.logs.subscribe, () => host.logs.error(pane));
  useEffect(() => {
    if (!live || paused) return;
    const h = hostRef.current;
    h.subscribe(pane);
    return () => h.unsubscribe(pane);
  }, [live, pane, paused, gen]);

  // Follow new output unless the reader scrolled up, or scroll to the event
  // a search result points at once it is loaded.
  const target = log?.target;
  const memoryNotice = agent.memory_notice;
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    if (target === undefined) {
      if (stick.current) el.scrollTop = el.scrollHeight;
      return;
    }
    const events = log?.events ?? [];
    const found = el.querySelector<HTMLElement>(`[data-event="${target}"], [data-result="${target}"]`);
    if (found) {
      if (found instanceof HTMLDetailsElement) found.open = true;
      for (let d = found.parentElement?.closest("details"); d; d = d.parentElement?.closest("details")) d.open = true;
      stick.current = false;
      setAway(true);
      found.scrollIntoView({ block: "center" });
      found.classList.remove("flash");
      void found.offsetWidth;
      found.classList.add("flash");
      hostRef.current.logs.reached(pane);
    } else if (paused || (events.length > 0 && events[events.length - 1].id >= target)) {
      hostRef.current.logs.reached(pane);
    }
  }, [items, target, paused, log, pane, memoryNotice?.id]);

  // On a phone with the keyboard up the dock (composer and the cards over
  // it) floats over the log (#259): the log's bottom padding follows its
  // height, and a log read to the end stays at the end whenever its box or
  // the dock changes size, the keyboard opening or closing included.
  useEffect(() => {
    const el = list.current;
    const d = dock.current;
    const c = chatRef.current;
    if (!el || !d || !c || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      c.style.setProperty("--dock-h", `${Math.round(d.getBoundingClientRect().height)}px`);
      // What an approval card has to fit into, so its command and its answers
      // show together.
      const pad = getComputedStyle(el);
      const room = el.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom);
      el.style.setProperty("--log-room", `${Math.max(0, Math.floor(room))}px`);
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    observer.observe(d);
    // What grows inside the log moves its end too: the answers joining a
    // request card, an image loading, a turn's last lines.
    const follow = () => {
      if (stick.current) el.scrollTop = el.scrollHeight;
      // Something opened at the end holds the log still, with no scroll event.
      else if (moreBelow(el.scrollTop, el.clientHeight, el.scrollHeight)) setAway(true);
    };
    const grown = new ResizeObserver(follow);
    for (const child of el.children) grown.observe(child);
    const added = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) if (node instanceof Element) grown.observe(node);
      }
      follow();
    });
    added.observe(el, { childList: true });
    // Opening something in the log is reading it: it must not scroll away.
    const reading = (e: Event) => {
      const at = e.target as Element;
      if (at.closest("summary, [aria-expanded]") && !at.closest(".permission.open")) stick.current = false;
    };
    el.addEventListener("click", reading, true);
    return () => {
      observer.disconnect();
      grown.disconnect();
      added.disconnect();
      el.removeEventListener("click", reading, true);
    };
  }, []);

  // Every attachment has to be through, or removed: none is dropped silently.
  const waiting = attached.list.some((a) => !a.path);
  // The brief turn runs: a prompt now would land in it, the daemon refuses it.
  const briefing = agent.brief?.state === "writing";
  const sendable = !waiting && !briefing && (text.trim() !== "" || attached.list.length > 0);
  const queues = composerQueues(agent);
  const stoppable = stops(agent);

  // Dictated text (#63) goes into the box; sent at once only if the setting says so.
  const [dictated, setDictated] = useState(false);
  const autoSend = useRef(false);
  const dictation = useDictation(host.live, (spoken) => {
    setText((box) => appended(box, spoken));
    setDictated(true);
    autoSend.current = dictationPrefs.get().send;
  });
  const dictationKey = useDictationKeys(dictation);
  // Back to the box after dictating; a touch screen keeps its keyboard closed.
  const wasDictating = useRef(false);
  useEffect(() => {
    if (wasDictating.current && !dictation.active && matchMedia("(pointer: fine)").matches) box.current?.focus();
    wasDictating.current = dictation.active;
  }, [dictation.active]);
  useEffect(() => {
    if (!dictated || !autoSend.current) return;
    autoSend.current = false;
    void send();
  });

  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (!sendable || sending || dictation.active) return;
    const files = attached.list;
    let sentText = "";
    const failed = await drafts.send(agent.id, async (text) => {
      sentText = text;
      setError(null);
      host.logs.release(pane);
      // `/side` is perch's own command: a side chat next to this thread (#234).
      const side = host.side && !agent.side_of && !agent.profile && files.length === 0 ? parseSide(text) : null;
      if (side) return failure(await host.side!.open(pane, agent.id, side.question || undefined));
      const message = withAttachments(text, files);
      // A message naming profiles goes to them; the thread shows their replies.
      const route = room && text.includes("@") ? routeMessage(text, await room.known()) : { to: "thread" as const };
      if (route.to === "refused") return route.error;
      if (route.to === "room") return room!.say(pane, route.handles, message);
      // Once queued, the text belongs to the queue, including when steered.
      return failure(await (queues ? host.queue(pane, { action: "add", text: message }) : host.prompt(pane, message)));
    });
    if (failed === null) {
      promptHistory.record(sentText);
      recall.current.reset();
      setDictated(false);
      attached.remove(files.map((a) => a.key));
    } else if (failed !== undefined) setError(failed);
  }

  function dragOver(event: DragEvent) {
    if (!canAttach || !carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDropping(true);
  }

  function drop(event: DragEvent) {
    if (!canAttach || !carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    setDropping(false);
    attached.add(Array.from(event.dataTransfer.files));
  }

  // A pasted screenshot or file becomes an attachment; text pastes as text.
  function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const { files } = event.clipboardData;
    if (!canAttach || !files.length || event.clipboardData.getData("text/plain").trim()) return;
    event.preventDefault();
    attached.add(Array.from(files));
  }

  /** Put a recalled or stashed text into the box, caret at its end. */
  function fill(next: string) {
    setText(next);
    setCaret(next.length);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.length, next.length);
    });
  }

  function recallPrompt(direction: "up" | "down") {
    const history = promptHistory.list();
    const next = direction === "up" ? recall.current.older(history, text) : recall.current.newer(history);
    if (next !== null) fill(next);
  }

  function key(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (dictationKey(event) || mentions.key(event)) return;
    // Up in an empty box brings back the last prompt, as in a shell (#90).
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !event.shiftKey && !event.altKey && !event.ctrlKey
      && !event.metaKey && !event.nativeEvent.isComposing) {
      const { selectionStart, selectionEnd } = event.currentTarget;
      const direction = event.key === "ArrowUp" ? "up" : "down";
      if (recall.current.wants(direction, text, selectionStart, selectionStart !== selectionEnd)) {
        event.preventDefault();
        recallPrompt(direction);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
    // Shift+Tab cycles the safe modes, as in Claude Code; Bypass only from the picker.
    if (event.key === "Tab" && event.shiftKey && host.live && !inheritsMode(agent.provider, agent.profile)) {
      event.preventDefault();
      void host.setMode(pane, nextSafeMode(agent.provider, agent.permission_mode), false).then(setError);
    }
    // Esc stops a working agent, as in the provider's own CLI.
    if (event.key === "Escape" && stoppable && host.live) {
      event.preventDefault();
      void host.interrupt(pane);
    }
  }

  // The live working row: since when, and the tool that runs right now.
  const since = useWorkingSince(agent.busy, agent.meters?.turn_started_ms);
  const runningTool = agent.busy
    ? [...items].reverse().find((i): i is Extract<Item, { type: "tool" }> => i.type === "tool" && !i.result)
    : undefined;

  // Event ids count per thread: an old thread's log must not look open.
  const open = new Set(log?.agent === agent.id ? agent.pending.map((p) => p.event) : []);
  // Widgets (#37) answer only from the latest reply, while the agent waits.
  const latestReply = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i]!.type === "user") return null;
      const item = items[i]!;
      if (item.type === "text") return item.inherited ? null : item.id;
    }
    return null;
  }, [items]);
  // The plan card sits at the end of the log, above the first open request.
  const planCard = log?.anchor === undefined && <PlanCard key="plan" agent={agent} />;
  const isOpen = (item: Item) => {
    const request = requestOf(item);
    return request !== undefined && open.has(request);
  };
  const planBefore = items.find(isOpen)?.id;
  const [openTurns, setOpenTurns] = useState<Record<number, boolean>>({});
  const [answered, setAnswered] = useState<number | null>(null);
  const answering = useRef<number | null>(null);
  const widgetAnswer = useMemo<WidgetAnswer | null>(() => (
    host.live && !agent.busy && latestReply !== null && answered !== latestReply ? {
      async send(text) {
        // One answer per reply, even with two quick clicks on two widgets.
        if (answering.current === latestReply) return "This reply is already being answered.";
        answering.current = latestReply;
        hostRef.current.logs.release(pane);
        const failed = failure(await hostRef.current.prompt(pane, text));
        if (failed) answering.current = null;
        else setAnswered(latestReply);
        return failed;
      },
    } : null), [host.live, agent.busy, pane, latestReply, answered]);
  // A finished tool or turn may have changed the file in the preview (#37).
  const lastStep = useMemo(() => {
    const events = log?.events ?? [];
    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i]!.kind === "tool_result" || events[i]!.kind === "turn_end") return events[i]!.id;
    }
    return 0;
  }, [log]);

  async function trust() {
    setError(null);
    const failed = failure(await host.trust(pane));
    if (failed) setError(failed);
  }

  const [switching, setSwitching] = useState(false);
  async function handoff(provider: string) {
    setError(null);
    setSwitching(true);
    const failed = failure(await host.handoff(pane, provider));
    setSwitching(false);
    if (failed) setError(failed);
  }
  const offer = (provider: string) => (
    <Button
      key={provider}
      variant="primary"
      disabled={!host.live || switching}
      onClick={() => void handoff(provider)}
    >
      Continue on {providerName(provider)}
    </Button>
  );
  const back = (agent.parked ?? []).filter((p) => p !== agent.provider);
  // An idle thread can move to another provider from the model picker (#185).
  const [moveTo, setMoveTo] = useState<{ account: Account; choice: ModelChoice } | null>(null);
  const canMove = canSwitchProvider(agent, host.live) && !switching;
  async function moveTo_(account: Account, choice: ModelChoice) {
    setError(null);
    setSwitching(true);
    let failed = failure(await host.handoff(pane, account.provider, account.preset || undefined));
    if (!failed && (choice.model !== null || choice.effort !== null)) {
      failed = await host.setModel(pane, choice);
      if (!failed) rememberChoice(account.provider, choice);
    }
    setSwitching(false);
    if (failed) setError(failed);
  }
  async function resume() {
    setError(null);
    setSwitching(true);
    const failed = failure(await host.resume(pane));
    setSwitching(false);
    if (failed) setError(failed);
  }
  const resumeNow = (
    <Button key="resume" variant="quiet" disabled={!host.live || switching} onClick={() => void resume()}>
      Resume now
    </Button>
  );

  const renderItem = (item: Item) => (
    <Fragment key={item.id}>
      {item.id === planBefore && planCard}
      <ChatItem
        item={item}
        parked={item.type === "limit" && agent.limit?.event === item.id ? agent.limit : undefined}
        images={host.files && item.type === "tool" ? readImages(item, meta.cwd ?? null) : undefined}
        imagePane={pane}
        onPreview={showPreview}
        files={
          host.files && item.type === "tool" && item.result && !item.result.error
            ? { pane, paths: touchedFiles(item.name, item.input, meta.cwd), onPreview: showPreview }
            : undefined
        }
        sent={host.files ? { pane, folder: meta.cwd, onPreview: showPreview } : undefined}
        host={host}
        menu={messageActions(item)}
        forkControls={forkControls(item)}
        reply={item.id === latestReply ? widgetAnswer : null}
        settle={
          item.id === items.at(-1)?.id && host.thread && !agent.settled && canPutAside(agent)
            ? () => host.thread?.(meta, "settle")
            : undefined
        }
        open={isOpen(item)}
        answer={
          isOpen(item)
            ? permissions?.render?.(meta, requestOf(item)!, shownEvent(item))
            : item.type === "limit" && agent.limit?.event === item.id
              ? [
                  ...((item.event.offer as unknown[] | undefined) ?? [])
                    .filter((p): p is string => typeof p === "string")
                    .map(offer),
                  resumeNow,
                ]
              : null
        }
        note={requestOf(item) !== undefined ? "Also on Overview" : undefined}
      />
    </Fragment>
  );

  const defaultOpen = host.toolSteps === "expanded";
  const renderStep = (row: StepRow): React.ReactNode =>
    row.type === "group" ? (
      <Fragment key={`g${row.id}`}>
        <ToolRun tools={row.tools}>{row.tools.map((tool) => renderItem(tool))}</ToolRun>
      </Fragment>
    ) : row.type === "note" ? (
      <div key={row.id} className="step-note">{renderItem({ ...row, type: "text" })}</div>
    ) : (
      renderItem(row)
    );
  const renderRow = (row: ReturnType<typeof transcriptRows>[number]): React.ReactNode =>
    row.type === "worked" ? (
      <WorkedRow
        key={`w${row.id}`}
        title={row.label}
        expanded={openTurns[row.id] ?? defaultOpen}
        onExpandedChange={(next) => setOpenTurns((now) => ({ ...now, [row.id]: next }))}
      >
        {row.rows.map(renderStep)}
      </WorkedRow>
    ) : row.type === "completion" ? (
      renderItem(row.item)
    ) : (
      renderStep(row)
    );
  const rows = transcriptRows(items, open, agent.busy);
  // The running tool shows in its own row; the working row names it only
  // when that row is folded away under a finished turn's fold.
  const runningFolded = !!runningTool && rows.some((row) => row.type === "worked" && containsTool(row.rows, runningTool));
  const runningView = runningFolded ? toolView(runningTool.name, runningTool.input, inputSummary(runningTool.input, runningTool.name)) : null;
  const chat = (
    <div
      ref={chatRef}
      className={`chat${dropping ? " dropping" : ""}`}
      data-agent={agent.id}
      onDragEnter={dragOver}
      onDragOver={dragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={drop}
    >
      {agent.untrusted === true && !trustHidden && (
        <div className="trust-banner" role="status">
          {/* The phone shows the short line; the long one is its tooltip. */}
          <span className="trust-long">{trustNote(agent.provider).long}</span>
          <span className="trust-short" title={trustNote(agent.provider).long}>
            {trustNote(agent.provider).short}
          </span>
          <Button size="small" disabled={!host.live} onClick={() => void trust()}>
            Trust folder
          </Button>
          <Dismiss label="Hide this notice" onClick={() => setTrustHidden(true)} />
        </div>
      )}
      {refusal !== undefined && (
        <div className="history-banner" role="alert">
          <ErrorText as="span">{refusal}</ErrorText>
          <span className="spacer" />
          <Dismiss onClick={() => host.logs.dismiss(pane)} />
        </div>
      )}
      {agent.side_of && (
        <SideBar meta={meta} host={host} answer={[...items].reverse().find((i) => i.type === "text")?.text ?? null} />
      )}
      {log?.anchor !== undefined && (
        <div className="history-banner" role="status">
          <span className="muted">
            Older history from event {log.anchor}
            {paused ? `, the next ${log.events.length} events` : ""}
          </span>
          <Button variant="quiet" onClick={() => host.logs.release(pane)}>
            Back to latest
          </Button>
        </div>
      )}
      <div
        className="chat-log"
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          const now = { top: el.scrollTop, view: el.clientHeight, content: el.scrollHeight };
          stick.current = follows(stick.current, lastTop.current, now);
          lastTop.current = now.top;
          setAway(!stick.current);
        }}
      >
        {items.length === 0 && <EmptyState compact title={`Ask ${agent.provider} something.`} />}
        {rows.map((row) => renderRow(row))}
        {planBefore === undefined && planCard}
        {agent.memory_notice && !log?.anchor && (
          <MemoryCard key={agent.memory_notice.id} notice={agent.memory_notice} pane={pane} live={host.live} send={host.memory} />
        )}
        {!agent.busy && agent.waiting_for && agent.pending.length === 0 && (
          <WaitingRow wait={agent.waiting_for} />
        )}
        {agent.busy && since !== null && agent.pending.length === 0 && (
          <div className="working-row" role="status" aria-live="polite">
            <span className="spin-ring" aria-hidden="true" />
            <span className="strong">
              {runningView ? visible(toolLabel(runningView.label, "running")) : briefing ? "Writing handoff brief" : "Working"}
            </span>
            {runningView?.what && <span className="mono faint working-what">{visible(runningView.what)}</span>}
            <span className="faint working-time">{elapsed(since)}</span>
            <span className="spacer" />
            <span className="faint working-esc">
              <kbd>Esc</kbd> to stop
            </span>
          </div>
        )}
      </div>
      {/* Laid out in the column (display: contents) except on a phone
          with the keyboard up, where it floats over the log (#259). */}
      <div className="chat-dock" ref={dock}>
      {away && (
        <div className="jump-latest">
          <Button size="small" onClick={() => {
            const el = list.current;
            if (!el) return;
            stick.current = true;
            setAway(false);
            el.scrollTop = el.scrollHeight;
          }}>
            <span>{jumpLabel(agent.pending.length)}</span>
            <Icon name="chevDown" />
          </Button>
        </div>
      )}
      {back.length > 0 && !agent.limit && !agent.busy && (
        <div className="switch-back">
          <span className="muted">Runs on {providerName(agent.provider)} now.</span>
          {back.map((p) => (
            <Button
              key={p}
              variant="quiet"
              disabled={!host.live || switching}
              title={`Resume ${providerName(p)}'s own session with what happened since`}
              onClick={() => void handoff(p)}
            >
              Switch back to {providerName(p)}
            </Button>
          ))}
        </div>
      )}
      {room && <RoomStatus members={room.members(pane)} open={(id) => host.openPane(id)} />}
      <ContinueBar meta={meta} host={host} />
      {host.prWatch && (
        <PrBar agent={agent} live={host.live} act={(pr, action, confirm, mode, events) => host.prWatch!(pane, pr, action, confirm, mode, events)} />
      )}
      {host.secrets?.of(agent.id).map((secret) => (
        <SecretCard key={secret.id} request={secret} thread={meta.title || "This thread"} live={host.live} send={host.secrets!.send} inThread />
      ))}
      <QueueCards agent={agent} live={host.live} act={(action) => host.queue(pane, action)} />
      {/* The text has a full-width line of its own, the controls a row under
          it (02, 04): a narrow split pane never squeezes the text field. */}
      <form className="composer" onSubmit={send}>
        <ComposerMenu menu={mentions} />
        <AttachmentList list={attached.list} onRemove={(key) => attached.remove([key])} />
        {dictation.active && <DictationPanel dictation={dictation} />}
        <Textarea bare
          hidden={dictation.active}
          ref={box}
          data-k="composer"
          value={text}
          onPaste={paste}
          rows={Math.min(6, Math.max(1, text.split("\n").length))}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={key}
          placeholder={
            briefing
              ? "Writing the handoff brief: Stop it to send something else"
              : queues
                ? "Queue a message for after this turn"
                : agent.running
                ? room
                  ? "Message, @ a pet, / for commands"
                  : "Message, / for commands"
                : `Message ${providerName(agent.provider)} (restarts it)`
          }
          aria-label={`Prompt for ${meta.title}`}
          enterKeyHint="send"
        />
        {dictated && text !== "" && !dictation.active && (
          <p className="dict-note faint">
            <Icon name="mic" />
            dictated, edit before sending
          </p>
        )}
        <div className="composer-bar">
        <ModelPicker
          accounts={[
            ...threadAccounts(host.accounts ?? [], agent.provider, agent.preset),
            ...(canMove ? switchTargets(host.accounts ?? [], agent.provider) : []),
          ]}
          preset={agent.preset ?? null}
          provider={agent.provider}
          choice={{ model: agent.picked_model ?? null, effort: agent.effort ?? null }}
          named={agent.model_name ?? null}
          running={agent.model ?? null}
          onOpen={host.refreshModels}
          disabled={!host.live}
          onPick={async (choice, account) => {
            if (account && account.provider !== agent.provider) {
              if (!canMove) return "Wait until the agent is idle to switch provider";
              if (changesVendor(agent.provider, account.provider)) setMoveTo({ account, choice });
              else void moveTo_(account, choice);
              return null;
            }
            const error = await host.setModel(pane, choice);
            if (!error) rememberChoice(agent.provider, choice);
            return error;
          }}
        />
        {inheritsMode(agent.provider, agent.profile) ? (
          <span className="mode-pick mode-inherit" title="A Codex pet runs in its thread's mode, never above it: change the thread's">
            <Badge>
              <span className="inherit-long">Mode: as thread (</span>
              {modeLabel(agent.provider, agent.permission_mode)}
              <span className="inherit-long">)</span>
            </Badge>
          </span>
        ) : (
          <ModePicker
            provider={agent.provider}
            mode={agent.permission_mode}
            variant="chip"
            disabled={!host.live}
            cwd={meta.cwd}
            onPick={(mode, confirm) => host.setMode(pane, mode, confirm)}
          />
        )}
        <span className="spacer" />
        {host.side && !agent.side_of && !agent.profile && (
          <IconButton className="composer-side" label="Side chat (/side)" disabled={!host.live} onClick={openSide}>
            <Icon name="branch" />
          </IconButton>
        )}
        {host.files && (
          <>
            <IconButton
              className="attach"
              aria-label="Attach files"
              title="Attach files (or drop or paste them)"
              disabled={!canAttach}
              onClick={() => picker.current?.click()}
            >
              <Icon name="paperclip" />
            </IconButton>
            <Input bare
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                attached.add(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <IconButton className="composer-side" aria-label="Preview a file"
              title="Preview a file from this folder" onClick={(event) => showPreview(null, event.currentTarget)}>
              <Icon name="eye" />
            </IconButton>
          </>
        )}
        <MenuButton above variant="quiet" className="composer-more" label="Earlier prompts and stash" content={<Icon name="more" />}>
          {(close) => (
            <>
              {host.side && !agent.side_of && !agent.profile && (
                <MenuItem className="in-more" disabledReason={host.live ? undefined : "Not connected"}
                  onClick={() => { close(); openSide(); }}>Side chat (/side)</MenuItem>
              )}
              {host.files && (
                <MenuItem className="in-more" onClick={(event) => {
                  // The item goes with the menu: focus returns to the menu's button.
                  const trigger = event.currentTarget.closest(".composer-more")!.querySelector("button")!;
                  close();
                  showPreview(null, trigger);
                }}>Preview a file</MenuItem>
              )}
              <PromptMenu text={text} close={close} fill={fill} />
            </>
          )}
        </MenuButton>
        <MicButton dictation={dictation} disabled={!host.live} />
        {/* While the agent works the round button stops it; once there is
            something to queue it sends, and Stop stays beside it. */}
        {stoppable && sendable && (
          <IconButton className="stop-btn" label="Stop (Esc)" disabled={!host.live} onClick={() => void host.interrupt(pane)}>
            <Icon name="stop" />
          </IconButton>
        )}
        {stoppable && !sendable ? (
          <IconButton variant="primary" round className="send is-stop" label="Stop" title="Stop (Esc)" disabled={!host.live}
            onClick={() => void host.interrupt(pane)}>
            <Icon name="stop" />
          </IconButton>
        ) : (
          <IconButton type="submit" variant="primary" className="send" label={queues ? "Queue" : "Send"} title={queues ? "Queue (Enter)" : "Send (Enter)"}
            disabled={!host.live || sending || !sendable || dictation.active}>
            <Icon name="arrowUp" />
          </IconButton>
        )}
        </div>
      </form>
      <div className="chat-foot">
        <MetersToggle agent={agent} />
        <Meters agent={agent} className="m-foot" short />
        <span className="spacer" />
        <span className="chat-foot-mode" title={`Permission mode: ${modeLabel(agent.provider, agent.permission_mode)}`}>
          {modeNote(agent.provider, agent.permission_mode)}
        </span>
      </div>
      {(error ?? dictation.error) && (
        <div className="error chat-error dismissable" role="status">
          <span>
            {error ?? visible(dictation.error!)}
            {!error && <InstallOffer dictation={dictation} />}
          </span>
          <Dismiss
            onClick={() => {
              setError(null);
              dictation.clearError();
            }}
          />
        </div>
      )}
      </div>
      {dropping && (
        <div className="drop-hint" aria-hidden="true">
          Drop to attach
        </div>
      )}
      {moveTo && (
        <Dialog label="Switch provider" title={`Switch to ${accountName(moveTo.account)}?`} size="small" onClose={() => setMoveTo(null)}>
          <div className="dialog-stack">
            <p className="muted">
              The conversation so far, including tool output, is sent to {brandName(moveTo.account.provider)}. Switching back
              resumes this thread's earlier {providerName(agent.provider)} session.
            </p>
            <div className="dialog-actions">
              <Button variant="quiet" onClick={() => setMoveTo(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!canMove}
                onClick={() => {
                  const next = moveTo;
                  setMoveTo(null);
                  void moveTo_(next.account, next.choice);
                }}
              >
                Switch
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
  return (
    <div className="chat-surface">
      {chat}
      {shownPreview && (
        <FilePreview key={shownPreview.attempt} pane={pane} folder={meta.cwd} file={shownPreview.file}
          activity={host.live ? { step: lastStep, busy: agent.busy } : undefined}
          onSelect={(file) => setPreview({ file, attempt: shownPreview.attempt + 1 })}
          onClose={() => setPreview(null)} />
      )}
    </div>
  );
}

/** "Continued in" / "Continued from": the other thread, opened on a click
 * while it is still open. Its title is the agent's pane title: text only. */
function ThreadLink({ item, host }: { item: Extract<Item, { type: "link" }>; host: AgentHost }) {
  const e = item.event;
  const to = e.kind === "continued_to";
  const other = host.paneOf(str(e.agent));
  const title = visible(str(e.title));
  const provider = providerName(str(e.provider));
  const name = title.toLowerCase().includes(provider.toLowerCase()) ? title : `${title}, ${provider}`;
  const at = typeof e.ts === "number" ? new Date(e.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  const link =
    other !== null ? (
      <LinkButton onClick={() => host.openPane(other)}>
        {name}
      </LinkButton>
    ) : (
      <b title="That thread is closed">{name}</b>
    );
  return (
    <div className={`thread-link ${to ? "to" : "from"}`} data-event={item.id} role="separator">
      {to ? (
        <>
          Continued in {link} &rarr;
          <span className="faint">{at ? `${at}, ` : ""}with its handoff brief. This thread is settled.</span>
        </>
      ) : (
        <>
          &larr; Continued from {link}
          <span className="faint">its brief is the first message; the old thread is under Settled</span>
        </>
      )}
    </div>
  );
}

/** Above the composer (17, 18): the context meter turned amber past the
 * threshold with the offer to continue, then the brief while it is asked for,
 * written and ready. */
/** The label of a side chat (#234): whose it is, and its three ways out. */
function SideBar({ meta, host, answer }: { meta: PaneMeta; host: AgentHost; answer: string | null }) {
  const agent = meta.agent!;
  const link = agent.side_of!;
  const parent = host.paneOf(link.agent);
  const [error, setError] = useState<string | null>(null);

  function toThread() {
    if (parent === null || answer === null) return;
    host.drafts.edit(link.agent, (draft) => draftWithAnswer(draft, answer));
    host.openPane(parent);
  }

  async function run(work: Promise<ReplyResult | string | null>) {
    setError(null);
    const result = await work;
    const failed = typeof result === "string" || result === null ? result : failure(result);
    if (failed) setError(failed);
  }

  return (
    <div className="continue-bar side-bar" role="status">
      <Badge>Side chat</Badge>
      <span className="continue-note">
        of{" "}
        {parent !== null ? (
          <LinkButton onClick={() => host.openPane(parent)}>
            {visible(link.title)}
          </LinkButton>
        ) : (
          <b title="That thread is closed">{visible(link.title)}</b>
        )}
        . It starts from that thread's context, read-only; the thread never sees it.
      </span>
      <span className="spacer" />
      <Button disabled={!host.live || parent === null || answer === null} onClick={toThread}>
        Send to thread
      </Button>
      <Button disabled={!host.live || !host.side} onClick={() => void run(host.side!.keep(meta.id, agent.id))}>
        Keep as thread
      </Button>
      <Button variant="quiet" disabled={!host.live || !host.side} onClick={() => void run(host.side!.close(meta.id))}>
        Close
      </Button>
      {error && <ErrorText as="span">{error}</ErrorText>}
    </div>
  );
}

function ContinueBar({ meta, host }: { meta: PaneMeta; host: AgentHost }) {
  const agent = meta.agent!;
  const used = contextPercent(agent.meters);
  const brief = agent.brief;
  // Ticks every second while the brief is written, for its timer.
  useNow(brief?.state === "writing" ? brief.since_ms : undefined);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!brief && !offersContinue(agent, used)) return null;
  const m = agent.meters;
  const at = m?.compact_at && m.context_window ? Math.round((m.compact_at / m.context_window) * 100) : null;

  async function ask() {
    setAsking(true);
    setError(null);
    const failed = failure(await host.brief(meta.id));
    setAsking(false);
    if (failed) setError(failed);
  }

  return (
    <div className="continue-bar" role="status" aria-live="polite">
      {used !== null && (
        <span className={`continue-ctx${pastContinueAt(agent, used) ? " warn" : ""}`}>ctx {used}%</span>
      )}
      {!brief && (
        <>
          <span className="continue-note">
            {at !== null ? `auto-compacts at ~${at}%, ` : ""}a fresh thread keeps more detail
          </span>
          <span className="spacer" />
          <Button disabled={!host.live || asking} onClick={() => void ask()}>
            Continue in new thread
          </Button>
        </>
      )}
      {brief?.state === "waiting" && (
        <>
          <span className="spacer" />
          <span className="continue-live">
            <span className="sd working" aria-hidden="true" />
            Handoff brief after this turn
          </span>
        </>
      )}
      {brief?.state === "writing" && (
        <>
          <span className="spacer" />
          <span className="continue-live">
            <span className="sd working" aria-hidden="true" />
            Writing handoff brief
            <span className="faint num">{elapsed(brief.since_ms)}</span>
          </span>
        </>
      )}
      {brief?.state === "ready" && (
        <>
          <span className="continue-note">Handoff brief ready: it opens as a draft, nothing is sent</span>
          <span className="spacer" />
          <Button variant="primary" onClick={() => host.continueIn(meta.id)}>
            Open in new thread
          </Button>
        </>
      )}
      {error && <ErrorText as="span">{error}</ErrorText>}
    </div>
  );
}

function containsTool(rows: StepRow[], tool: ToolItem): boolean {
  return rows.some((row) => row === tool || (row.type === "group" && row.tools.includes(tool)));
}

function ToolRun({ tools, children }: { tools: ToolItem[]; children: React.ReactNode }) {
  const views = tools.map((t) => toolView(t.name, t.input, inputSummary(t.input, t.name)));
  const failed = tools.filter((t) => t.result?.error).length;
  const running = tools.some((t) => !t.result);
  const ms = tools.reduce((sum, t) => sum + Math.max(0, (t.result?.ts ?? t.ts) - t.ts), 0);
  const last = views.at(-1)!;
  return (
    <ActivityRow
      className="act-run"
      icon={<Icon name={views.every((v) => v.icon === views[0]!.icon) ? views[0]!.icon : "bolt"} />}
      title={runTitle(views.map((v) => v.label))}
      detail={failed ? `${failed} failed` : visible(last.what)}
      detailTitle={failed ? undefined : last.full}
      meta={running ? undefined : took(ms)}
      state={failed ? "failed" : running ? "running" : "done"}
    >
      {children}
    </ActivityRow>
  );
}

function ChatItem({
  item,
  host,
  open,
  answer,
  parked,
  files,
  images,
  imagePane,
  onPreview,
  settle,
  forkControls,
  menu,
  reply,
  note,
  sent,
}: {
  item: Item;
  host: AgentHost;
  /** Where the files a user message carried load from (#181). */
  sent?: { pane: PaneId; folder: string | null | undefined; onPreview(file: PreviewSelection, trigger: HTMLButtonElement): void };
  open: boolean;
  answer: React.ReactNode;
  /** The pane's current parking, shown under its own `limit` event. */
  parked?: AgentLimit;
  files?: { pane: PaneId; paths: string[]; onPreview(file: PreviewSelection, trigger: HTMLButtonElement): void };
  /** Images a read step looked at, as thumbnails on its row. */
  images?: string[];
  imagePane?: PaneId;
  onPreview?(file: PreviewSelection, trigger: HTMLButtonElement): void;
  /** Settle the thread (#32), offered on the done card that ends it. */
  settle?: () => void;
  forkControls?: React.ReactNode;
  menu?: (anchor: HTMLElement) => ContextAction[];
  /** Where this reply's widgets send answers (#37); null keeps them inert. */
  reply?: WidgetAnswer | null;
  /** An open request's note: where else it can be answered. */
  note?: string;
}) {
  const menuRef = menu ? contextTarget(menu) : undefined;
  switch (item.type) {
    case "user": {
      // Another agent's reply a room passed on (#36): shown as its message.
      if (item.handover) {
        const pane = item.handover.agent ? host.paneOf(item.handover.agent) : null;
        const reply = (
          <RoomReply id={item.id} from={item.handover.from} text={item.text} failed={false} note="handed over"
            open={pane === null ? undefined : () => host.openPane(pane)} />
        );
        return forkControls ? <div className="fork-user">{reply}{forkControls}</div> : reply;
      }
      // The "Attached files:" note shows as the files themselves (#181).
      const { words, paths } = sent ? splitAttached(item.text) : { words: item.text, paths: [] };
      let bubble = (
        <div className="msg user" data-event={item.id} ref={menuRef} tabIndex={0}>
          {words.trim() !== "" && visible(words)}
          {sent && paths.length > 0 && (
            <SentFiles
              pane={sent.pane}
              folder={sent.folder}
              paths={paths}
              notInline={new Set((item.images ?? []).filter((i) => !i.inline).map((i) => i.path))}
              note={item.imageNote}
              onPreview={sent.onPreview}
            />
          )}
        </div>
      );
      // Room replies the thread's agent had not seen went along (#161).
      if (item.replies) {
        bubble = (
          <div className="room-ask">
            {bubble}
            <span className="faint room-to">with {item.replies} room {item.replies === 1 ? "reply" : "replies"}</span>
          </div>
        );
      }
      return forkControls ? <div className="fork-user">{bubble}{forkControls}</div> : bubble;
    }
    case "text":
      return (
        <div className="msg assistant md" data-event={item.id} ref={menuRef} tabIndex={0}>
          <WidgetContext.Provider value={reply ?? null}>
            <ImageContext.Provider value={sent ?? null}>
              <Markdown text={visible(item.text)} />
            </ImageContext.Provider>
          </WidgetContext.Provider>
        </div>
      );
    case "ask":
      return <RoomAsk id={item.id} text={item.text} to={item.to} />;
    case "delegate": {
      const pane = host.paneOf(item.agent);
      return (
        <div className={`room-reply${item.status === "failed" ? " failed" : ""}`} data-event={item.id}>
          <div className="room-who">
            <span className="room-av" aria-label={providerName(item.provider)}><ProviderMark provider={item.provider} /></span>
            <span className="strong">{visible(item.title)}</span>
            <span className="faint">{visible(item.status)}</span>
            {pane !== null && (
              <LinkButton onClick={() => host.openPane(pane)}>
                Open helper
              </LinkButton>
            )}
          </div>
          <div className="msg assistant md" ref={menuRef} tabIndex={0}><Markdown text={visible(item.text)} /></div>
        </div>
      );
    }
    case "reply": {
      const pane = host.paneOf(item.agent);
      return (
        <RoomReply
          id={item.id}
          from={item.from}
          text={item.text}
          failed={item.failed}
          open={pane === null ? undefined : () => host.openPane(pane)}
        />
      );
    }
    case "pass":
      return <RoomHandoff id={item.id} from={item.from} to={item.to} left={item.left} joined={item.joined} />;
    case "reasoning": {
      const text = visible(item.text).trim();
      const line = thoughtLine(text);
      return (
        <ActivityRow quiet icon={<Icon name="brain" />} title={line || "Thinking"} data-event={item.id}>
          {text !== line && <div className="act-prose" ref={menuRef} tabIndex={0}>{text}</div>}
        </ActivityRow>
      );
    }
    case "tool": {
      // Waiting on you: the row is the approval card, one place per tool.
      if (item.approval && open) {
        return <PermissionCard event={item.approval.event} open answer={answer} note={note} />;
      }
      if (item.name === PLAN_TOOL) return <PlanRow item={item} />;
      const view = toolView(item.name, item.input, inputSummary(item.input, item.name));
      const decided = decisionBadge(item.approval?.decision);
      const badge = decided && <Badge tone={decided.tone}>{decided.label}</Badge>;
      // Denied or never answered: the call did not run, whatever came back.
      const unrun = item.approval?.decision === "deny" || item.approval?.decision === "lost";
      const state = item.result ? (item.result.error ? "failed" : "done") : unrun ? "done" : "running";
      const meta = item.result ? took(Math.max(0, item.result.ts - item.ts)) : undefined;
      const body = (
        <>
          <pre className="tool-input">{prettyJson(item.input)}</pre>
          {item.result && <pre className="tool-output">{visible(item.result.text) || "(no output)"}</pre>}
        </>
      );
      const card = view.helper ? (
        <ActivityRow
          icon={<span className="room-av"><ProviderMark provider="claude" /></span>}
          title={visible(view.helper.title)}
          sub={[state === "running" ? "Running" : state === "failed" ? "Failed" : "Done", view.helper.kind].filter(Boolean).join(" · ")}
          badge={badge}
          meta={meta}
          state={state}
          data-event={item.id}
          data-result={item.result?.id}
        >
          {body}
        </ActivityRow>
      ) : (
        <ActivityRow
          icon={<Icon name={view.icon} />}
          title={visible(toolLabel(view.label, unrun ? "unrun" : item.result ? "done" : "running"))}
          detail={visible(view.what)}
          detailTitle={view.full}
          badge={badge}
          meta={meta}
          state={state}
          data-event={item.id}
          data-result={item.result?.id}
        >
          {body}
        </ActivityRow>
      );
      const thumbs = images?.length && imagePane !== undefined && onPreview ? (
        <div className="step-images">
          {images.flatMap((path) => {
            const format = previewFormat(path);
            return format ? [<FileThumbnail key={path} small pane={imagePane} path={path} format={format} onPreview={onPreview} />] : [];
          })}
        </div>
      ) : null;
      if (!files?.paths.length && !thumbs) return card;
      return (
        <div className="tool-with-files">
          {card}
          {thumbs}
          {files?.paths.length ? <FileLinks {...files} cards={createsFiles(item.name, item.input)} /> : null}
        </div>
      );
    }
    case "permission":
      return <PermissionCard event={item.event} decision={item.decision} open={open} answer={answer} note={note} />;
    case "turn": {
      const e = item.event;
      const failed = e.is_error === true;
      const stopped = e.stopped === true;
      const time = typeof e.duration_ms === "number" ? took(e.duration_ms) : null;
      // Cost and the session id sit in the pane header, not in the chat.
      if (failed || stopped || item.files === 0) {
        const parts = [failed ? "turn failed" : stopped ? "stopped" : "done", ...(time ? [time] : [])];
        return <div className={`turn${failed ? " failed" : ""}`} data-event={item.id}>
          {parts.join(" · ")}
          {forkControls && <div className="fork-actions">{forkControls}</div>}
        </div>;
      }
      return (
        <div className="done-card" data-event={item.id}>
          <div className="done-head">{time ? `Done in ${time}` : "Done"}</div>
          <div className="done-stats">{item.files === 1 ? "1 file edited" : `${item.files} files edited`}</div>
          {(settle || forkControls) && (
            <div className="done-actions fork-actions">
              {settle && <Button variant="quiet" title="Done for now: folds under Settled" onClick={settle}>
                <Icon name="check" />
                Settle
              </Button>}
              {forkControls}
            </div>
          )}
        </div>
      );
    }
    case "notice":
      return <div className={`notice ${item.level}`} data-event={item.id}>{visible(item.text)}</div>;
    case "session":
      // The session id and model live in the pane header.
      return null;
    case "limit": {
      const e = item.event;
      const when = resetsAt(e.resets_at);
      return (
        <div className="limit" data-event={item.id} role="status">
          <p>
            <strong>{providerName(str(e.provider))} hit its usage limit.</strong>
            {when ? ` It resets ${when}.` : ""} Continue this thread on another provider, or wait and send again.
          </p>
          {parked && (
            <p className="parked-note">
              {parked.resume_at
                ? `Parked: perch resumes this session ${resetsAt(parked.resume_at)}.`
                : "Parked: Resume now continues this session once the limit has reset."}
            </p>
          )}
          {answer && <div className="limit-actions">{answer}</div>}
        </div>
      );
    }
    case "compaction": {
      const e = item.event;
      const sizes = compactionSizes(e.pre_tokens, e.post_tokens, e.context_window);
      return (
        <div className="handoff compaction" data-event={item.id} role="separator">
          <span>
            {compactedHow(e.trigger)}
            {sizes && <span className="muted"> · {sizes}</span>}
          </span>
        </div>
      );
    }
    case "model": {
      // Model ids and efforts are text, checked by the daemon; shown as text.
      const e = item.event;
      const label = choiceLabel({ model: str(e.to) || null, effort: str(e.effort) || null });
      return (
        <div className="mode-mark" data-event={item.id} role="separator">
          <Icon name="sliders" />
          Model: {label}
          <span className="faint">from the next turn on</span>
        </div>
      );
    }
    case "mode": {
      const e = item.event;
      const provider = str(e.provider);
      const to = str(e.to);
      if (to === BYPASS) {
        const at = typeof e.ts === "number" ? new Date(e.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
        return (
          <div className="mode-mark is-bypass" data-event={item.id} role="separator">
            <Icon name="alert" />
            Bypass on
            <span className="faint">{at ? `${at}, ` : ""}every tool runs without asking</span>
          </div>
        );
      }
      return (
        <div className="mode-mark" data-event={item.id} role="separator">
          <Icon name="shield" />
          Mode changed: {modeLabel(provider, str(e.from))} &rarr; {modeLabel(provider, to)}
          <span className="faint">
            {str(e.from) === BYPASS
              ? "Bypass is off; the agent restarts without it between turns"
              : "from the next tool call on; a running command is not affected"}
          </span>
        </div>
      );
    }
    case "brief": {
      const e = item.event;
      if (e.state === "ready") {
        return (
          <ActivityRow
            className="brief-card"
            icon={<Icon name="file" />}
            title="Handoff brief"
            detail={`${e.truncated === true ? "cut to its first 16 KB, " : ""}written by the agent, opens as the new thread's draft`}
            data-event={item.id}
          >
            <pre className="brief-text">{visible(str(e.text))}</pre>
          </ActivityRow>
        );
      }
      return (
        <div className="notice warn" data-event={item.id}>
          {e.state === "cancelled" ? "Handoff brief cancelled" : "No handoff brief"}
          {str(e.reason) ? `: ${visible(str(e.reason))}` : ""}
        </div>
      );
    }
    case "link":
      return <ThreadLink item={item} host={host} />;
    case "handoff": {
      const e = item.event;
      return (
        <div className="handoff" data-event={item.id} role="separator">
          <span>
            {e.resumed === true ? "Back on" : "Continued on"} {providerName(str(e.to))}
            <span className="muted">
              {" "}
              · from {providerName(str(e.from))}
              {e.auto === true ? " · automatic fallback" : ""}
              {e.resumed === true ? " · its own session resumed" : ""}
            </span>
          </span>
        </div>
      );
    }
  }
}

/** A readable label for one of Claude's `permission_suggestions`, or Codex's
 * "for this session" approval, saying what it covers for request `tool`. */
export function suggestionLabel(s: unknown, tool = ""): string {
  return visible(rawSuggestionLabel(s, tool));
}

function rawSuggestionLabel(s: unknown, tool: string): string {
  const o = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
  const where = str(o.destination) || "session";
  switch (o.type) {
    case "addRules":
    case "replaceRules": {
      const rules = Array.isArray(o.rules) ? o.rules : [];
      const names = rules.map((r) => {
        const rule = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
        const tool = str(rule.toolName) || "?";
        return str(rule.ruleContent) ? `${tool}(${str(rule.ruleContent)})` : tool;
      });
      return `${str(o.behavior) || "allow"} ${names.join(", ")} (${where})`;
    }
    case "addDirectories":
      return `add directory ${(Array.isArray(o.directories) ? o.directories : []).map(str).join(", ")} (${where})`;
    case "setMode":
      return `switch to ${str(o.mode)} mode (${where})`;
    case "acpAllowAlways":
      return "allow this always, as the agent offers it";
    case "acceptForSession":
      // What Codex's session approval cache covers per request type.
      if (tool === "shell") return "allow this command now and again without asking until the Codex session ends";
      if (tool === "apply_patch") return "allow these changes and later changes to the same files without asking until the Codex session ends";
      return "allow this request now and similar ones without asking until the Codex session ends";
    default:
      return inputSummary(s);
  }
}

/** The open request as the `permission` event it came from. */
export function pendingEvent(p: PendingPermission): AgentEvent {
  return { ...p, id: p.event, ts: 0, kind: "permission" };
}

export type Answer = (
  pending: PendingPermission,
  decision: AgentDecision,
  suggestion?: number,
  message?: string,
  /** The view showed the whole input (see `PendingPermission.needs_review`). */
  fullView?: boolean,
) => Promise<ReplyResult>;

export type AnswerQuestion = (
  pending: PendingPermission,
  selections: number[][] | null,
  /** A typed "Other" answer per question. */
  other?: (string | null)[],
) => Promise<ReplyResult>;

/** Bytes of a typed answer, as the daemon takes it. */
const MAX_OTHER = 1024;

export function QuestionAnswer({ pending, live, answer }: {
  pending: PendingPermission;
  live: boolean;
  answer: AnswerQuestion;
}) {
  const questions = pending.questions ?? [];
  const group = useId();
  const [selected, setSelected] = useState<number[][]>(() => questions.map(() => []));
  const [typed, setTyped] = useState<string[]>(() => questions.map(() => ""));
  const [chosen, setChosen] = useState<boolean[]>(() => questions.map(() => false));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const off = busy || !live;
  const long = typed.some((text, index) => chosen[index] && new TextEncoder().encode(text.trim()).length > MAX_OTHER);
  const ready = !long && questions.every((_, index) =>
    chosen[index] ? typed[index].trim() !== "" : selected[index].length > 0);

  function pickOther(question: number, on: boolean) {
    setChosen((previous) => previous.map((value, index) => (index === question ? on : value)));
    if (on && !questions[question].multiSelect) {
      setSelected((previous) => previous.map((choices, index) => (index === question ? [] : choices)));
    }
  }

  function select(question: number, option: number) {
    if (!questions[question].multiSelect) pickOther(question, false);
    setSelected((previous) => previous.map((choices, index) => {
      if (index !== question) return choices;
      if (!questions[index].multiSelect) return [option];
      return choices.includes(option) ? choices.filter((choice) => choice !== option) : [...choices, option];
    }));
  }

  async function send(selections: number[][] | null) {
    setBusy(true);
    setError(null);
    const other = selections && chosen.includes(true)
      ? typed.map((text, index) => (chosen[index] ? text.trim() : null))
      : undefined;
    const failed = failure(await answer(pending, selections, other));
    setBusy(false);
    if (failed) setError(failed);
  }

  return (
    <form className="agent-question-form permission-actions" onSubmit={(event) => {
      event.preventDefault();
      if (!off && ready) void send(selected);
    }}>
      {questions.map((question, index) => (
        <fieldset key={index} disabled={off}>
          <legend>{visible(question.question)}</legend>
          {question.multiSelect && <p className="muted">Select all that apply.</p>}
          {question.options.map((option, choice) => {
            const checked = selected[index].includes(choice);
            const description = option.description && <span>{visible(option.description)}</span>;
            return question.multiSelect ? (
              <label key={choice} className={`set-opt${checked ? " is-on" : ""}${off ? " is-off" : ""}`}>
                <Checkbox checked={checked} disabled={off} onChange={() => select(index, choice)} />
                <span><b>{visible(option.label)}</b>{description}</span>
              </label>
            ) : (
              <RadioCard
                key={choice}
                name={`${group}-${index}`}
                title={visible(option.label)}
                checked={checked}
                disabled={off}
                onSelect={() => select(index, choice)}
              >
                {option.description && visible(option.description)}
              </RadioCard>
            );
          })}
          {question.multiSelect ? (
            <label className={`set-opt${chosen[index] ? " is-on" : ""}${off ? " is-off" : ""}`}>
              <Checkbox checked={chosen[index]} disabled={off} onChange={() => pickOther(index, !chosen[index])} />
              <span><b>Other</b><span>Write your own answer</span></span>
            </label>
          ) : (
            <RadioCard
              name={`${group}-${index}`}
              title="Other"
              checked={chosen[index]}
              disabled={off}
              onSelect={() => pickOther(index, true)}
            >
              Write your own answer
            </RadioCard>
          )}
          {chosen[index] && (
            <Input bare
              className="question-other"
              value={typed[index]}
              maxLength={MAX_OTHER}
              disabled={off}
              placeholder="Your answer"
              aria-label={`Other answer: ${visible(question.question)}`}
              autoFocus
              onChange={(event) => {
                const text = event.target.value.replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, " ");
                setTyped((previous) => previous.map((value, at) => (at === index ? text : value)));
              }}
            />
          )}
        </fieldset>
      ))}
      {long && <p className="muted">That answer is too long.</p>}
      <div className="row">
        <Button type="submit" variant="primary" disabled={off || !ready}>
          Send answers
        </Button>
        <Button type="button" variant="quiet" disabled={off} onClick={() => void send(null)}>
          Skip
        </Button>
      </div>
      {error && <ErrorText role="alert">{error}</ErrorText>}
    </form>
  );
}

/** Why an untrusted folder matters for this agent: the whole sentence and
 * the few words a phone has room for. */
function trustNote(provider: string): { long: string; short: string } {
  if (provider === "codex") {
    return {
      long: "This folder is not trusted in perch: Codex runs read-only, without its .codex/config.toml, hooks and exec policies.",
      short: "Not trusted: Codex runs read-only.",
    };
  }
  if (provider === "acp") {
    return {
      long: "This folder is not trusted in perch: perch refuses the agent's file writes and asks for every edit.",
      short: "Not trusted: every edit needs your OK.",
    };
  }
  return {
    long: "Project settings of this folder are not loaded (hooks, permission rules, MCP servers): it is not trusted in perch.",
    short: "Not trusted: hooks, rules and MCP servers are off.",
  };
}

/** The plan's "always" answer, named by what it switches on. */
function planAlways(s: unknown): string {
  const o = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
  return o.type === "setMode" && o.mode === "acceptEdits" ? "Approve, accept edits" : "Approve and remember";
}

/** Allow once / Always allow (with the rule to remember) / Deny (with an
 * optional reason) for one open request. `fullView`: the card above shows the whole
 * input; without it, requests whose summary can hide something offer only
 * Deny and Open. */
export function PermissionAnswer({
  pending,
  live,
  answer,
  fullView = false,
  open,
}: {
  pending: PendingPermission;
  live: boolean;
  answer: Answer;
  fullView?: boolean;
  open?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [denying, setDenying] = useState(false);
  const [pick, setPick] = useState(0);
  const suggestions = pending.suggestions;
  // Leaving plan mode: the same answers, in the plan's words.
  const plan = pending.tool_name === PLAN_TOOL;

  async function send(decision: AgentDecision, suggestion?: number, message?: string) {
    setBusy(true);
    const failed = failure(await answer(pending, decision, suggestion, message, fullView));
    setBusy(false);
    if (failed) {
      toast.fail("Couldn't send your answer", failed, {
        id: `answer-${pending.request_id}`,
        actions: [{ label: "Try again", primary: true, run: () => send(decision, suggestion, message) }],
      });
      return;
    }
    toast.dismiss(`answer-${pending.request_id}`);
    const what = requestAsk(pending.tool_name);
    if (decision === "deny") toast.ok(plan ? "Sent back to planning" : "Denied", { body: plan ? undefined : what });
    else if (decision === "always") toast.ok("Always allowed", { body: suggestionLabel(suggestions[suggestion ?? 0], pending.tool_name) });
    else toast.ok(plan ? "Plan approved" : "Allowed", { body: plan ? undefined : what });
  }

  const off = !live || busy;
  const canAllow = fullView || quickAllow(pending);
  const toggle = useContext(InputToggle);
  return (
    <div className="permission-actions" data-request={pending.request_id}>
      {!canAllow && (
        <p className="muted review-note">
          The summary doesn't show all of this request: open the agent to see all of it before allowing.
        </p>
      )}
      {/* Always allow with the rule it remembers on the left, Deny and the
          one-time allow on the right (05). A phone stacks the rule pair over
          the answers. */}
      <div className="row">
        {canAllow && suggestions.length > 0 && (
          <div className="perm-always">
            <Button
              className="always-btn"
              disabled={off}
              title={suggestionLabel(suggestions[pick], pending.tool_name)}
              onClick={() => void send("always", pick)}
            >
              {plan ? planAlways(suggestions[pick]) : "Always allow"}
            </Button>
            {suggestions.length > 1 ? (
              <Select
                value={pick}
                onChange={(e) => setPick(Number(e.target.value))}
                aria-label="What to always allow"
                disabled={off}
              >
                {suggestions.map((s, i) => (
                  <option key={i} value={i}>
                    {suggestionLabel(s, pending.tool_name)}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="always-what" title={suggestionLabel(suggestions[0], pending.tool_name)}>
                {suggestionLabel(suggestions[0], pending.tool_name)}
              </span>
            )}
          </div>
        )}
        {toggle}
        <span className="spacer" />
        <Button
          className="deny-btn"
          disabled={off}
          onClick={() => (denying ? void send("deny", undefined, reason.trim() || undefined) : setDenying(true))}
        >
          {plan ? "Keep planning" : "Deny"}
        </Button>
        {canAllow ? (
          <Button variant="primary" className="allow-btn" disabled={off} onClick={() => void send("allow")}>
            {plan ? "Approve plan" : "Allow once"}
          </Button>
        ) : (
          open && (
            <Button variant="primary" className="allow-btn" onClick={open}>
              Open to review
            </Button>
          )
        )}
      </div>
      {denying && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void send("deny", undefined, reason.trim() || undefined);
          }}
        >
          <Input bare
            value={reason}
            maxLength={2048}
            onChange={(e) => setReason(e.target.value)}
            placeholder={plan ? "What to change (optional)" : "Reason for the agent (optional)"}
            aria-label={plan ? "What to change in the plan" : "Reason for denying"}
            autoFocus
          />
          <Button type="submit" disabled={off}>
            {plan ? "Send" : "Send deny"}
          </Button>
        </form>
      )}
    </div>
  );
}

/** A request's tool as the card's header names it: an MCP tool by its
 * readable name, others as the agent calls them. Text only. */
function requestTool(tool: string): string {
  return tool.startsWith("mcp__") ? toolView(tool, null, "").label : visible(tool);
}

/** What an open request asks for, in words: "Run a command", "Edit a file";
 * other tools by name. Text only. */
function requestAsk(tool: string): string {
  if (tool === "Bash" || tool === "exec_command" || tool === "shell") return "Run a command";
  if (tool === "Edit" || tool === "MultiEdit" || tool === "apply_patch") return "Edit a file";
  if (tool === "Write") return "Write a file";
  if (tool === "WebFetch") return "Fetch a page";
  return `Use ${requestTool(tool)}`;
}

/** Every field of a request the command line above did not show, each one
 * whole: a short value inline, a long one as a block. */
function RequestFields({ fields }: { fields: [string, unknown][] }) {
  if (!fields.length) return null;
  return (
    <dl className="request-fields">
      {fields.map(([key, value]) => {
        const text = typeof value === "string" ? visible(value) : prettyJson(value);
        const block = text.length > 80 || /[\r\n]/.test(text);
        return (
          <div key={key} className={block ? "is-block" : undefined}>
            <dt>{visible(key)}</dt>
            <dd>{block ? <pre className="tool-input">{text}</pre> : <code>{text}</code>}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/** What a request would do, all of it and readable (#136): its command or
 * changes once, the agent's description muted under it, then any other
 * field. The raw JSON only opens from "input". */
function RequestBody({ event }: { event: AgentEvent }) {
  const tool = str(event.tool_name);
  const changes = codexChanges(tool, event.input);
  const object = event.input !== null && typeof event.input === "object" && !Array.isArray(event.input);
  const key = changes === null ? mainKey(event.input) : "changes";
  const main = changes === null ? mainText(event.input) : null;
  const input = (object ? event.input : {}) as Record<string, unknown>;
  const description = str(event.description) || (key !== "description" ? str(input.description) : "");
  const fields = otherFields(event.input, key, description);
  // A change with fields this view does not draw shows them as JSON.
  const extra = changes !== null && (input.changes as unknown[]).some((c) =>
    !c || typeof c !== "object" || Object.keys(c).some((k) => !["path", "kind", "diff"].includes(k)));
  if (extra) fields.unshift(["changes", input.changes]);
  return (
    <>
      {changes?.map((c, i) => (
        <div className="change" key={i}>
          <p className="permission-path">
            {visible(c.kind || "change")} <code>{visible(c.path)}</code>
          </p>
          <pre className="tool-input diff">{visible(c.diff)}</pre>
        </div>
      ))}
      {main !== null && (
        <div className="request-main">
          <pre className="tool-input command">{visible(main)}</pre>
          {description && description !== main && <p className="permission-desc">{visible(description)}</p>}
        </div>
      )}
      {main === null && description && <p className="permission-desc">{visible(description)}</p>}
      {!object && <pre className="tool-input command">{typeof event.input === "string" ? visible(event.input) : prettyJson(event.input)}</pre>}
      <RequestFields fields={fields} />
      {str(event.blocked_path) && (
        <p className="permission-path blocked-path muted">
          <span>path</span>
          <LongPath path={visible(str(event.blocked_path))} />
        </p>
      )}
    </>
  );
}

/** Claude's plan, rendered as markdown, and whatever else its request asks. */
function PlanBody({ input }: { input: unknown }) {
  const { plan, rest } = planParts(input);
  return (
    <>
      {plan && (
        <div className="plan-doc md">
          <Markdown text={visible(plan)} />
        </div>
      )}
      <RequestFields fields={rest} />
    </>
  );
}

/** A plan request's tool row once answered (or allowed by the mode): one
 * line, "Plan approved", that opens into the plan. */
function PlanRow({ item }: { item: Extract<Item, { type: "tool" }> }) {
  const { plan } = planParts(item.input);
  return (
    <ActivityRow
      className="act-plan"
      icon={<Icon name="listCheck" />}
      title={planOutcome(item.approval?.decision)}
      detail={visible(thoughtLine(plan))}
      data-event={item.id}
      data-result={item.result?.id}
    >
      <div className="act-plan-body">
        <PlanBody input={item.input} />
      </div>
    </ActivityRow>
  );
}

/** The open card's command in a box of its own. The box gives way in a low
 * pane, says when there is more under it, and marks the card when even its
 * start would not fit beside the answers. */
function RequestScroll({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const el = box.current;
    const card = el?.parentElement;
    if (!el || !card) return;
    // Never under the start of the command, never taller than what it holds.
    el.style.minHeight = `${Math.min(MIN_COMMAND, el.scrollHeight)}px`;
    setMore(moreBelow(el.scrollTop, el.clientHeight, el.scrollHeight));
    const room = parseFloat(card.closest<HTMLElement>(".chat-log")?.style.getPropertyValue("--log-room") ?? "");
    // First without "Always allow", then without any way to allow.
    card.classList.remove("is-tight", "is-squeezed");
    for (const step of ["is-tight", "is-squeezed"]) {
      if (Number.isNaN(room) || !cardSqueezed(room, card.scrollHeight, el.offsetHeight, el.scrollHeight)) break;
      card.classList.add(step);
    }
  }, []);
  useLayoutEffect(() => {
    measure();
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    const log = el.closest(".chat-log");
    if (log) observer.observe(log);
    // The log sets the room in its own observer, which may run after this one.
    const frame = requestAnimationFrame(measure);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [measure]);
  return (
    <>
      <div className="request-scroll" ref={box} onScroll={measure} tabIndex={0} role="group" aria-label="What is asked">
        {children}
      </div>
      {more && <p className="more-below">More below: scroll to read all of it ↓</p>}
    </>
  );
}

/** The card's "input" control: the open card hands it to the answer row,
 * so the buttons and it share one line. */
const InputToggle = createContext<React.ReactNode>(null);

/** A tool request in the chat or on Overview. Open: the compact approval card
 * (#136, #141); answered without a tool row of its own: one line that opens
 * into the details (#148). */
export function PermissionCard({
  event,
  decision,
  open,
  answer,
  note,
}: {
  event: AgentEvent;
  decision?: string;
  open: boolean;
  answer?: React.ReactNode;
  /** Where else the request can be answered, top right. */
  note?: string;
}) {
  const [raw, setRaw] = useState(false);
  const rawId = useId();
  if (Array.isArray(event.questions) && event.questions.length) {
    const status = decision === "allow" ? "Answered" : decision === "deny" ? "Skipped" : "Question closed";
    return (
      <div className={`permission${open ? " open" : ""}`} data-event={event.id} data-request={str(event.request_id)}>
        <div className="permission-head"><span className="tool-name">Agent question</span></div>
        {open ? (answer ?? <p className="muted">Waiting for answers.</p>) : (
          <p className="muted">{status}</p>
        )}
      </div>
    );
  }
  const tool = str(event.tool_name);
  const plan = tool === PLAN_TOOL && event.input !== null && typeof event.input === "object" && !Array.isArray(event.input);
  const body = plan ? <PlanBody input={event.input} /> : <RequestBody event={event} />;
  if (!open) {
    const badge = decisionBadge(decision);
    return (
      <ActivityRow
        className={plan ? "permission done act-plan" : "permission done"}
        title={plan ? planOutcome(decision) : requestTool(tool)}
        detail={plan ? visible(thoughtLine(planParts(event.input).plan)) : inputSummary(event.input, tool)}
        badge={!plan && <Badge tone={badge?.tone}>{badge?.label ?? "Answered"}</Badge>}
        data-event={event.id}
        data-request={str(event.request_id)}
      >
        <div className="permission-body">{body}</div>
      </ActivityRow>
    );
  }
  const toggle = (
    <Button variant="quiet" size="small" className="input-toggle" aria-expanded={raw} aria-controls={rawId} onClick={() => setRaw(!raw)}>
      input
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
    </Button>
  );
  return (
    <div className={`permission open${plan ? " is-plan" : ""}`} data-event={event.id} data-request={str(event.request_id)}>
      <div className="permission-head">
        <StatusTag tone="need" icon={<Icon name="needCircle" />}>Needs you</StatusTag>
        <span className="permission-title">{plan ? "Review the plan" : requestAsk(tool)}</span>
        {note && <span className="permission-note">{note}</span>}
      </div>
      <RequestScroll>{body}</RequestScroll>
      {answer ? (
        <InputToggle.Provider value={toggle}>{answer}</InputToggle.Provider>
      ) : (
        <div className="permission-foot">
          <p className="muted">Waiting for approval.</p>
          {toggle}
        </div>
      )}
      {raw && <pre id={rawId} className="tool-input">{prettyJson(event.input)}</pre>}
    </div>
  );
}
