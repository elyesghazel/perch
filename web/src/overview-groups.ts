// What the overview lists (#162): threads grouped Needs you / Running / Done.
// Settled threads stay out, and so do idle ones (seen, nothing new): the
// sidebar has them. A helper is listed only while it waits for you, under
// its own title; its thread's row speaks for it otherwise.

import { CHATS_KEY } from "./chats.ts";
import type { Activity, ProjectView } from "./model.ts";
import type { PaneId, PaneMeta, ScheduleMeta, WatcherMeta } from "./protocol.ts";
import { splitSettled } from "./threads.ts";

export type OverviewGroup = "needs" | "running" | "done";

export interface OverviewItem {
  pane: PaneMeta;
  activity: Activity;
  ws: number;
  /** The folder it runs in, or "No folder" for a chat. */
  where: string;
  /** The title of the thread a helper runs under. */
  parent: PaneMeta | null;
}

export interface Overview {
  needs: OverviewItem[];
  running: OverviewItem[];
  done: OverviewItem[];
  /** Threads that are seen and quiet, not listed. */
  idle: number;
  settled: number;
}

/** The group a thread in `state` goes in; null leaves it out. */
export function groupOf(state: Activity): OverviewGroup | null {
  switch (state) {
    case "needs":
      return "needs";
    case "working":
    case "parked":
      return "running";
    case "done":
    case "exited":
      return "done";
    default:
      return null;
  }
}

/** The folder a thread runs in: its repository, else its own folder. */
function folderOf(pane: PaneMeta, project: ProjectView): string {
  if (project.key === CHATS_KEY || !pane.cwd) return "No folder";
  if (project.key) return project.label;
  const path = pane.cwd.replace(/\/+$/, "");
  return path.slice(path.lastIndexOf("/") + 1) || path;
}

const ms = (at: { secs_since_epoch: number; nanos_since_epoch: number } | undefined) =>
  at ? at.secs_since_epoch * 1000 + at.nanos_since_epoch / 1e6 : 0;

/** When something last happened in a thread, Unix ms; 0 when unknown. */
export function changedAt(pane: PaneMeta): number {
  return Math.max(ms(pane.ring?.at), pane.agent?.meters?.turn_started_ms ?? 0, pane.agent?.plan?.updated_ms ?? 0);
}

export function overviewGroups(projects: ProjectView[], state: (pane: PaneMeta) => Activity): Overview {
  const out: Overview = { needs: [], running: [], done: [], idle: 0, settled: 0 };
  for (const project of projects) {
    for (const w of project.workspaces) {
      const { shown, settled } = splitSettled(w.agents);
      out.settled += settled.filter((n) => n.depth === 0).length;
      const byId = new Map<PaneId, PaneMeta>(w.agents.map((a) => [a.pane.id, a.pane]));
      for (const { pane, depth } of shown) {
        const activity = state(pane);
        const group = groupOf(activity);
        if (depth > 0 && group !== "needs") continue;
        if (!group) {
          out.idle += 1;
          continue;
        }
        const where = folderOf(pane, project);
        const parent = depth > 0 && pane.parent !== null ? (byId.get(pane.parent) ?? null) : null;
        out[group].push({ pane, activity, ws: w.ws.id, where, parent });
      }
    }
  }
  // Needs you and Done: newest first. Running: the longest-running first,
  // the parked ones after them.
  const newest = (a: OverviewItem, b: OverviewItem) => changedAt(b.pane) - changedAt(a.pane);
  out.needs.sort(newest);
  out.done.sort(newest);
  out.running.sort(
    (a, b) =>
      Number(a.activity === "parked") - Number(b.activity === "parked") ||
      (a.pane.agent?.meters?.turn_started_ms ?? Infinity) - (b.pane.agent?.meters?.turn_started_ms ?? Infinity) ||
      a.pane.id - b.pane.id,
  );
  return out;
}

/** A plan's progress: steps done of all, when the agent keeps a plan. */
export function planProgress(pane: PaneMeta): { done: number; total: number } | null {
  const items = pane.agent?.plan?.items ?? [];
  if (items.length === 0) return null;
  return { done: items.filter((i) => i.status === "completed").length, total: items.length };
}

export interface AutomationLine {
  /** The next scheduled run of an enabled schedule. Unix ms. */
  next: { name: string; at: number } | null;
  /** The newest run a schedule or watcher started. Unix ms. */
  last: { name: string; at: number } | null;
}

/** The overview's line about automations; null when there is nothing to say. */
export function automationLine(schedules: ScheduleMeta[] | null, watchers: WatcherMeta[] | null): AutomationLine | null {
  let next: AutomationLine["next"] = null;
  let last: AutomationLine["last"] = null;
  const fired = (name: string, at: number | undefined) => {
    if (at && (!last || at > last.at)) last = { name, at };
  };
  for (const s of schedules ?? []) {
    if (s.enabled && s.next_run !== undefined && (!next || s.next_run < next.at)) next = { name: s.name, at: s.next_run };
    fired(s.name, s.runs[0]?.started_ms);
  }
  for (const w of watchers ?? []) {
    for (const item of w.items) fired(w.name, item.created_ms);
  }
  return next || last ? { next, last } : null;
}
