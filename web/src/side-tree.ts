// Which rows the sidebar's tree draws (#150): a folder lists its threads
// directly, and no row only repeats the name of the row it sits in or of the
// one thread under it.

import type { WorkspaceView } from "./model";

/** The name a workspace row would show: its own name, an unnamed worktree's
 * branch, else the label derived from its folder or thread. */
export function workspaceName(w: Pick<WorkspaceView, "ws" | "label">): string {
  return w.ws.worktree && !w.ws.name ? w.ws.worktree.branch : w.label;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether a workspace gets a row of its own above its threads.
 * `parent` is the folder heading it sits under (null where there is none,
 * as in Other and Chats); `titles` are its top-level threads as shown.
 * A row says something only when its name differs from both; a chat is its
 * thread, so a one-thread chat has no row either. */
export function workspaceRow(
  w: Pick<WorkspaceView, "ws" | "label">,
  parent: string | null,
  titles: string[],
  chat = false,
): boolean {
  const name = workspaceName(w);
  if (parent !== null && same(name, parent)) return false;
  if (titles.some((title) => same(title, name))) return false;
  if (chat && titles.length <= 1) return false;
  return true;
}
