import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { plainText } from "../src/markdown.ts";

test("the thread's ring banner shows an agent's message as plain text", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const banner = app.slice(app.indexOf('className={`banner ring'));
  assert.ok(banner.slice(0, 400).includes("ringText(current)"));
  assert.ok(!banner.slice(0, 400).includes("visible(current.ring.message)"));
  assert.equal(plainText("Done: **2 tests** fixed, see [the PR](https://example.com/1)"), "Done: 2 tests fixed, see the PR");
});
