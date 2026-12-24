// What the sidebar's Rooms section lists, the Automations selection and the
// short clock/day label, derived from the daemon's messages.

import type { ProjectView, Activity } from "./model";
import type { PaneMeta } from "./protocol";

export interface WatchSelection {
  kind: "watcher" | "schedule";
  id: number;
}

const HOUR = 3_600_000;

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "06:00" today, "Tue 06:00" within a week, else "3 Dec". */
export function when(ms: number, now: number): string {
  const at = new Date(ms);
  const clock = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (sameDay(at, new Date(now))) return clock;
  if (Math.abs(ms - now) < 6 * 24 * HOUR) return `${at.toLocaleDateString("en-GB", { weekday: "short" })} ${clock}`;
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export interface RoomRow {
  /** The thread's pane. */
  pane: PaneMeta;
  ws: number;
  members: PaneMeta[];
  activity: Activity;
}

/** Threads with profiles brought into them (#36), in the sidebar's order. */
export function roomRows(
  projects: ProjectView[],
  activityOf: (pane: PaneMeta) => Activity,
  moreUrgent: (a: Activity, b: Activity) => Activity,
): RoomRow[] {
  const all = projects.flatMap((p) => p.workspaces.flatMap((w) => w.agents.map(({ pane }) => ({ pane, ws: w.ws.id }))));
  return all.flatMap(({ pane, ws }) => {
    if (!pane.agent || pane.agent.profile) return [];
    const members = all.map((m) => m.pane).filter((m) => m.parent === pane.id && m.agent?.profile);
    if (!members.length) return [];
    const activity = members.reduce((acc, m) => moreUrgent(acc, activityOf(m)), activityOf(pane));
    return [{ pane, ws, members, activity }];
  });
}
