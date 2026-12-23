// Pets: profiles drawn as small birds. Which bird a pet is, what state it
// shows, which pets a thread has, the templates a new pet starts from, and the
// one-sentence shortcut for making one. Names, roles and replies are the
// user's or the agents' own words: text only.

import { BIRD_KINDS, type BirdKind, type PetMood } from "./birds.ts";
import type { Profile } from "./mentions.ts";
import type { ProfileForm } from "./profiles.ts";

export { BIRD_KINDS, type BirdKind, type PetMood };

/** Word starts that pick a bird by role, as the daemon reads them. */
const BIRD_WORDS: [BirdKind, string[]][] = [
  ["owl", ["review"]],
  ["woodpecker", ["test", "qa"]],
  ["magpie", ["secur", "audit", "secret"]],
  ["parrot", ["doc", "writ", "readme", "changelog"]],
  ["crow", ["research", "search", "explor", "investig"]],
  ["hummingbird", ["quick", "fast", "small", "chore", "triage"]],
];

export function knownBird(name: unknown): BirdKind | null {
  return typeof name === "string" && (BIRD_KINDS as readonly string[]).includes(name) ? (name as BirdKind) : null;
}

/** The bird a word in `text` picks, or null. */
export function birdByWords(text: string): BirdKind | null {
  for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]/u)) {
    for (const [bird, starts] of BIRD_WORDS) if (starts.some((s) => word.startsWith(s))) return bird;
  }
  return null;
}

/** FNV-1a over the handle's bytes, as the daemon hashes it. */
function fnv(text: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash;
}

/** The bird that draws a pet: the one it names, else one its role, name or
 * handle picks, else one by a hash of the handle. The daemon sends the bird
 * it picked; this is the same choice for a daemon that does not. */
export function birdOf(p: { handle: string; name: string; role?: string | null; bird?: string | null }): BirdKind {
  const own = knownBird(p.bird);
  if (own) return own;
  for (const text of [p.role, p.name, p.handle]) {
    const bird = text ? birdByWords(text) : null;
    if (bird) return bird;
  }
  return BIRD_KINDS[fnv(p.handle) % BIRD_KINDS.length]!;
}

/** What each bird is for when a pet starts from it. */
export const BIRD_ROLES: Record<BirdKind, string> = {
  owl: "Reviewer",
  woodpecker: "Tester",
  magpie: "Security",
  parrot: "Docs",
  crow: "Research",
  hummingbird: "Quick jobs",
  sparrow: "Helper",
  robin: "Helper",
  pigeon: "Helper",
};

/** Read-only tools: a pet with these looks and reads, and changes nothing. */
export const READ_ONLY_TOOLS = ["Read", "Grep", "Glob"];

export type May = "read" | "ask" | "pick";

/** How far a pet's tools reach: read only, anything (asking first, as every
 * agent does), or a list of its own. */
export function mayOf(tools: string[] | undefined | null): May {
  if (!tools) return "ask";
  const set = new Set(tools);
  return set.size === READ_ONLY_TOOLS.length && READ_ONLY_TOOLS.every((t) => set.has(t)) ? "read" : "pick";
}

export function mayLabel(tools: string[] | undefined | null): string {
  const may = mayOf(tools);
  if (may === "read") return "Reads only";
  if (may === "ask") return "Asks before changes";
  return tools!.length ? `Only ${tools!.join(", ")}` : "No tools";
}

interface Template {
  name: string;
  handle: string;
  instructions: string;
  tools?: string[];
}

const TEMPLATES: Record<BirdKind, Template> = {
  owl: {
    name: "Reviewer",
    handle: "reviewer",
    instructions:
      "You review changes. Read the diff and the code around it, then list real problems first: bugs, missing cases, unclear names. Keep it short and say what you checked.",
    tools: READ_ONLY_TOOLS,
  },
  woodpecker: {
    name: "Tester",
    handle: "tester",
    instructions:
      "You test changes. Find the tests that cover the code, run them, add the missing ones and report what passed, what failed and why.",
  },
  magpie: {
    name: "Security",
    handle: "security",
    instructions:
      "You look for security problems: untrusted input, secrets in code or logs, paths and commands built from user text, missing checks. Rank what you find by how bad it is.",
    tools: READ_ONLY_TOOLS,
  },
  parrot: {
    name: "Docs",
    handle: "docs",
    instructions:
      "You write and fix documentation: READMEs, comments, changelogs and help text. Plain words, short sentences, examples that run.",
  },
  crow: {
    name: "Research",
    handle: "research",
    instructions:
      "You find things out. Search the code and its history, read what is there and answer with the facts and where they are, not guesses.",
    tools: READ_ONLY_TOOLS,
  },
  hummingbird: {
    name: "Quick",
    handle: "quick",
    instructions: "You do small, clear jobs fast: a rename, a typo, a one-line fix. Do the job, then say in one line what changed.",
  },
  sparrow: { name: "Sparrow", handle: "sparrow", instructions: "You help with whatever the thread needs. Keep answers short." },
  robin: { name: "Robin", handle: "robin", instructions: "You help with whatever the thread needs. Keep answers short." },
  pigeon: { name: "Pigeon", handle: "pigeon", instructions: "You help with whatever the thread needs. Keep answers short." },
};

/** The form a new pet of `bird` starts with; `taken` handles get a number. */
export function templateForm(bird: BirdKind, taken: Iterable<string> = []): ProfileForm & { bird: BirdKind; role: string } {
  const t = TEMPLATES[bird];
  return {
    handle: freeHandle(t.handle, taken),
    name: t.name,
    avatar: "",
    provider: "claude",
    model: "",
    instructions: t.instructions,
    limit: !!t.tools,
    tools: t.tools?.join(", ") ?? "",
    memory: "",
    role: BIRD_ROLES[bird],
    bird,
  };
}

export function freeHandle(handle: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(handle)) return handle;
  for (let n = 2; ; n++) if (!used.has(`${handle}-${n}`)) return `${handle}-${n}`;
}

/** Model names the one-sentence form recognises, and what it writes. */
const SENTENCE_MODELS: [RegExp, string][] = [
  [/\bopus\b/i, "opus"],
  [/\bsonnet\b/i, "sonnet"],
  [/\bhaiku\b/i, "haiku"],
];

export interface SentencePet {
  bird: BirdKind;
  role: string;
  model: string;
  readOnly: boolean;
}

/** A pet from one sentence ("an owl that reviews PRs on opus, read only"):
 * the bird named or the one a role word picks, a model name, and whether it
 * may only read. Nothing more is guessed; null when no bird or role is in it. */
export function petFromSentence(text: string): SentencePet | null {
  const lower = text.toLowerCase();
  const named = BIRD_KINDS.find((b) => new RegExp(`\\b${b}s?\\b`).test(lower));
  const byRole = birdByWords(lower);
  const bird = named ?? byRole;
  if (!bird) return null;
  const model = SENTENCE_MODELS.find(([re]) => re.test(text))?.[1] ?? "";
  const readOnly = /\bread[- ]?only\b|\bonly reads?\b|\bjust reads?\b/i.test(text);
  return { bird, role: BIRD_ROLES[byRole ?? bird], model, readOnly };
}

/** The pane's state as its bird shows it: asleep with nothing to do, working
 * while a turn runs, needing you while it waits on a question, hot while it
 * is stopped at a usage limit, nearly out of context or has work queued. */
export function petMood(
  agent:
    | {
        running: boolean;
        busy: boolean;
        pending: unknown[];
        limit?: unknown;
        queue?: unknown[];
        continue_at?: number;
        meters?: { context_tokens?: number; context_window?: number };
      }
    | null
    | undefined,
): PetMood {
  if (!agent || !agent.running) return "sleep";
  if (agent.pending.length) return "need";
  if (agent.limit) return "hot";
  const m = agent.meters;
  const full = m?.context_tokens && m.context_window ? (100 * m.context_tokens) / m.context_window : 0;
  if (agent.busy && (full >= (agent.continue_at ?? 80) || (agent.queue?.length ?? 0) > 0)) return "hot";
  return agent.busy ? "work" : "sleep";
}

export const MOOD_LABEL: Record<PetMood, string> = {
  sleep: "asleep",
  work: "working",
  need: "needs you",
  hot: "busy",
};

/** A pet as the client knows it. */
export interface Pet extends Profile {
  role?: string | null;
  bird: BirdKind;
  /** Set when it has its own picture; changes with the picture. */
  picture?: string | null;
}

export function petOf(p: Profile & { role?: string | null; bird?: string | null; picture?: string | null }): Pet {
  return { ...p, bird: birdOf(p), role: p.role ?? null, picture: p.picture ?? null };
}

/** A pet in a thread: its pane, and its state there. */
export interface ThreadPet {
  pet: Pet;
  pane: number;
  mood: PetMood;
}

type PaneLike = {
  id: number;
  parent?: number | null;
  exited?: number | null;
  agent?: (Parameters<typeof petMood>[0] & { profile?: (Profile & { role?: string | null; bird?: string | null; picture?: string | null }) | null }) | null;
};

/** The pets brought into `thread`, oldest first: the profile sessions it
 * opened, each once. */
export function threadPets(panes: Iterable<PaneLike>, thread: number): ThreadPet[] {
  const seen = new Set<string>();
  const out: ThreadPet[] = [];
  for (const pane of [...panes].sort((a, b) => a.id - b.id)) {
    const profile = pane.agent?.profile;
    if (pane.parent !== thread || !profile || seen.has(profile.handle)) continue;
    seen.add(profile.handle);
    out.push({ pet: petOf(profile), pane: pane.id, mood: petMood(pane.agent) });
  }
  return out;
}

/** The pets of a thread that wait on the user. */
export function petsNeeding(list: ThreadPet[]): ThreadPet[] {
  return list.filter((p) => p.mood === "need");
}

/** The pets the "Add pet" picker offers for a thread: the ones not in it yet,
 * in the list's order, those whose name or handle fits `query` only. */
export function pickerPets(pets: Pet[], inThread: Iterable<string>, query = ""): Pet[] {
  const there = new Set(inThread);
  const q = query.trim().toLowerCase().replace(/^@/, "");
  return pets.filter((p) => !there.has(p.handle) && (!q || p.handle.includes(q) || p.name.toLowerCase().includes(q)));
}

/** The line a thread shows when one pet hands over to another. */
/** `joined`: the hand-over brought `to` into the thread. */
export function handoffLine(from: { name: string } | null, to: { name: string }, left: number, joined = false): string {
  const asked = joined ? `brought in ${to.name}.` : `asked ${to.name}.`;
  const who = from ? `${from.name} ${asked}` : joined ? `${to.name} was brought in.` : `${to.name} was asked.`;
  if (left <= 0) return `${who} Last turn, then it waits for you.`;
  return `${who} ${left} ${left === 1 ? "turn" : "turns"} left, then it waits for you.`;
}
