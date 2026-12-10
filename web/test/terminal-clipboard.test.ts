import assert from "node:assert/strict";
import { test } from "node:test";
import type { IBuffer } from "@xterm/xterm";
import { clipboardKey, selectedText } from "../src/terminal-clipboard.ts";

type Key = Parameters<typeof clipboardKey>[0];
function key(key: string, modifiers: Partial<Key> = {}): Key {
  return { key, ctrlKey: false, shiftKey: false, metaKey: false, altKey: false, isComposing: false, ...modifiers };
}

test("terminal copy and paste chords work on desktop and macOS", () => {
  for (const [pressed, action] of [["C", "copy"], ["V", "paste"]] as const) {
    assert.equal(clipboardKey(key(pressed, { ctrlKey: true, shiftKey: true }), false, false, false), action);
    assert.equal(clipboardKey(key(pressed.toLowerCase(), { metaKey: true }), true, false, false), action);
  }
});

test("smart Ctrl+C clears a selection and otherwise lets xterm send Ctrl+C", () => {
  const ctrlC = key("c", { ctrlKey: true });
  assert.equal(clipboardKey(ctrlC, false, true, true), "copy-and-clear");
  assert.equal(clipboardKey(ctrlC, true, true, true), "copy-and-clear");
  assert.equal(clipboardKey(ctrlC, false, true, false), null);
  assert.equal(clipboardKey(ctrlC, false, false, true), null);
});

test("unrelated and composing keys stay with xterm", () => {
  const copy = { ctrlKey: true, shiftKey: true };
  assert.equal(clipboardKey(key("v", { ctrlKey: true }), false, true, true), null);
  assert.equal(clipboardKey(key("C", { ...copy, altKey: true }), false, true, true), null);
  assert.equal(clipboardKey(key("C", { ...copy, isComposing: true }), false, true, true), null);
  assert.equal(clipboardKey(key("c", { metaKey: true }), false, true, true), null);
  assert.equal(clipboardKey(key("c", { metaKey: true, ctrlKey: true }), true, true, true), null);
});

function buffer(...rows: Array<[text: string, wrapped?: boolean]>): Pick<IBuffer, "getLine"> {
  return {
    getLine(row) {
      const entry = rows[row];
      if (!entry) return undefined;
      const [text, isWrapped = false] = entry;
      return {
        isWrapped,
        length: text.length,
        getCell: () => undefined,
        // The fixture only contains populated cells. Real xterm also trims
        // unused cells when asked, while keeping spaces written by the PTY.
        translateToString: (_trim, from, to) => text.slice(from, to),
      };
    },
  };
}

function range(x1: number, y1: number, x2: number, y2: number) {
  return { start: { x: x1, y: y1 }, end: { x: x2, y: y2 } };
}

test("copy joins soft wraps, keeps hard newlines and trims logical lines", () => {
  const screen = buffer(
    ["$ echo "],
    ["wrapped", true],
    [" text  ", true],
    ["   "],
    ["  next  "],
  );
  assert.equal(selectedText(screen, range(2, 0, 8, 4), false), "echo wrapped text\n\n  next");
});

test("copy respects partial rows and a selection starting inside a wrap", () => {
  const screen = buffer(["https:/"], ["/host/p", true], ["ath?q=1", true], ["after"]);
  assert.equal(selectedText(screen, range(1, 1, 3, 2), false), "host/path");
  assert.equal(selectedText(screen, range(0, 0, 7, 2), false), "https://host/path?q=1");
  assert.equal(selectedText(screen, range(0, 0, 0, 3), false), "https://host/path?q=1\n");
  assert.equal(selectedText(screen, range(1, 3, 4, 3), false), "fte");
});

test("copy keeps rectangular selections rectangular even across wrapped rows", () => {
  const screen = buffer(["|abc |"], ["|de  |", true], ["| f g|"]);
  assert.equal(selectedText(screen, range(5, 0, 1, 2), true), "abc\nde\n f g");
});
