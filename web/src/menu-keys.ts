// Single-key accelerators for right-click menus (#172). One table, so a letter
// means the same thing in every menu; destructive entries take Delete, never a
// stray letter.

import { type KeyEventLike, eventKey } from "./keymap.ts";

/** Entry label to key: a lower-case letter, or "delete". */
export const MENU_KEYS: Readonly<Record<string, string>> = {
  // threads and attachments
  "Open": "o",
  "Open in new pane": "n",
  "Open in browser": "b",
  "Rename": "r",
  "Settle thread": "s",
  "Unsettle thread": "s",
  "Restore thread": "a",
  "Archive thread": "a",
  "Pin thread": "p",
  "Unpin thread": "p",
  "Change mode": "m",
  "Watch a pull request": "w",
  "Copy reply": "c",
  "Fork": "f",
  "Download": "d",
  "Copy link": "l",
  // workspaces
  "New agent here": "n",
  "New terminal": "t",
  "Open diff": "d",
  "Reveal path (copy)": "c",
  "Trust folder": "y",
  "Untrust folder": "u",
  // messages, terminals and text fields
  "Copy": "c",
  "Copy selection": "c",
  "Copy as markdown": "m",
  "Quote in reply": "q",
  "Rewind to here": "r",
  "Cut": "x",
  "Paste": "v",
  "Select all": "a",
  "Clear selection": "l",
  // watchers and schedules
  "Run now": "r",
  "Pause": "p",
  "Resume": "p",
  "Edit": "e",
};

export const DELETE = "delete";

export interface KeyedEntry {
  label: string;
  danger?: boolean;
}

/** Each entry's key; a key already taken in this menu goes to the first entry only. */
export function menuKeys(entries: readonly KeyedEntry[]): (string | undefined)[] {
  const used = new Set<string>();
  return entries.map((entry) => {
    const key = entry.danger ? DELETE : MENU_KEYS[entry.label];
    if (!key || used.has(key)) return undefined;
    used.add(key);
    return key;
  });
}

export function menuKeyLabel(key: string): string {
  return key === DELETE ? "Del" : key.toUpperCase();
}

/** The `aria-keyshortcuts` value of a key. */
export function menuKeyAria(key: string): string {
  return key === DELETE ? "Delete" : key.toUpperCase();
}

/** What a key press means while a menu is open: run entry `index`, swallow it so
 *  it can't reach the terminal or composer, or leave it alone (navigation,
 *  modified keys such as Ctrl+R that belong to the browser). */
export function menuKeyAction(
  event: KeyEventLike, entries: readonly (KeyedEntry & { disabled?: boolean })[],
): { run: number } | "swallow" | null {
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const typed = event.key === "Delete" ? DELETE : event.key.length === 1 ? eventKey(event) : null;
  if (typed === null) return event.key === "Backspace" ? "swallow" : null;
  if (typed === " ") return null; // Space presses the focused entry.
  const index = menuKeys(entries).indexOf(typed);
  return index >= 0 && !entries[index].disabled ? { run: index } : "swallow";
}

/** Rows for the shortcut overlay: each key with the entries it runs. */
export function menuKeyRows(): { label: string; keys: string }[] {
  const byKey = new Map<string, string[]>();
  for (const [label, key] of Object.entries(MENU_KEYS)) byKey.set(key, [...(byKey.get(key) ?? []), label]);
  byKey.set(DELETE, ["Close, Close workspace, Delete (asks first)"]);
  return [...byKey].sort(([a], [b]) => (a === DELETE ? 1 : b === DELETE ? -1 : a.localeCompare(b)))
    .map(([key, labels]) => ({ label: labels.join(", "), keys: menuKeyLabel(key) }));
}
