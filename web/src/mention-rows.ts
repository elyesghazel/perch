// What the `@` menu says about each row: a pet's or thread's state and last
// words, a file's place in the folder, and the sections the rows fall into.
// Pure text and order, so the menu's component only draws it.

import { MOOD_LABEL, petMood, type PetMood } from "./pets.ts";
import { previewText, saidText } from "./preview.ts";
import type { Profile } from "./mentions.ts";
import type { PaneMeta } from "./protocol.ts";

/** The colour a state dot takes: needs you, working, done, or quiet. */
export type DotTone = "need" | "work" | "done" | "idle";

export interface Standing {
  tone: DotTone;
  /** "needs you", "working", "done", "asleep". */
  word: string;
}

/** A pet's or thread's state as the menu says it: a settled turn with a
 * finish time reads as done, anything else quiet as asleep. */
export function standing(mood: PetMood, finishedMs?: number): Standing {
  if (mood === "need") return { tone: "need", word: MOOD_LABEL.need };
  if (mood === "work" || mood === "hot") return { tone: "work", word: MOOD_LABEL[mood] };
  return finishedMs ? { tone: "done", word: "done" } : { tone: "idle", word: MOOD_LABEL.sleep };
}

/** "just now", "2 min ago", "3 h ago", "4 d ago". */
export function agoWords(ms: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - ms) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / (24 * 60))} d ago`;
}

/** The longest excerpt of a last reply the menu shows. */
export const EXCERPT = 36;

/** `text` as one short line: whitespace folded, cut with an ellipsis. */
export function excerpt(text: string, max = EXCERPT): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  return `${line.slice(0, max - 1).trimEnd()}…`;
}

/** A file's name and the up to two folders above it, `…/` ahead of a deeper
 * path. Nothing for a file at the folder's root. */
export function shortPath(path: string): { name: string; dir: string } {
  const parts = path.replace(/^\.?\/+/, "").split("/").filter(Boolean);
  const name = parts.pop() ?? path;
  if (parts.length === 0) return { name, dir: "" };
  if (parts.length <= 2) return { name, dir: parts.join("/") };
  return { name, dir: `…/${parts.slice(-2).join("/")}` };
}

/** The last segment of a folder path. */
export function folderName(path: string | null | undefined): string {
  const trimmed = (path ?? "").replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/** A pet as the menu lists it. */
export interface PetRow {
  profile: Profile;
  inThread: boolean;
  standing: Standing;
  /** "done 2 min ago", "asleep", "not in this thread yet". */
  when: string;
  /** Its last reply, cut; "" when it has said nothing. */
  last: string;
  model: string | null;
  provider: string | null;
}

/** The profiles in menu order: those already in the thread first (with what
 * their panes say), then the others. Each group keeps the order it came in. */
export function petRows(profiles: Profile[], members: PaneMeta[], now: number): PetRow[] {
  const panes = new Map<string, PaneMeta>();
  for (const pane of members) {
    const handle = pane.agent?.profile?.handle;
    if (handle && !panes.has(handle)) panes.set(handle, pane);
  }
  const rows = profiles.map((profile): PetRow => {
    const pane = panes.get(profile.handle);
    if (!pane) {
      return {
        profile,
        inThread: false,
        standing: { tone: "idle", word: "" },
        when: "not in this thread yet",
        last: "",
        model: null,
        provider: null,
      };
    }
    const mood = petMood(pane.agent);
    const finished = pane.agent?.finished_ms;
    const state = standing(mood, finished);
    const said = excerpt(previewText(pane, saidText(pane)));
    return {
      profile,
      inThread: true,
      standing: state,
      when: state.tone === "done" && finished ? `done ${agoWords(finished, now)}` : state.word,
      last: said,
      model: pane.agent?.model_name || pane.agent?.model || null,
      provider: pane.agent?.provider ?? null,
    };
  });
  return [...rows.filter((r) => r.inThread), ...rows.filter((r) => !r.inThread)];
}

export type Section = "pets" | "threads" | "files";

/** The rows' sections in menu order, each with the index of its first row
 * among `kinds` (the rows as the keyboard walks them). A row of no section
 * (the footer's "New pet") ends the list. */
export function sectionStarts(kinds: Array<Section | null>): Array<{ section: Section; at: number }> {
  const out: Array<{ section: Section; at: number }> = [];
  kinds.forEach((section, at) => {
    if (section && !out.some((s) => s.section === section)) out.push({ section, at });
  });
  return out;
}
