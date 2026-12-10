// Which panes the layout shows (#238): a settled thread's pane closes in
// every window until it is opened again from Settled, and a helper's pane
// (a thread its parent started with spawn_agent) can fold into a strip.
// Folded helpers are kept per browser by thread id, so they stay folded
// across a reload; a helper that starts to need you unfolds by itself
// unless that is turned off.

import { type Activity, activity } from "./model.ts";
import type { Node, PaneId, PaneMeta } from "./protocol.ts";

/** Every leaf of a layout tree satisfies `test`. */
export function everyLeaf(node: Node, test: (pane: PaneId) => boolean): boolean {
  if ("Leaf" in node) return test(node.Leaf);
  return everyLeaf(node.Split.a, test) && everyLeaf(node.Split.b, test);
}

/** The leaves the layout draws, in order. */
export function shownLeaves(node: Node, hidden: ReadonlySet<PaneId>): PaneId[] {
  if ("Leaf" in node) return hidden.has(node.Leaf) ? [] : [node.Leaf];
  return [...shownLeaves(node.Split.a, hidden), ...shownLeaves(node.Split.b, hidden)];
}

/** Panes whose thread is settled and that this window did not open again
 * since: the layout leaves them out. */
export function settledHidden(panes: Iterable<PaneMeta>, reopened: ReadonlySet<string>): Set<PaneId> {
  const out = new Set<PaneId>();
  for (const p of panes) {
    if (p.agent?.settled && !reopened.has(p.agent.id)) out.add(p.id);
  }
  return out;
}

/** Drop threads from `reopened` that are no longer settled, so settling one
 * again closes its pane again. Returns the same set when nothing changed. */
export function pruneReopened(reopened: ReadonlySet<string>, panes: Iterable<PaneMeta>): ReadonlySet<string> {
  if (reopened.size === 0) return reopened;
  const settled = new Set<string>();
  for (const p of panes) if (p.agent?.settled) settled.add(p.agent.id);
  const kept = [...reopened].filter((id) => settled.has(id));
  return kept.length === reopened.size ? reopened : new Set(kept);
}

/** A pane's key in the folded set: its thread's id, which outlives the pane
 * id across daemon restarts. Terminals have none and never fold. */
export const foldKey = (meta: PaneMeta | undefined): string | null => (meta?.agent && meta.parent !== null ? meta.agent.id : null);

/** The helper panes `parent` started, in the order they were opened. */
export function helpersOf(parent: PaneId, panes: Iterable<PaneMeta>): PaneMeta[] {
  return [...panes].filter((p) => p.parent === parent && p.agent && !p.agent.archived).sort((a, b) => a.id - b.id);
}

/** `keys` folded (`on`) or unfolded. Returns the same set when nothing changed. */
export function setFolded(folded: ReadonlySet<string>, keys: string[], on: boolean): ReadonlySet<string> {
  if (keys.every((k) => folded.has(k) === on)) return folded;
  const next = new Set(folded);
  for (const k of keys) {
    if (on) next.add(k);
    else next.delete(k);
  }
  return next;
}

/** Unfold folded helpers that started to need you since `before` (the
 * last states seen; a pane missing there counts as a change). */
export function unfoldNeeding(
  folded: ReadonlySet<string>,
  before: ReadonlyMap<PaneId, Activity>,
  panes: Iterable<PaneMeta>,
): ReadonlySet<string> {
  const keys: string[] = [];
  for (const p of panes) {
    const key = foldKey(p);
    if (key && folded.has(key) && activity(p) === "needs" && before.get(p.id) !== "needs") keys.push(key);
  }
  return keys.length ? setFolded(folded, keys, false) : folded;
}

export interface FoldPrefs {
  folded: string[];
  /** Unfold a folded helper the moment it needs you. On by default. */
  autoExpand: boolean;
}

export const FOLD_KEY = "perch.helpers";
/** Thread ids are kept until this many; the oldest fall off. */
export const FOLD_MAX = 200;

/** Saved prefs from their stored text; anything malformed reads as the defaults. */
export function readFoldPrefs(raw: string | null): FoldPrefs {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<FoldPrefs> | null;
    const folded = Array.isArray(v?.folded) ? v.folded.filter((k): k is string => typeof k === "string" && k.length > 0 && k.length < 200) : [];
    return { folded: folded.slice(-FOLD_MAX), autoExpand: v?.autoExpand !== false };
  } catch {
    return { folded: [], autoExpand: true };
  }
}

/** The stored text of the prefs; the newest `FOLD_MAX` thread ids are kept. */
export function writeFoldPrefs(folded: Iterable<string>, autoExpand: boolean): string {
  return JSON.stringify({ folded: [...folded].slice(-FOLD_MAX), autoExpand } satisfies FoldPrefs);
}

function count(node: Node, test: (pane: PaneId) => boolean): number {
  if ("Leaf" in node) return test(node.Leaf) ? 1 : 0;
  return count(node.Split.a, test) + count(node.Split.b, test);
}

/** How much of a split's ratio each side keeps while some of its panes are
 * closed or folded: each side's share is scaled by the part of its panes
 * still open, so a parent beside three helpers, two of them folded, gets as
 * much room as the one left open. Nothing closed: 1 and 1. */
export function openWeights(a: Node, b: Node, hidden: ReadonlySet<PaneId>, folded: ReadonlySet<PaneId>): [number, number] {
  const weight = (n: Node) => {
    const all = count(n, (p) => !hidden.has(p));
    return all === 0 ? 0 : count(n, (p) => !hidden.has(p) && !folded.has(p)) / all;
  };
  return [weight(a), weight(b)];
}

/** The share of the room side `a` shows for a split `ratio`. */
export function shownShare(ratio: number, [ka, kb]: [number, number]): number {
  const wa = ratio * ka;
  const wb = (1 - ratio) * kb;
  return wa + wb > 0 ? wa / (wa + wb) : ratio;
}

/** The split ratio that shows side `a` at `share` of the room (a drag). */
export function ratioForShare(share: number, [ka, kb]: [number, number]): number {
  const d = share * kb + (1 - share) * ka;
  return d > 0 ? (share * kb) / d : share;
}
