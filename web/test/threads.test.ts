import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentMeta, PaneMeta } from "../src/protocol.ts";
import { archivedThreads, closeChoices, nextTab, splitSettled, threadChoices } from "../src/threads.ts";

const agent = (over: Partial<AgentMeta> = {}): AgentMeta => ({
  id: "a",
  provider: "claude",
  permission_mode: "default",
  last_event: 0,
  busy: false,
  running: true,
  pending: [],
  ...over,
});

const actions = (a: AgentMeta) => threadChoices(a).map((c) => `${c.action}${c.disabled ? "!" : ""}`);

test("an idle thread can be settled, archived and pinned", () => {
  assert.deepEqual(actions(agent()), ["settle", "archive", "pin"]);
  assert.deepEqual(actions(agent({ settled: true, pinned: true })), ["restore", "archive", "unpin"]);
});

test("a busy or parked thread cannot be put aside", () => {
  assert.deepEqual(actions(agent({ busy: true })), ["settle!", "archive!", "pin"]);
  assert.deepEqual(actions(agent({ brief: { state: "writing", since_ms: 0 } })), ["settle!", "archive!", "pin"]);
});

test("an archived thread only offers restore", () => {
  assert.deepEqual(actions(agent({ archived: true })), ["restore"]);
});

test("only archived threads are listed as archived", () => {
  const pane = (id: number, a?: AgentMeta) => ({ id, agent: a }) as PaneMeta;
  const list = archivedThreads([pane(1, agent({ archived: true })), pane(2, agent()), pane(3), pane(4, agent({ archived: true }))]);
  assert.deepEqual(list.map((p) => p.id), [4, 1]);
});

const closing = (a: AgentMeta) => closeChoices(a).map((c) => `${c.action}${c.disabled ? "!" : ""}`);

test("closing a tab asks to settle or archive the thread (#149)", () => {
  assert.deepEqual(closing(agent()), ["settle", "archive"]);
  assert.deepEqual(closeChoices(agent()).map((c) => c.label), ["Settle", "Archive"]);
});

test("a busy thread's tab offers both, but neither can be pressed yet", () => {
  assert.deepEqual(closing(agent({ busy: true })), ["settle!", "archive!"]);
  assert.deepEqual(closing(agent({ brief: { state: "writing" } as AgentMeta["brief"] })), ["settle!", "archive!"]);
});

test("a settled thread's tab can only be archived, an archived one has no ×", () => {
  assert.deepEqual(closing(agent({ settled: true })), ["archive"]);
  assert.deepEqual(closing(agent({ archived: true })), []);
});

test("closing the tab on show moves to the next tab, else the one before", () => {
  const tabs = [{ id: 1 }, { id: 4 }, { id: 9 }];
  assert.equal(nextTab(tabs, 4), 9);
  assert.equal(nextTab(tabs, 9), 4);
  assert.equal(nextTab(tabs, 1), 4);
  assert.equal(nextTab([{ id: 3 }], 3), null);
  assert.equal(nextTab(tabs, 7), null);
});

const node = (id: number, depth: number, a?: AgentMeta) => ({ pane: { id, agent: a } as PaneMeta, depth });
const ids = (list: { pane: PaneMeta }[]) => list.map((n) => n.pane.id);

test("settled threads and their helpers are not listed with the others", () => {
  const split = splitSettled([
    node(1, 0, agent({ settled: true })),
    node(2, 1, agent()),
    node(3, 0, agent()),
    node(4, 1, agent({ settled: true })),
    node(5, 0),
  ]);
  assert.deepEqual(ids(split.shown), [3, 5]);
  assert.deepEqual(ids(split.settled), [1, 2, 4]);
});

test("a thread is listed again once the daemon unsettles it", () => {
  assert.deepEqual(ids(splitSettled([node(1, 0, agent({ settled: false }))]).shown), [1]);
});
