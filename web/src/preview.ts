// What a thread said last, as one line of plain text for lists and tooltips.
// An agent pane's message is its prose: Markdown marks and link targets go.
// A terminal pane that waits for you can ring with the prompt it shows, a
// command where * and _ count, so that one stays exactly as written.

import { plainText } from "./markdown.ts";
import type { PaneMeta } from "./protocol.ts";
import { visible } from "./visible.ts";

/** The text a pane's ring or last message says, or "" when it says nothing. */
export function saidText(pane: Pick<PaneMeta, "ring" | "last_message">): string {
  return pane.ring?.message || pane.last_message || "";
}

/** `said` as a preview line: plain text for an agent's prose, as written for
 * a terminal that waits for you. Invisible characters are shown. */
export function previewText(pane: Pick<PaneMeta, "agent" | "ring" | "state">, said: string): string {
  if (!said) return "";
  const asking = !pane.agent && (pane.ring?.kind === "attention" || pane.state === "needs_input");
  return visible(asking ? said : plainText(said));
}

/** The pane's own message as a preview line. */
export function panePreview(pane: Pick<PaneMeta, "agent" | "ring" | "state" | "last_message">): string {
  return previewText(pane, saidText(pane));
}
