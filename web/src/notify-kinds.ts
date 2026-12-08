// Which rings notify and whether they make a sound (#85). The daemon keeps
// them in `[notify]` so Web Push, ntfy, the notify command and every open
// client follow the same choice.

import type { NotifyKinds } from "./protocol";

export const KIND_DEFAULTS: NotifyKinds = { finished: true, needs_you: true, failed: true, sound: true };

export const KIND_OPTIONS: { key: keyof NotifyKinds; name: string; note: string }[] = [
  { key: "needs_you", name: "Needs you", note: "a question, a permission or a bell" },
  { key: "finished", name: "Finished", note: "an agent ended its turn" },
  { key: "failed", name: "Failed", note: "a failed turn, an agent or a pane exiting with an error" },
  { key: "sound", name: "Sound", note: "custom commands must honor the sound preference themselves" },
];

/** The kinds from a `notify_status` or `notify_kinds` reply; anything
 * missing or not a boolean counts as on, as in the daemon. */
export function readKinds(value: unknown): NotifyKinds {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const kinds = { ...KIND_DEFAULTS };
  for (const key of Object.keys(kinds) as (keyof NotifyKinds)[]) {
    if (typeof raw[key] === "boolean") kinds[key] = raw[key];
  }
  return kinds;
}

/** Options for a browser notification of a ring. An older daemon sends no
 * sound flag: it then sounds as before. The tag is the service worker's, so a
 * ring that comes both ways (an open tab and Web Push) shows once. */
export function ringOptions(pane: number, body: string, sound: boolean | undefined): NotificationOptions {
  return { body, tag: `perch-pane-${pane}`, silent: sound === false };
}
