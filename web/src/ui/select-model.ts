// The parts of the kit Select that need no DOM: which option a key moves to,
// which one a typed prefix names, and where the list opens.

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** The label of the optgroup it sits in. */
  group?: string;
}

const free = (o: SelectOption | undefined) => !!o && !o.disabled;

/** The enabled option an arrow, Home, End, PageUp or PageDown key moves to
 *  from `from` (-1 for none); stays put at either end, and is -1 when no
 *  option can be chosen. */
export function moveOption(options: readonly SelectOption[], from: number, key: string): number {
  const last = options.length - 1;
  const enabled = options.flatMap((o, i) => (free(o) ? [i] : []));
  if (!enabled.length) return -1;
  switch (key) {
    case "Home":
      return enabled[0];
    case "End":
      return enabled[enabled.length - 1];
    case "ArrowDown":
    case "PageDown": {
      const step = key === "PageDown" ? 10 : 1;
      const to = enabled.filter((i) => i > from);
      return to.length ? to[Math.min(step, to.length) - 1] : from >= 0 && free(options[Math.min(from, last)]) ? from : enabled[enabled.length - 1];
    }
    case "ArrowUp":
    case "PageUp": {
      const step = key === "PageUp" ? 10 : 1;
      const to = enabled.filter((i) => i < from).reverse();
      return to.length ? to[Math.min(step, to.length) - 1] : from >= 0 && free(options[from]) ? from : enabled[0];
    }
    default:
      return from;
  }
}

/** The option a typed `buffer` names: the first enabled label that starts
 *  with it, searching from just after `from` so that pressing the same letter
 *  again steps through the matches. -1 when nothing matches. */
export function typeAhead(options: readonly SelectOption[], buffer: string, from: number): number {
  const q = buffer.toLowerCase();
  if (!q) return -1;
  const repeat = q.length > 1 && [...q].every((c) => c === q[0]);
  const needle = repeat ? q[0] : q;
  // A repeated letter moves on from the current option; a growing prefix may stay on it.
  const start = q.length === 1 || repeat ? from + 1 : Math.max(from, 0);
  const n = options.length;
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    if (free(options[i]) && options[i].label.toLowerCase().startsWith(needle)) return i;
  }
  return -1;
}

export interface Box { top: number; left: number; width: number; height: number }

export interface ListPlace {
  top: number;
  left: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
  /** Opened above the anchor because there was more room there. */
  above: boolean;
}

/** Where a list of `content` size opens for an `anchor` inside a `viewport`: below
 *  the anchor, or above when it does not fit below and there is more room above;
 *  its height is capped to the room, and it never leaves the viewport sideways. */
export function placeList(anchor: Box, viewport: { width: number; height: number }, content: { width: number; height: number }, gap = 4, margin = 8): ListPlace {
  const below = viewport.height - (anchor.top + anchor.height) - gap - margin;
  const above = anchor.top - gap - margin;
  const flip = content.height > below && above > below;
  const room = Math.max(flip ? above : below, 0);
  const height = Math.min(content.height, room);
  const maxWidth = Math.max(viewport.width - 2 * margin, 0);
  const width = Math.min(Math.max(content.width, anchor.width), maxWidth);
  const left = Math.min(Math.max(anchor.left, margin), Math.max(viewport.width - margin - width, margin));
  return {
    top: flip ? anchor.top - gap - height : anchor.top + anchor.height + gap,
    left,
    minWidth: Math.min(anchor.width, maxWidth),
    maxWidth,
    maxHeight: room,
    above: flip,
  };
}

/** Whether a scroll event closes the open list (it is anchored to the
 *  trigger): not one inside the list, not one elsewhere that leaves the
 *  trigger where it was (a zero-distance scroll, or a scroll of something
 *  the trigger is not in), only one that moved the trigger. */
export function shouldCloseOnScroll(
  target: { contains(node: unknown): boolean } | null,
  list: { contains(node: unknown): boolean } | null,
  opened: { top: number; left: number } | null,
  now: { top: number; left: number } | undefined,
): boolean {
  if (!target || list?.contains(target)) return false;
  if (!opened || !now) return true;
  return Math.abs(now.top - opened.top) > 0.5 || Math.abs(now.left - opened.left) > 0.5;
}

/** The size a list would have without a height cap. The cap is put back
 *  right away: React does not rewrite a style that did not change in its
 *  own render, so a "none" left behind would stay and the list would grow
 *  past the viewport. */
export function measureNatural(el: {
  style: { maxHeight: string };
  scrollWidth: number;
  scrollHeight: number;
}): { width: number; height: number } {
  const cap = el.style.maxHeight;
  el.style.maxHeight = "none";
  const natural = { width: el.scrollWidth, height: el.scrollHeight };
  el.style.maxHeight = cap;
  return natural;
}
