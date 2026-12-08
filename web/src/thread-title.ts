// The title a thread goes by in the sidebar, its tabs and the phone header
// (#150). The daemon's title wins: a rename, else the title it generated from
// the first message. Until there is one, the first words of that message when
// this page has it, else the preset's name the daemon sends.

import type { AgentEvent, PaneMeta, SearchHit } from "./protocol";

/** The first few words of `text` on one line, with … when cut. */
export function firstWords(text: string, words = 6, max = 48): string {
  const all = text.trim().split(/\s+/).filter(Boolean);
  let out = all.slice(0, words).join(" ");
  let cut = all.length > words;
  if (out.length > max) {
    out = out.slice(0, max).replace(/\s+\S*$/, "") || out.slice(0, max);
    cut = true;
  }
  return cut ? `${out}…` : out;
}

/** The thread's first prompt, when `events` start at the thread's first
 * event (a long thread's log may start later, an older window elsewhere). */
export function firstPrompt(events: readonly AgentEvent[] | undefined): string | null {
  if (!events?.length || events[0].id !== 1) return null;
  const user = events.find((e) => e.kind === "user" && typeof e.text === "string" && e.text.trim());
  return user ? (user.text as string) : null;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether the daemon's title is the thread's own (renamed, named at spawn
 * or generated) rather than the name of what started it. */
export function hasOwnTitle(pane: PaneMeta, presets: ReadonlySet<string> = new Set()): boolean {
  const agent = pane.agent;
  if (!agent || pane.name || agent.generated_title) return true;
  const title = pane.title;
  if (!title.trim() || same(title, agent.provider) || (pane.fg && same(title, pane.fg))) return false;
  return ![...presets].some((name) => same(title, name));
}

export function threadTitle(pane: PaneMeta, prompt: string | null | undefined, presets?: ReadonlySet<string>): string {
  if (prompt?.trim() && !hasOwnTitle(pane, presets)) return firstWords(prompt);
  return pane.title;
}

/** A search hit's heading. A thread with a pane goes by its title; one that
 * has only its preset's name so far (often an archived one) or no pane any
 * more takes the title the daemon stored with it, else its label. */
export function searchHitTitle(
  hit: Pick<SearchHit, "label" | "title">,
  pane: PaneMeta | undefined,
  titleOf: (pane: PaneMeta) => string,
  presets?: ReadonlySet<string>,
): string {
  if (pane && hasOwnTitle(pane, presets)) return titleOf(pane);
  return hit.title || (pane ? titleOf(pane) : hit.label);
}
