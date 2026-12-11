import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { historyItem, ordered, type PaletteItem } from "../src/palette-order.ts";
import type { PaneMeta } from "../src/protocol.ts";

const item = (id: string, pane = false): PaletteItem => ({
  id, group: pane ? "Threads" : "View", label: id, run() {}, pane: pane ? ({ id: 1 } as PaneMeta) : undefined,
});

test("Search lists threads first, then commands and settings (#320)", () => {
  const shown = ordered([item("settings"), item("t1", true), item("home"), item("t2", true)]);
  assert.deepEqual(shown.map((i) => i.id), ["t1", "t2", "settings", "home"]);
});

test("the last row searches all history for what was typed (#320)", () => {
  let ran: string | null = null;
  const row = historyItem("  login ", { keys: "Ctrl+Shift+F", run: (q) => (ran = q) });
  assert.equal(row.label, "Search all history for “login”");
  assert.equal(row.keys, "Ctrl+Shift+F");
  row.run();
  assert.equal(ran, "login");
  assert.equal(historyItem("", { run() {} }).label, "History");
  assert.equal(historyItem("> zoom", { run() {} }).label, "Search all history for “zoom”");
});

test("no user-visible Search history is left in the web client (#320)", () => {
  const dir = new URL("../src/", import.meta.url);
  for (const file of readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f))) {
    assert.ok(!/Search history/.test(readFileSync(new URL(file, dir), "utf8")), file);
  }
});
