// Which panes the layout shows (#238): a settled thread's pane closes in
// every window until it is opened again from Settled, and any pane of a
// split can fold into the rail at the right edge while its thread keeps
// running; the open panes take its room. Folded
// threads are kept per browser by thread id, so they stay folded across a
// reload; a terminal folds for this page only. A folded pane that starts
// to need you unfolds by itself unless that is turned off. When the room
// runs out, panes fold on their own (`autoFold`) so none gets squeezed
// below a usable size.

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

/** Keys of panes folded for this page only: terminals, whose pane id is
 * the only name they have and means another pane after a daemon restart. */
const PAGE_KEY = "pane:";

/** A pane's key in the folded set: its thread's id, which outlives the pane
 * id across daemon restarts; a terminal's pane id. */
export const foldKey = (meta: PaneMeta | undefined): string | null =>
  meta ? (meta.agent ? meta.agent.id : `${PAGE_KEY}${meta.id}`) : null;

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
  /** Unfold a folded pane the moment it needs you. On by default. */
  autoExpand: boolean;
}

export const FOLD_KEY = "perch.helpers";
/** Thread ids are kept until this many; the oldest fall off. */
export const FOLD_MAX = 200;

/** Saved prefs from their stored text; anything malformed reads as the defaults. */
export function readFoldPrefs(raw: string | null): FoldPrefs {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<FoldPrefs> | null;
    const folded = Array.isArray(v?.folded) ? v.folded.filter((k): k is string => typeof k === "string" && k.length > 0 && k.length < 200 && !k.startsWith(PAGE_KEY)) : [];
    return { folded: folded.slice(-FOLD_MAX), autoExpand: v?.autoExpand !== false };
  } catch {
    return { folded: [], autoExpand: true };
  }
}

/** The stored text of the prefs; the newest `FOLD_MAX` thread ids are kept,
 * terminals are not. */
export function writeFoldPrefs(folded: Iterable<string>, autoExpand: boolean): string {
  const threads = [...folded].filter((k) => !k.startsWith(PAGE_KEY));
  return JSON.stringify({ folded: threads.slice(-FOLD_MAX), autoExpand } satisfies FoldPrefs);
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

/** The direction of the split a pane sits in: upright beside its
 * neighbour, flat below it. */
export type Lie = "upright" | "flat";

/** The smallest a pane gets, in rem: its head, a few lines of the thread
 * and the composer still fit, and cards wrap their buttons inside. */
export const PANE_MIN = { w: 20, h: 14 } as const;
/** The rail the folded panes collect in, in rem (`.k-rail`). */
export const RAIL = { w: 2.75 } as const;

export interface Room {
  w: number;
  h: number;
}

/** The room `node` needs at least, in rem: open panes `PANE_MIN`; closed
 * and folded ones nothing (folded ones sit in the rail). */
export function needs(node: Node, hidden: ReadonlySet<PaneId>, folded: ReadonlySet<PaneId> = new Set()): Room {
  if ("Leaf" in node) return hidden.has(node.Leaf) || folded.has(node.Leaf) ? { w: 0, h: 0 } : { ...PANE_MIN };
  const { split, a, b } = node.Split;
  const [na, nb] = [needs(a, hidden, folded), needs(b, hidden, folded)];
  return split === "Horizontal" ? { w: na.w + nb.w, h: Math.max(na.h, nb.h) } : { w: Math.max(na.w, nb.w), h: na.h + nb.h };
}

/** The folded panes the rail shows, in layout order. */
export function railPanes(root: Node, hidden: ReadonlySet<PaneId>, folded: ReadonlySet<PaneId>): PaneId[] {
  return shownLeaves(root, hidden).filter((p) => folded.has(p));
}

/** What a rail item says to a screen reader and in its tooltip: the full
 * title, the state and the last line. */
export function railLabel(title: string, state: string, detail?: string | null): string {
  const line = detail?.trim().replace(/[.!?…]+$/, "");
  return `${title}, ${state}${line ? `: ${line}` : ""}. Expand`;
}

/** The panes to fold on their own so the layout fits `room` (rem): helpers
 * first, the oldest first, then the other panes, never `keep` (the focused
 * pane) and never the last one open. Panes folded already stay folded;
 * nothing folds when the layout fits. */
export function autoFold(
  root: Node,
  room: Room,
  hidden: ReadonlySet<PaneId>,
  folded: ReadonlySet<PaneId>,
  panes: ReadonlyMap<PaneId, PaneMeta>,
  keep: PaneId | null,
): Set<PaneId> {
  const out = new Set<PaneId>();
  const all = new Set(folded);
  // The rail takes its width as soon as one shown pane is folded.
  const fits = () => {
    const need = needs(root, hidden, all);
    const rail = shownLeaves(root, hidden).some((p) => all.has(p)) ? RAIL.w : 0;
    return need.w + rail <= room.w + 0.01 && need.h <= room.h + 0.01;
  };
  if (fits()) return out;
  const open = shownLeaves(root, hidden).filter((p) => !folded.has(p));
  const helper = (p: PaneId) => (panes.get(p)?.parent ?? null) !== null;
  const order = open.filter((p) => p !== keep).sort((x, y) => Number(helper(y)) - Number(helper(x)) || x - y);
  for (const pane of order) {
    if (open.length - out.size <= 1) break;
    out.add(pane);
    all.add(pane);
    if (fits()) break;
  }
  return out;
}

/** The panes the layout folds: the user's and the ones folded for room, but
 * never all of them; then `keep`, or else the first, stays open. */
export function foldedShown(root: Node, hidden: ReadonlySet<PaneId>, folded: ReadonlySet<PaneId>, keep: PaneId | null): ReadonlySet<PaneId> {
  const shown = shownLeaves(root, hidden);
  if (shown.length === 0 || shown.some((p) => !folded.has(p))) return folded;
  const open = keep !== null && shown.includes(keep) ? keep : shown[0];
  const out = new Set(folded);
  out.delete(open);
  return out;
}
