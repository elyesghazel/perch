// What the Home screen shows (#258): threads it watches, what runs now,
// what waits on you and what finished overnight.

import type { ProjectView } from "./model.ts";
import type { PendingPermission } from "./protocol.ts";
import { type RecentThread, recentThreads } from "./home-recent.ts";

export interface HomeBrief {
  /** The Home thread itself, once there is one. */
  home: RecentThread | null;
  /** Every thread Home watches: not Home, not archived, no helper. */
  threads: RecentThread[];
  /** Working with nothing waiting on you, longest-running first. */
  running: RecentThread[];
  /** Every open request, the oldest first. */
  pending: { row: RecentThread; request: PendingPermission }[];
  /** Turns that ended in the last night (18:00 to 08:00), newest first. */
  finished: RecentThread[];
}

/** The night before `now`: from 18:00 the evening before to 08:00. In the
 * evening, the night that has just started. */
export function nightOf(now: Date): [number, number] {
  const start = new Date(now);
  if (now.getHours() < 18) start.setDate(start.getDate() - 1);
  start.setHours(18, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  end.setHours(8, 0, 0, 0);
  return [+start, +end];
}

export function homeBrief(projects: readonly ProjectView[], now: Date): HomeBrief {
  const all = recentThreads(projects);
  const home = all.find(({ pane }) => pane.agent?.home) ?? null;
  const threads = all.filter(({ pane }) => !pane.agent?.home && !pane.agent?.archived && !pane.parent);
  const running = threads
    .filter(({ pane }) => pane.agent!.busy && !pane.agent!.pending.length)
    .sort((a, b) => started(a) - started(b));
  const pending = threads
    .flatMap((row) => row.pane.agent!.pending.map((request) => ({ row, request })))
    .sort((a, b) => a.request.event - b.request.event);
  const [from, to] = nightOf(now);
  const finished = threads
    .filter(({ pane }) => {
      const at = pane.agent!.finished_ms;
      return at !== undefined && !pane.agent!.busy && at >= from && at < to;
    })
    .sort((a, b) => b.pane.agent!.finished_ms! - a.pane.agent!.finished_ms!);
  return { home, threads, running, pending, finished };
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
