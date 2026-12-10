import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FOLD_MAX,
  everyLeaf,
  foldKey,
  helpersOf,
  openWeights,
  ratioForShare,
  shownShare,
  pruneReopened,
  readFoldPrefs,
  setFolded,
  settledHidden,
  shownLeaves,
  unfoldNeeding,
  writeFoldPrefs,
} from "../src/helper-panes.ts";
import type { Activity } from "../src/model.ts";
import type { AgentMeta, AgentState, Node, PaneId, PaneMeta } from "../src/protocol.ts";

const agent = (id: string, over: Partial<AgentMeta> = {}): AgentMeta => ({
  id,
  provider: "claude",
  permission_mode: "default",
  last_event: 0,
  busy: false,
  running: true,
  pending: [],
  ...over,
});

const pane = (id: PaneId, over: Partial<PaneMeta> = {}, a: Partial<AgentMeta> | null = {}): PaneMeta => ({
  id,
  title: `t${id}`,
  name: null,
  cwd: "/w",
  branch: null,
  fg: "",
  ring: null,
  working: false,
  exited: null,
  last_message: null,
  parent: null,
  state: "idle" as AgentState,
  size: [24, 80],
  agent: a === null ? null : agent(`agent-${id}`, a),
  ...over,
});

const split = (a: Node, b: Node, dir: "Horizontal" | "Vertical" = "Horizontal"): Node => ({ Split: { split: dir, ratio: 0.5, a, b } });
const leaf = (id: PaneId): Node => ({ Leaf: id });

// Part 1: settling closes the pane.

test("a settled thread's pane is left out of the layout", () => {
  const panes = [pane(1), pane(2, {}, { settled: true }), pane(3, {}, null)];
  const hidden = settledHidden(panes, new Set());
  assert.deepEqual([...hidden], [2]);
  const root = split(leaf(1), split(leaf(2), leaf(3), "Vertical"));
  assert.deepEqual(shownLeaves(root, hidden), [1, 3]);
});

test("a settled thread opened again from Settled shows in this window", () => {
  const panes = [pane(1), pane(2, {}, { settled: true })];
  const hidden = settledHidden(panes, new Set(["agent-2"]));
  assert.equal(hidden.size, 0);
});

test("a workspace of settled threads only shows nothing", () => {
  const panes = [pane(1, {}, { settled: true }), pane(2, {}, { settled: true })];
  const root = split(leaf(1), leaf(2));
  const hidden = settledHidden(panes, new Set());
  assert.deepEqual(shownLeaves(root, hidden), []);
  assert.ok(everyLeaf(root, (p) => hidden.has(p)));
});

test("a reopened thread that is unsettled is forgotten, so settling it again closes it again", () => {
  const reopened = new Set(["agent-2"]);
  // Still settled: kept, and the same set comes back.
  assert.equal(pruneReopened(reopened, [pane(2, {}, { settled: true })]), reopened);
  // A prompt unsettled it (brief_before_prompt): dropped.
  const after = pruneReopened(reopened, [pane(2)]);
  assert.deepEqual([...after], []);
  assert.deepEqual([...settledHidden([pane(2, {}, { settled: true })], after)], [2]);
});

// Part 2: folding helper panes.

test("only helper threads fold, keyed by their thread id", () => {
  assert.equal(foldKey(pane(5, { parent: 1 })), "agent-5");
  assert.equal(foldKey(pane(1)), null);
  assert.equal(foldKey(pane(6, { parent: 1 }, null)), null);
});

test("a thread's helpers are the panes it started, archived ones left out", () => {
  const panes = [pane(4, { parent: 1 }), pane(1), pane(2, { parent: 1 }), pane(3, { parent: 9 }), pane(5, { parent: 1 }, { archived: true })];
  assert.deepEqual(helpersOf(1, panes).map((p) => p.id), [2, 4]);
});

test("collapse all and expand all fold every helper of the thread", () => {
  const helpers = [pane(2, { parent: 1 }), pane(3, { parent: 1 }), pane(4, { parent: 1 })];
  const keys = helpers.map((h) => foldKey(h)!);
  const one = setFolded(new Set(), [keys[1]], true);
  const all = setFolded(one, keys, true);
  assert.deepEqual([...all].sort(), ["agent-2", "agent-3", "agent-4"]);
  // Nothing to change: the same set.
  assert.equal(setFolded(all, keys, true), all);
  assert.deepEqual([...setFolded(all, keys, false)], []);
  assert.deepEqual([...setFolded(all, [keys[0]], false)].sort(), ["agent-3", "agent-4"]);
});

test("a folded helper that starts to need you unfolds", () => {
  const folded = new Set(["agent-2", "agent-3"]);
  const before = new Map<PaneId, Activity>([[2, "working"], [3, "working"]]);
  const panes = [pane(2, { parent: 1, state: "needs_input" }), pane(3, { parent: 1, state: "working" })];
  assert.deepEqual([...unfoldNeeding(folded, before, panes)], ["agent-3"]);
  // A ring that asks for you counts too.
  const rang = [pane(3, { parent: 1, ring: { kind: "attention", message: "allow?" } as PaneMeta["ring"] })];
  assert.deepEqual([...unfoldNeeding(folded, before, rang)], ["agent-2"]);
});

test("a helper folded while it already needs you stays folded", () => {
  const folded = new Set(["agent-2"]);
  const before = new Map<PaneId, Activity>([[2, "needs"]]);
  const panes = [pane(2, { parent: 1, state: "needs_input" })];
  assert.equal(unfoldNeeding(folded, before, panes), folded);
});

test("folded state is saved and read back", () => {
  const text = writeFoldPrefs(new Set(["agent-2", "agent-3"]), false);
  assert.deepEqual(readFoldPrefs(text), { folded: ["agent-2", "agent-3"], autoExpand: false });
});

test("unfolding on need is on by default and malformed prefs read as defaults", () => {
  assert.deepEqual(readFoldPrefs(null), { folded: [], autoExpand: true });
  assert.deepEqual(readFoldPrefs("{"), { folded: [], autoExpand: true });
  assert.deepEqual(readFoldPrefs(JSON.stringify({ folded: [1, "", "a", null], autoExpand: "no" })), { folded: ["a"], autoExpand: true });
});

test("only the newest folded threads are kept", () => {
  const many = Array.from({ length: FOLD_MAX + 5 }, (_, i) => `agent-${i}`);
  const back = readFoldPrefs(writeFoldPrefs(many, true)).folded;
  assert.equal(back.length, FOLD_MAX);
  assert.equal(back[0], "agent-5");
  assert.equal(back.at(-1), `agent-${FOLD_MAX + 4}`);
});

test("a parent beside three helpers, two folded, shares the room with the one left open", () => {
  // parent | tests | api-docs | chart-colours, a quarter each.
  const helpers = split(leaf(2), split(leaf(3), leaf(4)));
  const weights = openWeights(leaf(1), helpers, new Set(), new Set([2, 4]));
  assert.deepEqual(weights, [1, 1 / 3]);
  assert.equal(shownShare(0.25, weights), 0.5);
  // A drag to 40 % of the room maps back to the ratio the daemon keeps.
  const ratio = ratioForShare(0.4, weights);
  assert.ok(Math.abs(shownShare(ratio, weights) - 0.4) < 1e-9);
  // Nothing folded: the ratio as it is.
  assert.equal(shownShare(0.25, openWeights(leaf(1), helpers, new Set(), new Set())), 0.25);
});
