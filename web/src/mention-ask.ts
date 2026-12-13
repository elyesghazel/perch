// The sidebar's "New room" (#99): ask a thread's composer to start a mention.
// The composer may not be mounted yet, so the ask waits for it.

import type { PaneId } from "./protocol";

/** An ask nothing took within this long is dropped, so no `@` turns up later. */
const EXPIRES = 5000;

let pending: { pane: PaneId; at: number; handle?: string } | null = null;
let asked = 0;
const listeners = new Set<() => void>();

/** `handle`: the pet picked in the thread's "Add pet" menu, typed for you. */
export function askMention(pane: PaneId, now = Date.now(), handle?: string) {
  pending = { pane, at: now, handle };
  asked++;
  listeners.forEach((l) => l());
}

/** Once for the pane that was asked: the handle picked, or "" for a bare `@`;
 * null when nothing (fresh) was asked for it. */
export function takeMention(pane: PaneId, now = Date.now()): string | null {
  if (pending?.pane !== pane) return null;
  const fresh = now - pending.at < EXPIRES;
  const handle = pending.handle ?? "";
  pending = null;
  return fresh ? handle : null;
}

export const mentionAsks = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  count: () => asked,
};

/** `text` with a new line starting a mention, as the daemon reads them. */
export function withMention(text: string, handle = ""): string {
  const head = text.replace(/\s+$/, "");
  const at = handle ? `@${handle} ` : "@";
  return head ? `${head}\n${at}` : at;
}
