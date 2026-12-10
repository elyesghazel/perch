/** Phone layout sizing (102): the app box follows the visual viewport, the
 * part of the page the user sees. With the iOS keyboard open that is the
 * area above the keyboard, and iOS may pan it down the page (`offsetTop`).
 * Under a pinch zoom the visual viewport is a magnified piece of the page:
 * the app keeps its page height (minus the keyboard) and does not move, so
 * zooming still works as the user expects. */
export interface ViewportLike {
  height: number;
  offsetTop: number;
  scale: number;
}

export interface ViewportVars {
  "--vvh": string;
  "--vvt": string;
}

export function viewportVars(vv: ViewportLike): ViewportVars {
  const zoomed = vv.scale > 1.01;
  const height = Math.max(0, Math.round(vv.height * (zoomed ? vv.scale : 1)));
  const top = zoomed ? 0 : Math.max(0, Math.round(vv.offsetTop));
  return { "--vvh": `${height}px`, "--vvt": `${top}px` };
}

/** Whether the on-screen keyboard is up: the visible height (unzoomed) is
 * well under the tallest seen at this width. iOS keeps `innerHeight` when
 * the keyboard opens; other browsers shrink it, so the tallest height seen
 * is the reference. A hardware keyboard or a keyboard closed with Android's
 * back button leaves the height alone: no keyboard then (102). */
export function keyboardUp(vv: ViewportLike, tallest: number): boolean {
  const height = vv.height * (vv.scale > 1.01 ? vv.scale : 1);
  return tallest > 0 && height < tallest * 0.8;
}

/** How far the on-screen keyboard reaches up over the app, in CSS pixels,
 * while a chat's composer has it (#259). The app then keeps its full height
 * (the visible height plus this) instead of shrinking above the keyboard,
 * and only the composer rises by this much, so the transcript runs on under
 * the composer and the keyboard. The tallest height seen is the page height
 * the keyboard covers; 0 without a keyboard or under a pinch zoom. */
export function keyboardInset(vv: ViewportLike, tallest: number): number {
  if (vv.scale > 1.01 || !keyboardUp(vv, tallest)) return 0;
  return Math.max(0, Math.round(tallest - vv.height));
}

/** A thread's composer in the phone layout: the field whose keyboard lifts
 * the composer over the transcript instead of shrinking the app (#259). */
export const CHAT_FIELD_SELECTOR = '.phone .chat textarea[data-k="composer"]';

/** The fields iOS zooms in on below 16px. */
export const FIELD_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** The smallest font size a field may have on a touch screen. */
export const MIN_FIELD_PX = 16;

/** The phone layout: narrow windows, and touch screens held sideways (a
 * phone in landscape is wider than 720px but has no room for the desktop
 * layout, least of all with the keyboard up). styles.css uses the same
 * query. */
export const PHONE_QUERY = "(max-width: 720px), (pointer: coarse) and (max-height: 500px)";
