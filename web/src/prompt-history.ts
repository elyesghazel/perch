// Earlier prompts and stashed drafts (#90). Both live in this browser's
// localStorage, which can be missing or throw; they work in memory then.

export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Entries kept per list. */
export const HISTORY_LIMIT = 50;
export const STASH_LIMIT = 20;

function browserStore(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** A list of texts, oldest first, kept under one storage key. */
class TextList {
  private items: string[] | null = null;

  private readonly key: string;
  private readonly limit: number;
  private readonly store: Store | null;

  constructor(
    key: string,
    limit: number,
    store?: Store | null,
  ) {
    this.key = key;
    this.limit = limit;
    this.store = store === undefined ? browserStore() : store;
  }

  list(): readonly string[] {
    if (this.items) return this.items;
    let items: string[] = [];
    try {
      const raw: unknown = JSON.parse(this.store?.getItem(this.key) ?? "[]");
      if (Array.isArray(raw)) items = raw.filter((x): x is string => typeof x === "string").slice(-this.limit);
    } catch {
      // Unreadable: start again.
    }
    return (this.items = items);
  }

  protected save(items: string[]) {
    this.items = items.slice(-this.limit);
    try {
      this.store?.setItem(this.key, JSON.stringify(this.items));
    } catch {
      // Full or blocked: it stays in memory.
    }
  }

  protected push(text: string) {
    this.save([...this.list(), text]);
  }

  protected removeAt(index: number) {
    this.save(this.list().filter((_, i) => i !== index));
  }
}

/** Prompts that were sent, for recalling with the arrow keys. */
export class PromptHistory extends TextList {
  constructor(store?: Store | null) {
    super("perch.prompt-history", HISTORY_LIMIT, store);
  }

  /** Remember a sent prompt; the same one twice in a row counts once. */
  record(text: string) {
    const clean = text.trim();
    if (!clean) return;
    const items = this.list();
    if (items[items.length - 1] === clean) return;
    this.push(clean);
  }

  /** Newest first. */
  recent(count: number): string[] {
    return this.list().slice(-count).reverse();
  }
}

/** Drafts put aside to be taken up again later. */
export class DraftStash extends TextList {
  constructor(store?: Store | null) {
    super("perch.draft-stash", STASH_LIMIT, store);
  }

  /** Put a draft aside; false when it is empty. */
  put(text: string): boolean {
    if (!text.trim()) return false;
    this.push(text);
    return true;
  }

  /** Newest first, with the index `take` wants. */
  entries(): { index: number; text: string }[] {
    return this.list().map((text, index) => ({ index, text })).reverse();
  }

  /** Take one back out; what is in the box meanwhile goes onto the stash. */
  take(index: number, current: string): string | null {
    const text = this.list()[index];
    if (text === undefined) return null;
    this.removeAt(index);
    if (current.trim()) this.push(current);
    return text;
  }
}

/** The caret sits in the box's first line. */
export function onFirstLine(text: string, caret: number): boolean {
  return !text.slice(0, caret).includes("\n");
}

/** The caret sits in the box's last line. */
export function onLastLine(text: string, caret: number): boolean {
  return !text.slice(caret).includes("\n");
}

/** Walking back through the history with Up and forward with Down. */
export class Recall {
  private at: number | null = null;
  private shown = "";
  private saved = "";

  /** Whether Up/Down belong to the history for this box: Up only from an empty
   * box (or one just filled by a recall) with the caret on its first line, so
   * editing text never loses a line to it. */
  wants(key: "up" | "down", text: string, caret: number, selecting: boolean): boolean {
    if (selecting) return false;
    const browsing = this.at !== null && text === this.shown;
    if (key === "up") return onFirstLine(text, caret) && (text === "" || browsing);
    return browsing && onLastLine(text, caret);
  }

  /** The older prompt, or null at the end of the history. */
  older(history: readonly string[], current: string): string | null {
    const next = this.at === null ? history.length - 1 : this.at - 1;
    if (next < 0) return null;
    if (this.at === null) this.saved = current;
    this.at = next;
    return (this.shown = history[next]!);
  }

  /** The newer prompt, or what was in the box before the first Up. */
  newer(history: readonly string[]): string | null {
    if (this.at === null) return null;
    const next = this.at + 1;
    if (next >= history.length) {
      this.at = null;
      return (this.shown = this.saved);
    }
    this.at = next;
    return (this.shown = history[next]!);
  }

  /** Jump to the newest prompt at once (the menu's way, no keyboard). */
  reset() {
    this.at = null;
    this.shown = "";
    this.saved = "";
  }
}
