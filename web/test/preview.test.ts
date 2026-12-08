import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaneMeta } from "../src/protocol.ts";
import { panePreview } from "../src/preview.ts";

const pane = (over: Partial<PaneMeta>) => ({ agent: null, ring: null, state: "idle", last_message: null, ...over }) as PaneMeta;

test("an agent's message loses its Markdown", () => {
  const p = pane({ agent: {} as PaneMeta["agent"], last_message: "**Done**: see [the PR](https://x.test/1) and `make`" });
  assert.equal(panePreview(p), "Done: see the PR and make");
});

test("a terminal that waits keeps its prompt as written", () => {
  const prompt = "Run rm -rf build/*_tmp **/*.o?";
  assert.equal(panePreview(pane({ ring: { kind: "attention", message: prompt } })), prompt);
  assert.equal(panePreview(pane({ state: "needs_input", last_message: prompt })), prompt);
});

test("nothing said is an empty preview", () => {
  assert.equal(panePreview(pane({})), "");
});
