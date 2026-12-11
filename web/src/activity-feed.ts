// Home's "Activity today" fold (#162, #315), from what the app already has: the
// daemon's rings (the notifications, with their time) and the state changes
// this window sees. Nothing is asked of the daemon, so after a reload the
// list starts again from the rings still up.

import { useMemo, useRef } from "react";
import type { Activity } from "./model.ts";
import type { PaneId, PaneMeta, PendingPermission } from "./protocol.ts";

export type FeedKind = "finished" | "needs" | "command" | "edit" | "question" | "permission" | "failed" | "parked";

export interface FeedEvent {
  key: string;
  pane: PaneId;
  kind: FeedKind;
  /** Unix ms. */
  at: number;
}

export interface FeedState {
  /** Each pane's state when last seen; null before the first state. */
  seen: Map<PaneId, Activity> | null;
  events: FeedEvent[];
}

export const FEED_MAX = 30;

export const feedLabel: Record<FeedKind, string> = {
  finished: "Finished",
  needs: "Needs you",
  command: "Asks to run a command",
  edit: "Asks to change a file",
  question: "Asks a question",
  permission: "Asks for permission",
  failed: "Failed",
  parked: "Paused at the usage limit",
};

const COMMAND_TOOLS = new Set(["Bash", "exec_command", "shell", "local_shell", "execute"]);
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "apply_patch", "edit"]);

/** What an agent that waits for you asks, by its oldest open request. */
export function askKind(pending: PendingPermission | undefined): FeedKind {
  if (!pending) return "needs";
  if (pending.questions?.length) return "question";
  if (COMMAND_TOOLS.has(pending.tool_name)) return "command";
  if (EDIT_TOOLS.has(pending.tool_name)) return "edit";
  return "permission";
}

function ringMs(pane: PaneMeta): number {
  const at = pane.ring?.at;
  return at ? at.secs_since_epoch * 1000 + Math.floor(at.nanos_since_epoch / 1e6) : 0;
}

/** One step: the events the new state adds to `prev`, newest first. `now`
 * stamps a change that has no time of its own (Unix ms). */
export function feedStep(prev: FeedState, panes: PaneMeta[], state: (pane: PaneMeta) => Activity, now: number): FeedState {
  const seen = new Map<PaneId, Activity>();
  const keys = new Set(prev.events.map((e) => e.key));
  const added: FeedEvent[] = [];
  const add = (pane: PaneId, kind: FeedKind, at: number, key: string) => {
    if (keys.has(key)) return;
    keys.add(key);
    added.push({ key, pane, kind, at });
  };
  for (const pane of panes) {
    if (pane.agent?.archived) continue;
    const current = state(pane);
    seen.set(pane.id, current);
    const before = prev.seen?.get(pane.id);
    // A ring is a notification with its own time: listed once, also the
    // ones already up when this window connected.
    const ringAt = ringMs(pane);
    if (pane.ring && ringAt) {
      const kind = pane.ring.kind === "done" ? "finished" : askKind(pane.agent?.pending[0]);
      add(pane.id, kind, ringAt, `${pane.id}:ring:${ringAt}`);
    }
    // A change seen live that no ring stands for.
    if (prev.seen === null || before === undefined || before === current) continue;
    if (current === "exited" && pane.exited !== null && pane.exited !== 0) add(pane.id, "failed", now, `${pane.id}:failed:${now}`);
    else if (current === "parked") add(pane.id, "parked", now, `${pane.id}:parked:${pane.agent?.limit?.event ?? now}`);
    else if (current === "done" && pane.ring?.kind !== "done") add(pane.id, "finished", now, `${pane.id}:done:${now}`);
    else if (current === "needs" && pane.ring?.kind !== "attention") add(pane.id, askKind(pane.agent?.pending[0]), now, `${pane.id}:needs:${now}`);
  }
  if (!added.length) return { seen, events: prev.events };
  const events = [...added, ...prev.events].sort((a, b) => b.at - a.at).slice(0, FEED_MAX);
  return { seen, events };
}

/** The feed for the panes this window knows, kept across view changes. */
export function useActivityFeed(panes: Map<PaneId, PaneMeta>, state: (pane: PaneMeta) => Activity): FeedEvent[] {
  const feed = useRef<FeedState>({ seen: null, events: [] });
  return useMemo(() => {
    feed.current = feedStep(feed.current, [...panes.values()], state, Date.now());
    return feed.current.events;
    // `state` is a plain function of the pane: only new panes change the feed.
  }, [panes]);
}

/** The events since local midnight of `now` (Unix ms), newest first. */
export function todayEvents(events: readonly FeedEvent[], now: number): FeedEvent[] {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  return events.filter((e) => e.at >= +midnight);
}
