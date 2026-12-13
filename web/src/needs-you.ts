// What needs you (#314, #318): every open request of every kind, as Overview's
// "Needs you" lists it, oldest first. Its length is the one needs-you count:
// the sidebar Overview badge, the phone Overview tab and the window title.

import { type InboxItem, ringTime } from "./model.ts";
import type { PaneMeta, PendingPermission, ProposalMeta, SecretRequestMeta, WatcherItem, WatcherMeta } from "./protocol.ts";

/** A watcher run waiting for an answer (`waitingWatcherItems`). */
export interface WatcherAsk {
  watcher: WatcherMeta;
  item: WatcherItem;
  status: "pending" | "review";
}

export type Need =
  /** One tool permission or question of an agent, the Home thread's too. */
  | { kind: "permission"; key: string; at: number; pane: PaneMeta; request: PendingPermission }
  /** An agent that wants you without a request: parked at a limit, or rang. */
  | { kind: "thread"; key: string; at: number; item: InboxItem }
  /** A terminal whose program waits on you. */
  | { kind: "terminal"; key: string; at: number; item: InboxItem }
  | { kind: "secret"; key: string; at: number; secret: SecretRequestMeta }
  | { kind: "proposal"; key: string; at: number; proposal: ProposalMeta }
  | { kind: "watcher"; key: string; at: number; ask: WatcherAsk };

export interface NeedSources {
  /** Every agent pane: their open requests, whatever state they show. */
  agents: Iterable<PaneMeta>;
  /** `inboxItems`: panes that need you and are not dismissed. */
  items: readonly InboxItem[];
  secrets: readonly SecretRequestMeta[] | null;
  proposals: readonly ProposalMeta[] | null;
  approvals: readonly WatcherAsk[];
}

export function needsYou({ agents, items, secrets, proposals, approvals }: NeedSources): Need[] {
  // A thread asking for a secret shows that card instead of a plain item (#184).
  const carded = new Set((secrets ?? []).flatMap((s) => (s.pane === undefined ? [] : [s.pane])));
  const out: Need[] = [];
  const asking = new Set<number>();
  for (const pane of agents) {
    if (carded.has(pane.id) || !pane.agent?.pending.length) continue;
    asking.add(pane.id);
    for (const request of pane.agent.pending) {
      out.push({ kind: "permission", key: `p:${pane.id}:${request.event}`, at: ringTime(pane), pane, request });
    }
  }
  for (const item of items) {
    const { pane } = item;
    if (carded.has(pane.id) || asking.has(pane.id)) continue;
    out.push({ kind: pane.agent ? "thread" : "terminal", key: `t:${pane.id}`, at: ringTime(pane), item });
  }
  for (const secret of secrets ?? []) out.push({ kind: "secret", key: `s:${secret.id}`, at: secret.created_ms, secret });
  for (const proposal of proposals ?? []) {
    out.push({ kind: "proposal", key: `r:${proposal.id}`, at: proposal.created_ms, proposal });
  }
  for (const ask of approvals) {
    out.push({ kind: "watcher", key: `w:${ask.item.id}:${ask.status}`, at: ask.item.created_ms, ask });
  }
  return out.sort((a, b) => a.at - b.at || order(a) - order(b));
}

/** Requests of one agent keep the order it asked them in. */
function order(need: Need): number {
  return need.kind === "permission" ? need.request.event : 0;
}

/** The window title: the count in front while anything needs you. */
export function windowTitle(count: number): string {
  return count ? `(${count}) perch` : "perch";
}
