// Shape the transcript once tool results and approvals have been paired.
import { PLAN_TOOL, type Approval } from "./approvals.ts";
import { inFolder, rasterImage } from "./files.ts";
import { type Profile, profileOf } from "./mentions.ts";
import type { AgentEvent } from "./protocol.ts";
import { readPaths, toolView } from "./tool-view.ts";
import { elapsed } from "./working.ts";

export type Item =
  | {
      type: "user";
      id: number;
      text: string;
      ts: number;
      steer: boolean;
      editable?: boolean;
      replies?: number;
      /** Images that went as images; `inline` false: only by path (#181). */
      images?: { path: string; inline?: boolean }[];
      imageNote?: string;
      /** Another agent's reply a room passed on (#36): the member that wrote
       * it (null: the thread's main agent) and its thread. */
      handover?: { from: Profile | null; agent: string };
    }
  | { type: "text"; id: number; ts: number; text: string; inherited: boolean }
  | { type: "reasoning"; id: number; ts: number; text: string }
  | {
      type: "tool"; id: number; ts: number; name: string; input: unknown; useId: string | null;
      result?: { id?: number; ts: number; text: string; error: boolean };
      /** The request it waited on, folded onto its row (#148). */
      approval?: Approval<AgentEvent>;
    }
  | { type: "permission"; id: number; event: AgentEvent; decision?: string }
  | { type: "turn"; id: number; event: AgentEvent; files: number }
  | { type: "notice"; id: number; text: string; level: string }
  | { type: "session"; id: number; session: string; model: string }
  | { type: "limit"; id: number; event: AgentEvent }
  | { type: "handoff"; id: number; event: AgentEvent }
  | { type: "mode"; id: number; event: AgentEvent }
  | { type: "model"; id: number; event: AgentEvent }
  | { type: "compaction"; id: number; event: AgentEvent }
  | { type: "brief"; id: number; event: AgentEvent }
  | { type: "link"; id: number; event: AgentEvent }
  | { type: "ask"; id: number; ts: number; steer: boolean; text: string; to: Profile[] }
  | { type: "delegate"; id: number; agent: string; title: string; provider: string; status: string; text: string }
  | { type: "reply"; id: number; from: Profile; agent: string; text: string; failed: boolean }
  /** One pet handing the thread over to another (pets). */
  | { type: "pass"; id: number; from: Profile | null; to: Profile; left: number; joined?: boolean };

export type UserItem = Extract<Item, { type: "user" }>;
export type ToolItem = Extract<Item, { type: "tool" }>;
type TurnEnd = Extract<Item, { type: "turn" }>;
type Note = Omit<Extract<Item, { type: "text" }>, "type"> & { type: "note" };

export type StepRow = Item | Note | { type: "group"; id: number; tools: ToolItem[] };
export type TranscriptRow = StepRow
  | { type: "worked"; id: number; label: string; rows: StepRow[] }
  | { type: "completion"; id: number; item: TurnEnd };

/** A `user` event as the thread shows it. A prompt a room wrapped in marks
 * and notes shows its `shown` words; one another agent handed over says
 * who. Events from older daemons show their text as sent. */
export function userItem(e: AgentEvent): UserItem {
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  const replies = typeof e.room_replies === "number" && e.room_replies > 0 ? e.room_replies : undefined;
  const images = Array.isArray(e.images)
    ? (e.images as unknown[]).flatMap((i) => {
        const image = i as { path?: unknown; inline?: unknown };
        return typeof image?.path === "string" ? [{ path: image.path, inline: image.inline !== false }] : [];
      })
    : undefined;
  const imageNote = typeof e.image_note === "string" ? e.image_note : undefined;
  const by = e.handover as { from?: unknown; agent?: unknown } | null | undefined;
  const handover = by && typeof by === "object" ? { from: profileOf(by.from), agent: str(by.agent) } : undefined;
  const text = typeof e.shown === "string" ? e.shown : str(e.text);
  return { type: "user", id: e.id, ts: e.ts, steer: e.steer === true, text, replies, images, imageNote, handover };
}

export function requestOf(item: Item): number | undefined {
  return item.type === "permission" ? item.id : item.type === "tool" ? item.approval?.id : undefined;
}

export function toolDidNotRun(tool: ToolItem): boolean {
  return tool.approval?.decision === "deny" || tool.approval?.decision === "lost";
}

function isPending(item: Item, pending: ReadonlySet<number>): boolean {
  const request = requestOf(item);
  return request !== undefined && pending.has(request);
}

/** Requests, failures and messages the user sent are always visible. */
function canFold(item: Item, pending: ReadonlySet<number>): boolean {
  if (isPending(item, pending)) return false;
  switch (item.type) {
    case "tool":
      return !item.result?.error && !toolDidNotRun(item) &&
        (!item.approval || item.approval.decision !== undefined || item.result !== undefined);
    case "permission": return item.decision === "allow" || item.decision === "always";
    case "notice": return item.level === "info";
    case "text": return !item.inherited;
    case "reasoning":
    case "compaction": return true;
    default: return false;
  }
}

function groupKind(item: Item, pending: ReadonlySet<number>): string | undefined {
  if (item.type !== "tool" || item.name === PLAN_TOOL || !canFold(item, pending)) return;
  const view = toolView(item.name, item.input, "");
  if (!view.helper) return view.label;
}

export function groupSteps(items: readonly Item[], pending: ReadonlySet<number>): StepRow[] {
  const rows: StepRow[] = [];
  let kind: string | undefined;
  let run: ToolItem[] = [];
  function flush() {
    if (run.length === 1) rows.push(run[0]);
    if (run.length > 1) rows.push({ type: "group", id: run[0].id, tools: run });
    run = [];
  }
  for (const item of items) {
    const next = groupKind(item, pending);
    if (next !== kind || next === undefined) flush();
    kind = next;
    if (kind !== undefined && item.type === "tool") run.push(item);
    else rows.push(item);
  }
  flush();
  return rows;
}

/** The final answer is the reply after the last tool call or thought. Providers
 * can emit several text blocks for it. A steered turn can have several prompts. */
function replyStart(items: readonly Item[]): number {
  let answer = items.length;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type === "tool" || item.type === "reasoning" || item.type === "user" || item.type === "ask") break;
    if (item.type === "text" && !item.inherited) answer = i;
  }
  return answer;
}

function workedLabel(turn: TurnEnd, start: number | undefined): string {
  const duration = turn.event.duration_ms;
  if (typeof duration === "number" && Number.isFinite(duration) && duration >= 0) {
    return `Worked for ${elapsed(0, duration)}`;
  }
  return start === undefined ? "Worked" : `Worked for ${elapsed(start, turn.event.ts)}`;
}

/** Steps a running turn keeps in view: the latest note and what follows it,
 * capped so a long burst of tools after it still folds. */
export const LIVE_TAIL = 3;

function stepCount(row: StepRow): number {
  return row.type === "group" ? row.tools.length : row.type === "note" ? 0 : 1;
}

/** A running turn folds its earlier steps into one row (#308). Rows that never
 * fold (failures, pending requests, messages) stay in place above it. */
function foldLive(live: StepRow[], out: TranscriptRow[], pending: ReadonlySet<number>) {
  let tail = Math.max(0, live.length - LIVE_TAIL);
  for (let i = live.length - 1; i >= tail; i--) {
    if (live[i].type === "note") { tail = i; break; }
  }
  const folded: StepRow[] = [];
  const kept: StepRow[] = [];
  live.slice(0, tail).forEach((row) => {
    const foldable = row.type === "group" || row.type === "note" || canFold(row, pending);
    (foldable ? folded : kept).push(row);
  });
  const count = folded.reduce((sum, row) => sum + stepCount(row), 0);
  if (count < 2) { out.push(...live); return; }
  out.push(...kept, {
    type: "worked", id: folded[0].id,
    label: `${count} earlier step${count === 1 ? "" : "s"}`, rows: folded,
  });
  out.push(...live.slice(tail));
}

/** Keep all rows between turns in order. Within a finished turn the fold sits
 * just before the answer, with failures and other persistent rows above it. */
export function transcriptRows(
  items: readonly Item[], pending: ReadonlySet<number>, running: boolean,
): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  let steps: Item[] = [];
  let started: number | undefined;
  function flush(turn?: TurnEnd, live = false) {
    const answerAt = live ? steps.length : replyStart(steps);
    const grouped = groupSteps(steps.slice(0, answerAt), pending);
    const activity: StepRow[] = [];
    const start = rows.length;
    for (const row of grouped) {
      const shown = row.type === "text" && !row.inherited ? { ...row, type: "note" as const } : row;
      if (turn && (row.type === "group" || row.type === "note" || canFold(row, pending))) {
        activity.push(shown);
      } else {
        rows.push(shown);
      }
    }
    if (!turn && live) {
      foldLive(rows.splice(start) as StepRow[], rows, pending);
      steps = [];
      started = undefined;
      return;
    }
    if (turn && activity.length) {
      const firstStep = steps.find((item) => "ts" in item);
      rows.push({
        type: "worked", id: turn.id, rows: activity,
        label: workedLabel(turn, started ?? (firstStep && "ts" in firstStep ? firstStep.ts : undefined)),
      });
    }
    rows.push(...steps.slice(answerAt));
    if (turn) rows.push(activity.length ? { type: "completion", id: turn.id, item: turn } : turn);
    steps = [];
    started = undefined;
  }

  for (const item of items) {
    if ((item.type === "user" || item.type === "ask") && !item.steer) {
      flush();
      rows.push(item);
      started = item.ts;
    } else if (item.type === "turn") {
      flush(item);
    } else if (item.type !== "session") {
      steps.push(item);
    }
  }
  flush(undefined, running);
  return rows;
}

/** The downloads endpoint serves only files inside the agent's folder. */
export function readImages(tool: ToolItem, folder: string | null): string[] {
  if (!tool.result || tool.result.error || toolDidNotRun(tool)) return [];
  return [...new Set(readPaths(tool.name, tool.input).flatMap((path) => {
    const relative = inFolder(path, folder);
    return relative && rasterImage(relative) ? [relative] : [];
  }))];
}
