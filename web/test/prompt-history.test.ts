import assert from "node:assert/strict";
import { test } from "node:test";
import { DraftStash, HISTORY_LIMIT, onFirstLine, onLastLine, PromptHistory, Recall, type Store } from "../src/prompt-history.ts";

function memory(): Store & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

test("history keeps sent prompts, skips blanks and repeats, and survives a reload", () => {
  const store = memory();
  const history = new PromptHistory(store);
  history.record("  first ");
  history.record("first");
  history.record("   ");
  history.record("second");
  assert.deepEqual(history.list(), ["first", "second"]);
  assert.deepEqual(history.recent(1), ["second"]);
  assert.deepEqual(new PromptHistory(store).list(), ["first", "second"]);
});

test("history is capped and ignores unreadable storage", () => {
  const history = new PromptHistory(memory());
  for (let i = 0; i < HISTORY_LIMIT + 5; i++) history.record(`p${i}`);
  assert.equal(history.list().length, HISTORY_LIMIT);
  assert.equal(history.list()[0], "p5");
  const bad = memory();
  bad.setItem("perch.prompt-history", "{nope");
  assert.deepEqual(new PromptHistory(bad).list(), []);
  const broken: Store = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  const inMemory = new PromptHistory(broken);
  inMemory.record("kept");
  assert.deepEqual(inMemory.list(), ["kept"]);
});

test("Up recalls only from an empty box with the caret on the first line", () => {
  const recall = new Recall();
  assert.equal(recall.wants("up", "", 0, false), true);
  assert.equal(recall.wants("up", "half typed", 4, false), false);
  assert.equal(recall.wants("up", "", 0, true), false);
  assert.equal(recall.wants("down", "", 0, false), false);
});

test("Up and Down walk the history and give the draft back", () => {
  const recall = new Recall();
  const history = ["one", "two", "three"];
  assert.equal(recall.older(history, ""), "three");
  assert.equal(recall.wants("up", "three", 0, false), true);
  assert.equal(recall.older(history, "three"), "two");
  assert.equal(recall.older(history, "two"), "one");
  assert.equal(recall.older(history, "one"), null);
  assert.equal(recall.newer(history), "two");
  assert.equal(recall.newer(history), "three");
  assert.equal(recall.newer(history), "");
  assert.equal(recall.newer(history), null);
});

test("an edited recall is plain text again", () => {
  const recall = new Recall();
  recall.older(["one\ntwo"], "");
  assert.equal(recall.wants("up", "one\ntwo edited", 0, false), false);
  // Down moves in a multi-line recall until the caret is on its last line.
  assert.equal(recall.wants("down", "one\ntwo", 0, false), false);
  assert.equal(recall.wants("down", "one\ntwo", 5, false), true);
});

test("line tests", () => {
  assert.equal(onFirstLine("a\nb", 1), true);
  assert.equal(onFirstLine("a\nb", 3), false);
  assert.equal(onLastLine("a\nb", 3), true);
  assert.equal(onLastLine("a\nb", 0), false);
});

test("the stash puts drafts aside and swaps them back", () => {
  const store = memory();
  const stash = new DraftStash(store);
  assert.equal(stash.put("  "), false);
  assert.equal(stash.put("draft a"), true);
  stash.put("draft b");
  assert.deepEqual(stash.entries(), [{ index: 1, text: "draft b" }, { index: 0, text: "draft a" }]);
  assert.equal(stash.take(0, "in the box"), "draft a");
  assert.deepEqual(stash.list(), ["draft b", "in the box"]);
  assert.equal(stash.take(9, ""), null);
  assert.equal(stash.take(0, ""), "draft b");
  assert.deepEqual(new DraftStash(store).list(), ["in the box"]);
});
