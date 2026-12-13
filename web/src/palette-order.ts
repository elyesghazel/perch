// What Search (the palette) lists, and in which order (#320): threads, then
// commands and settings, then one row that searches all history.

import type { IconName } from "./icons.tsx";
import type { PaneMeta } from "./protocol.ts";

export interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  /** A second line under the label, for a row that leads its group. */
  note?: string;
  /** More words it is found by, never shown: "watcher" finds Describe an
   * automation. */
  keywords?: string;
  /** The keyboard shortcut that runs it here (#111). */
  keys?: string;
  icon?: IconName | "claude" | "codex" | "logo";
  /** An entry that goes to this pane: shown with its avatar. */
  pane?: PaneMeta;
  /** Moves focus somewhere new (opens a pane or a view). */
  opens?: boolean;
  run(): void;
}

/** Search's last row (#320): the History page, with what was typed. */
export interface HistoryRow {
  keys?: string;
  run(query: string): void;
}

/** Every word of the query appears in the group, label, hint or keywords. */
export function matches(item: PaletteItem, words: string[]): boolean {
  const text = `${item.group} ${item.label} ${item.hint ?? ""} ${item.note ?? ""} ${item.keywords ?? ""}`.toLowerCase();
  return words.every((w) => text.includes(w));
}

/** `>` narrows the list to commands, `@` to agents and terminals. */
export function scoped(items: PaletteItem[], query: string): PaletteItem[] {
  const prefix = query.trimStart()[0];
  const wanted =
    prefix === ">" ? items.filter((i) => !i.pane) : prefix === "@" ? items.filter((i) => i.pane) : items;
  const rest = prefix === ">" || prefix === "@" ? query.trimStart().slice(1) : query;
  const words = rest.toLowerCase().split(/\s+/).filter(Boolean);
  return wanted.filter((item) => matches(item, words));
}

/** A typed sentence that reads like a rule (a time or a trigger and an
 * action): the palette offers to draft an automation from it, on top. */
export interface DraftRow {
  /** null: not a rule; else the line saying what it understood. */
  read(query: string): string | null;
  run(query: string): void;
}

export function draftItem(query: string, row: DraftRow): PaletteItem | null {
  const text = query.trim();
  if (!text || /^[>@]/.test(text)) return null;
  const detail = row.read(text);
  if (detail === null) return null;
  return {
    id: "draft-automation",
    group: "This reads like a rule",
    icon: "pencil",
    label: "Draft an automation from this",
    note: detail,
    hint: "nothing is created yet",
    opens: true,
    run: () => row.run(text),
  };
}

/** Threads first, then commands and settings (#320); the order within each
 * stays as given. */
export function ordered(items: PaletteItem[]): PaletteItem[] {
  return [...items.filter((i) => i.pane), ...items.filter((i) => !i.pane)];
}

/** The History row for a query: "Search all history for …" once something is typed. */
export function historyItem(query: string, row: HistoryRow): PaletteItem {
  const text = query.trimStart().replace(/^[>@]/, "").trim();
  return {
    id: "search",
    group: "History",
    icon: "clock",
    label: text ? `Search all history for \u201c${text}\u201d` : "History",
    hint: "prompts, replies, tool calls",
    keys: row.keys,
    opens: true,
    run: () => row.run(text),
  };
}
