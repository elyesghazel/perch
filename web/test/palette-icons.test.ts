import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

// Palette commands and settings sections declare `id: "...", ... icon: "..."`.
function iconsById(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/id: "([^"]+)",\s*(?:name: "[^"]*",\s*)?icon: "([^"]+)"/g)) out.set(m[1], m[2]);
  return out;
}

test("no command uses the search icon: it marks Search itself (#320)", () => {
  const all = [...iconsById(src("App.tsx")), ...iconsById(src("palette.tsx")), ...iconsById(src("settings-dialog.tsx"))];
  assert.ok(all.length > 20, `parsed ${all.length} commands`);
  assert.deepEqual(all.filter(([, icon]) => icon === "search").map(([id]) => id), []);
  // Catches entries the id/icon pattern above does not parse.
  const raw = (src("App.tsx") + src("palette.tsx") + src("settings-dialog.tsx")).match(/icon: "search"/g) ?? [];
  assert.equal(raw.length, 0);
});

test("memory, reset zoom and shortcuts have their own icons", () => {
  const app = iconsById(src("App.tsx"));
  const settings = iconsById(src("settings-dialog.tsx"));
  assert.equal(app.get("memory"), "book");
  assert.equal(app.get("zoom-reset"), "frame");
  assert.equal(settings.get("memory"), "book");
  assert.equal(settings.get("shortcuts"), "keyboard");
});
