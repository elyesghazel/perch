import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

// Every screen is built from the kit in src/ui/ (#109): nothing outside it
// makes its own button, or restyles the kit's button classes by hand.
const root = new URL("../src/", import.meta.url);
const screens = readdirSync(root, { recursive: true, encoding: "utf8" })
  .map((f) => f.replaceAll("\\", "/"))
  .filter((f) => /\.tsx?$/.test(f) && !f.startsWith("ui/"));

function offenders(pattern: RegExp): string[] {
  return screens.flatMap((f) =>
    readFileSync(new URL(f, root), "utf8")
      .split("\n")
      .flatMap((line, i) => (pattern.test(line) ? [`${f}:${i + 1}: ${line.trim()}`] : [])),
  );
}

test("the lint reads the screens", () => {
  assert.ok(screens.includes("palette.tsx") && screens.length > 40, `found ${screens.length}`);
});

test("no screen has a raw <button>", () => {
  assert.deepEqual(offenders(/<button(\s|>|$)|createElement\(\s*["'`]button/), []);
});

test("button, icon button and chip styles come from the kit's components", () => {
  // className="button …", className={`icon-btn …`} and the like.
  assert.deepEqual(offenders(/className=(\{\s*)?["'`]([^"'`]*\s)?(button|icon-btn|chip|a-switch)(\s[^"'`]*)?["'`$]/), []);
});
