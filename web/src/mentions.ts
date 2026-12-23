// @mentions in the composer (#36): which known profiles a message names, and
// the name being typed at the caret.

import { petMood, type PetMood } from "./pets.ts";

export interface Profile {
  handle: string;
  name: string;
  avatar?: string | null;
  /** What it is for, in a few words (pets). */
  role?: string | null;
  /** The bird that draws it, as the daemon picked it. */
  bird?: string | null;
  /** Set when it has its own picture; changes with the picture. */
  picture?: string | null;
  /** The provider it runs on ("claude", "codex"); absent from an older daemon. */
  provider?: string | null;
}

/** Most profiles one message names (the daemon's limit). */
export const MAX_ADDRESSED = 4;

/** The known profiles `text` addresses, in order, each once: a line that
 * starts with `@name`, as the daemon reads agents' replies. A name further
 * into a line ("don't ask @ada yet"), an address or an unknown name is text,
 * and the message goes to the thread's own agent. */
export function mentionedHandles(text: string, profiles: Profile[]): string[] {
  const known = new Set(profiles.map((p) => p.handle));
  const found = new Set<string>();
  for (const match of text.matchAll(/^[ \t]*@([a-z][a-z0-9-]*)(?=$|[\s,:])/gm)) {
    if (known.has(match[1]!)) found.add(match[1]!);
  }
  return [...found];
}

/** A profile file the daemon refuses to load, and why. */
export interface BrokenProfile {
  handle: string;
  error: string;
}

/** Where a composer message goes: to the profiles it names, nowhere (it
 * names one the daemon cannot load, which must not quietly reach the
 * thread's own agent instead), or to the thread. */
export type Route = { to: "room"; handles: string[] } | { to: "refused"; error: string } | { to: "thread" };

export function routeMessage(text: string, known: { profiles: Profile[]; broken: BrokenProfile[] }): Route {
  const handles = mentionedHandles(text, known.profiles);
  if (handles.length) return { to: "room", handles };
  const broken = mentionedHandles(text, known.broken.map((b) => ({ handle: b.handle, name: b.handle })))[0];
  const why = known.broken.find((b) => b.handle === broken);
  if (why) return { to: "refused", error: `@${why.handle} can't be asked: ${why.error}` };
  return { to: "thread" };
}

/** Another agent at work or open, which a message can point the thread's agent
 * at. Only its pane number goes into the text: titles are agents' own words. */
export interface Running {
  pane: number;
  title: string;
  /** What the menu says beside the title: its state, model and provider. */
  mood?: PetMood;
  finishedMs?: number;
  model?: string;
  provider?: string;
}

/** The open agent threads other than `pane`: no profile sessions (those have
 * their handle), nothing settled or archived. */
export function runningAgents(
  panes: Iterable<{
    id: number;
    title: string;
    name: string | null;
    exited: number | null;
    agent?: {
      profile?: unknown;
      settled?: boolean;
      archived?: boolean;
      running: boolean;
      busy?: boolean;
      pending?: unknown[];
      generated_title?: string;
      finished_ms?: number;
      model?: string;
      model_name?: string;
      provider?: string;
    } | null;
  }>,
  pane: number,
): Running[] {
  return [...panes]
    .filter((p) => p.id !== pane && p.exited === null && p.agent?.running)
    .filter((p) => !p.agent!.profile && !p.agent!.settled && !p.agent!.archived)
    .map((p) => {
      const agent = p.agent!;
      const out: Running = {
        pane: p.id,
        title: p.name || agent.generated_title || p.title,
        mood: petMood({ ...agent, busy: !!agent.busy, pending: agent.pending ?? [] }),
      };
      if (agent.finished_ms) out.finishedMs = agent.finished_ms;
      const model = agent.model_name || agent.model;
      if (model) out.model = model;
      if (agent.provider) out.provider = agent.provider;
      return out;
    });
}

/** The running agents that fit what was typed: by title or pane number. */
export function agentSuggestions(agents: Running[], query: string): Running[] {
  return agents
    .filter((a) => String(a.pane) === query || a.title.toLowerCase().includes(query))
    .slice(0, 4);
}

/** `text` with the word at `start`..`caret` replaced by a pointer to a pane. */
export function pointAt(text: string, start: number, caret: number, pane: number): { text: string; caret: number } {
  const rest = text.slice(caret).replace(/^[a-z0-9-]*/, "");
  const head = `${text.slice(0, start)}perch pane ${pane} `;
  return { text: head + rest.replace(/^ /, ""), caret: head.length };
}

/** `text` without the word at `start`..`caret`. */
export function without(text: string, start: number, caret: number): { text: string; caret: number } {
  const rest = text.slice(caret).replace(/^[a-z0-9-]*/, "");
  return { text: text.slice(0, start) + rest, caret: start };
}

/** The `@name` being typed right before the caret, or null. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const match = /(?:^|[\s(])@([a-z0-9-]*)$/.exec(text.slice(0, caret));
  return match ? { start: caret - match[1]!.length - 1, query: match[1]! } : null;
}

/** The profiles that fit what was typed, handle matches first. */
export function suggestions(profiles: Profile[], query: string): Profile[] {
  const starts = profiles.filter((p) => p.handle.startsWith(query));
  const named = profiles.filter((p) => !starts.includes(p) && p.name.toLowerCase().startsWith(query));
  return [...starts, ...named].slice(0, 6);
}

/** `text` with the name at `start`..`caret` completed, and where the caret goes. */
export function complete(text: string, start: number, caret: number, handle: string): { text: string; caret: number } {
  const rest = text.slice(caret).replace(/^[a-z0-9-]*/, "");
  const head = `${text.slice(0, start)}@${handle} `;
  return { text: head + rest.replace(/^ /, ""), caret: head.length };
}

/** The `profiles` reply, keeping only well-formed entries. */
export function profilesOf(value: unknown): Profile[] {
  const list = (value as { profiles?: unknown } | null)?.profiles;
  return Array.isArray(list) ? list.flatMap((p) => profileOf(p) ?? []) : [];
}

/** The `broken` part of the `profiles` reply. */
export function brokenOf(value: unknown): BrokenProfile[] {
  const list = (value as { broken?: unknown } | null)?.broken;
  if (!Array.isArray(list)) return [];
  return list.flatMap((b) => {
    const { handle, error } = (b ?? {}) as { handle?: unknown; error?: unknown };
    return typeof handle === "string" && typeof error === "string" ? [{ handle, error }] : [];
  });
}

export function profileOf(value: unknown): Profile | null {
  const p = value as Partial<Record<keyof Profile, unknown>> | null;
  if (typeof p?.handle !== "string" || typeof p.name !== "string") return null;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    handle: p.handle,
    name: p.name,
    avatar: text(p.avatar),
    role: text(p.role),
    bird: text(p.bird),
    picture: text(p.picture),
    provider: text(p.provider),
  };
}
