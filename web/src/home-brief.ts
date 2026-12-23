// What the Home screen shows (#258): threads it watches, what runs now and
// what finished since you last looked (#315). What waits on you is
// `needsYou` (#314).

import type { ProjectView } from "./model.ts";
import { type RecentThread, recentThreads } from "./home-recent.ts";
import { planSummary } from "./plan.ts";
import { previewText, saidText } from "./preview.ts";
import type { PaneMeta } from "./protocol.ts";

export interface HomeBrief {
  /** The Home thread itself, once there is one. */
  home: RecentThread | null;
  /** Every thread Home watches: not Home, not archived, no helper. */
  threads: RecentThread[];
  /** Working with nothing waiting on you, longest-running first. */
  running: RecentThread[];
  /** Turns that ended since `since` and did not start again, newest first. */
  finished: RecentThread[];
}

/** How many Finished rows show before "Show all". */
export const FINISHED_SHOWN = 5;
/** Without a last look, Finished covers the last day. */
export const FIRST_LOOK_MS = 24 * 3_600_000;
const LOOKED_KEY = "perch.homeLooked";

type Store = Pick<Storage, "getItem" | "setItem">;

/** When this client last had Home open (Unix ms), or null. */
export function readLooked(store: Store | null): number | null {
  try {
    const value = Number(store?.getItem(LOOKED_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function writeLooked(store: Store | null, at: number): void {
  try {
    store?.setItem(LOOKED_KEY, String(Math.round(at)));
  } catch {
    // Private mode or full storage: Finished falls back to the last day.
  }
}

/** Where Finished starts: the last look, else a day before `now`. */
export function finishedFrom(looked: number | null, now: number): number {
  return looked ?? now - FIRST_LOOK_MS;
}

export function homeBrief(projects: readonly ProjectView[], since: number): HomeBrief {
  const all = recentThreads(projects);
  const home = all.find(({ pane }) => pane.agent?.home) ?? null;
  const threads = all.filter(({ pane }) => !pane.agent?.home && !pane.agent?.archived && !pane.parent);
  const running = threads
    .filter(({ pane }) => pane.agent!.busy && !pane.agent!.pending.length)
    .sort((a, b) => started(a) - started(b));
  const finished = threads
    .filter(({ pane }) => {
      const at = pane.agent!.finished_ms;
      return at !== undefined && !pane.agent!.busy && at > since;
    })
    .sort((a, b) => b.pane.agent!.finished_ms! - a.pane.agent!.finished_ms!);
  return { home, threads, running, finished };
}

function started(row: RecentThread): number {
  return row.pane.agent!.meters?.turn_started_ms ?? Number.MAX_SAFE_INTEGER;
}

/** How long a turn has run: `38s`, `4m 12s`, `1h 05m`. */
export function turnTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export function greeting(now: Date): string {
  const hour = now.getHours();
  return `Good ${hour < 5 ? "evening" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}`;
}

/** What a running thread does, as far as the daemon says: the plan's step in
 * progress, its sub-agents or helpers at work, else what it said last; with
 * the plan's progress when it has one. */
export function workLine(pane: PaneMeta): { text: string; plan: { done: number; total: number } | null } {
  const agent = pane.agent!;
  const plan = agent.plan && agent.plan.items.length ? planSummary(agent.plan) : null;
  const helpers = (agent.subagents ?? []).filter((s) => s.state === "working").length;
  const waiting = agent.waiting_for?.count ?? 0;
  const text =
    (plan?.current?.status === "in_progress" ? plan.line : "") ||
    (helpers ? `${helpers} ${helpers === 1 ? "sub-agent" : "sub-agents"} working` : "") ||
    (waiting ? `Waiting for ${waiting} ${waiting === 1 ? "helper" : "helpers"}` : "") ||
    previewText(pane, saidText(pane)) ||
    "Working";
  return { text, plan: plan ? { done: plan.done, total: plan.total } : null };
}

/** The first line of what a finished thread said last; "" when nothing. */
export function doneLine(pane: PaneMeta): string {
  const first = saidText(pane).split(/\r\n|\r|\n/).find((line) => line.trim()) ?? "";
  return previewText(pane, first);
}
