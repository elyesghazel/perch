// What Search (the palette) lists, and in which order (#320): threads, then
// commands and settings, then one row that searches all history.

import type { IconName } from "./icons.tsx";
import type { PaneMeta } from "./protocol.ts";

export interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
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
