// Whether a thread's log follows its end: it does while the reader is there,
// and only the reader moving up lets go.

export interface LogScroll {
  top: number;
  /** The height that shows. */
  view: number;
  /** The height of everything in the log. */
  content: number;
}

/** This close to the end counts as being there. */
const SLACK = 40;

/** After a scroll event: still following? Content that grew before the event
 * arrived leaves the reader where they were put, further from the end without
 * having moved up, so that keeps following. A log that is not shown (no
 * height) says nothing. */
export function follows(was: boolean, lastTop: number, now: LogScroll): boolean {
  if (now.view <= 0) return was;
  if (now.content - now.top - now.view < SLACK) return true;
  return was && now.top >= lastTop;
}

/** The button back to the end says so when something waits down there. */
export function jumpLabel(waiting: number): string {
  return waiting > 0 ? "Needs you: jump to latest" : "Jump to latest";
}
