import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentMeta, PaneMeta } from "../src/protocol.ts";
import { archivedThreads, closeChoices, familyTabs, nextTab, splitSettled, subagentFamily, familySize, threadChoices } from "../src/threads.ts";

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

const pane = (id: number, parent: number | null, over: Partial<AgentMeta> = {}, cwd = "/repo") =>
  ({ id, parent, cwd, agent: agent({ id: `a${id}`, ...over }) }) as PaneMeta;
const fam = (rows: { pane: PaneMeta; depth: number }[]) => rows.map((r) => `${r.pane.id}:${r.depth}`);

test("the family of a root thread is itself and what it spawned, nested (#243)", () => {
  const all = [pane(1, null), pane(2, 1), pane(3, 2), pane(4, 1), pane(5, null)];
  assert.deepEqual(fam(subagentFamily(all[0]!, all).rows), ["1:0", "2:1", "3:2", "4:1"]);
});

test("inside a sub-agent the family still starts at the root", () => {
  const all = [pane(1, null), pane(2, 1), pane(3, 2), pane(4, 1)];
  assert.deepEqual(fam(subagentFamily(all[2]!, all).rows), ["1:0", "2:1", "3:2", "4:1"]);
});

test("threads in the same folder without a parent link are left out", () => {
  const all = [pane(1, null), pane(2, null), pane(3, 1)];
  assert.deepEqual(fam(subagentFamily(all[0]!, all).rows), ["1:0", "3:1"]);
  assert.equal(familySize(subagentFamily(all[1]!, all)), 0);
});

test("provider sub-agents are the current thread's, read only", () => {
  const sub = [{ id: "s", title: "explore", state: "working" as const }];
  const all = [pane(1, null, { subagents: sub }), pane(2, 1)];
  const family = subagentFamily(all[0]!, all);
  assert.deepEqual(family.provider, sub);
  assert.deepEqual(fam(family.rows), ["1:0", "2:1"]);
  assert.equal(familySize(family), 2);
  assert.deepEqual(subagentFamily(all[1]!, all).provider, []);
});

test("settled and archived children are hidden, unless current or on the way to it", () => {
  const all = [pane(1, null), pane(2, 1, { settled: true }), pane(3, 1, { archived: true }), pane(4, 2), pane(5, 1)];
  assert.deepEqual(fam(subagentFamily(all[0]!, all).rows), ["1:0", "5:1"]);
  assert.deepEqual(fam(subagentFamily(all[3]!, all).rows), ["1:0", "2:1", "4:2", "5:1"]);
});

test("a missing parent or a parent loop does not hang", () => {
  const lone = pane(7, 99);
  assert.deepEqual(fam(subagentFamily(lone, [lone]).rows), ["7:0"]);
  const a = pane(1, 2);
  const b = pane(2, 1);
  assert.equal(subagentFamily(a, [a, b]).rows.length, 2);
});

// One folder, two threads: A (1) with a helper (2) and a pet (3), B (4) with
// a pet (5). A pet is a profile session whose `parent` is its thread.
const pet = (handle: string) => ({ profile: { handle, name: handle } });
const folder = () => [pane(1, null), pane(2, 1), pane(3, 1, pet("hoot")), pane(4, null), pane(5, 4, pet("tock"))];
const tabs = (at: number, all: PaneMeta[], shown: number[] = []) =>
  familyTabs(all.find((p) => p.id === at)!, all, new Set(shown)).map((p) => p.id);

test("a thread's tabs are its own family, never the folder's other threads", () => {
  const all = folder();
  assert.deepEqual(tabs(1, all), [1, 2, 3]);
  assert.deepEqual(tabs(4, all), [4, 5]);
});

test("a helper's or pet's tabs are its thread's family", () => {
  const all = folder();
  assert.deepEqual(tabs(2, all), [1, 2, 3]);
  assert.deepEqual(tabs(3, all), [1, 2, 3]);
  assert.deepEqual(tabs(5, all), [4, 5]);
});

test("a pet bound to one thread never shows in another", () => {
  const all = folder();
  for (const id of [1, 2, 3]) assert.ok(!tabs(id, all).includes(5), `pane ${id}`);
  for (const id of [4, 5]) assert.ok(!tabs(id, all).some((t) => t <= 3), `pane ${id}`);
});

test("family members open beside the pane are not tabs again, the pane itself always is", () => {
  const all = folder();
  assert.deepEqual(tabs(1, all, [1, 2, 3]), [1]);
  assert.deepEqual(tabs(3, all, [1, 3]), [2, 3]);
  assert.deepEqual(tabs(4, all, [4, 5]), [4]);
});

test("a thread with no family, and a pet whose thread is gone, have just their own tab", () => {
  const lone = pane(7, null);
  assert.deepEqual(tabs(7, [lone, ...folder()]), [7]);
  const stray = pane(8, null, pet("hoot"));
  assert.deepEqual(tabs(8, [stray, ...folder()]), [8]);
});

test("settled and archived helpers are no tabs, terminals have none", () => {
  const all = [...folder(), pane(6, 1, { settled: true }), pane(9, 1, { archived: true })];
  assert.deepEqual(tabs(1, all), [1, 2, 3]);
  assert.deepEqual(familyTabs({ id: 10, parent: null, cwd: "/repo" } as PaneMeta, all), []);
});
