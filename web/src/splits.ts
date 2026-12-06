// Splitting panes (#123): dragging a thread onto a pane edge, and the small
// map of a workspace's layout the overview shows.

import type { Node, PaneId } from "./protocol";

/** The drag payload of a thread row; its text is the pane id. */
export const PANE_DRAG = "application/x-perch-pane";

export type Side = "Left" | "Right" | "Up" | "Down";

/** The pane being dragged in this window. Only such a drag is taken: another
 * window's ids belong to another daemon, and a page in a preview frame must
 * not move panes. A pane also never offers itself as a place. */
export const dragged = { pane: null as PaneId | null };

/** The edge of a `width` x `height` box closest to the point (x, y) in it,
 * measured relative to the box so a wide pane still offers top and bottom. */
export function sideAt(x: number, y: number, width: number, height: number): Side {
  const fx = width > 0 ? x / width : 0.5;
  const fy = height > 0 ? y / height : 0.5;
  const edges: [Side, number][] = [
    ["Right", 1 - fx],
    ["Left", fx],
    ["Down", 1 - fy],
    ["Up", fy],
  ];
  return edges.reduce((best, edge) => (edge[1] < best[1] ? edge : best))[0];
}

/** The pane a drag carries, or null for anything else. */
export function draggedPane(text: string): PaneId | null {
  return /^[0-9]{1,10}$/.test(text) ? Number(text) : null;
}

export interface MapBox {
  pane: PaneId;
  /** Fractions of the whole layout. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where each pane of a layout sits, as fractions of its box. */
export function layoutMap(node: Node, x = 0, y = 0, w = 1, h = 1): MapBox[] {
  if ("Leaf" in node) return [{ pane: node.Leaf, x, y, w, h }];
  const { split, ratio, a, b } = node.Split;
  if (split === "Horizontal") {
    return [...layoutMap(a, x, y, w * ratio, h), ...layoutMap(b, x + w * ratio, y, w * (1 - ratio), h)];
  }
  return [...layoutMap(a, x, y, w, h * ratio), ...layoutMap(b, x, y + h * ratio, w, h * (1 - ratio))];
}
