import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FOLD_MAX,
  PANE_MIN,
  RAIL,
  autoFold,
  everyLeaf,
  foldedShown,
  needs,
  foldKey,
  helpersOf,
  openWeights,
  railLabel,
  railPanes,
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

test("a helper folds keyed by its thread id", () => {
  assert.equal(foldKey(pane(5, { parent: 1 })), "agent-5");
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

// Part 3: any pane folds, and none gets squeezed.

test("any pane folds: a thread by its id, a terminal for this page only", () => {
  assert.equal(foldKey(pane(1)), "agent-1");
  assert.equal(foldKey(pane(6, {}, null)), "pane:6");
  assert.equal(foldKey(undefined), null);
  // Thread ids saved before any pane could fold read back the same.
  const text = writeFoldPrefs(new Set(["agent-2", "pane:6"]), true);
  assert.deepEqual(readFoldPrefs(text), { folded: ["agent-2"], autoExpand: true });
  assert.deepEqual(readFoldPrefs(JSON.stringify({ folded: ["agent-2", "pane:3"] })).folded, ["agent-2"]);
});

test("the last open pane stays open whatever is folded", () => {
  const root = split(leaf(1), split(leaf(2), leaf(3)));
  const all = new Set<PaneId>([1, 2, 3]);
  assert.deepEqual([...foldedShown(root, new Set(), all, 2)].sort(), [1, 3]);
  // No focus: the first pane.
  assert.deepEqual([...foldedShown(root, new Set(), all, null)].sort(), [2, 3]);
  // A closed pane does not count as open.
  assert.deepEqual([...foldedShown(root, new Set([1]), new Set<PaneId>([2, 3]), null)], [3]);
  // One open already: as it is.
  const some = new Set<PaneId>([2]);
  assert.equal(foldedShown(root, new Set(), some, 1), some);
});

test("the room a layout needs counts open panes only", () => {
  const root = split(leaf(1), split(leaf(2), leaf(3)));
  assert.deepEqual(needs(root, new Set(), new Set()), { w: PANE_MIN.w * 3, h: PANE_MIN.h });
  // A folded pane sits in the rail: its slot takes no room.
  assert.deepEqual(needs(root, new Set(), new Set([3])), { w: PANE_MIN.w * 2, h: PANE_MIN.h });
  assert.deepEqual(needs(root, new Set(), new Set([2, 3])), PANE_MIN);
  const stacked = split(leaf(1), leaf(2), "Vertical");
  assert.deepEqual(needs(stacked, new Set(), new Set()), { w: PANE_MIN.w, h: PANE_MIN.h * 2 });
  assert.deepEqual(needs(stacked, new Set(), new Set([2])), PANE_MIN);
  // A closed pane takes no room.
  assert.deepEqual(needs(root, new Set([2, 3]), new Set()), PANE_MIN);
});

test("the rail lists the folded panes in layout order", () => {
  // 1 | (4 / (2 | 3)): the layout reads 1, 4, 2, 3.
  const root = split(leaf(1), split(leaf(4), split(leaf(2), leaf(3)), "Vertical"));
  assert.deepEqual(railPanes(root, new Set(), new Set<PaneId>([3, 2, 4])), [4, 2, 3]);
  // Open panes are not in it, nor closed ones, nor folded panes of another view.
  assert.deepEqual(railPanes(root, new Set([4]), new Set<PaneId>([4, 3, 9])), [3]);
  assert.deepEqual(railPanes(root, new Set(), new Set()), []);
});

test("a rail item reads its full title, state and last line", () => {
  assert.equal(railLabel("Fix the flaky upload test", "Done", "Nothing is committed yet."), "Fix the flaky upload test, Done: Nothing is committed yet. Expand");
  assert.equal(railLabel("tests", "Needs you", null), "tests, Needs you. Expand");
  assert.equal(railLabel("tests", "Working", "   "), "tests, Working. Expand");
});

test("a narrow window folds the oldest helper first, never the focused pane", () => {
  // The main thread and two helpers side by side at 1280 px less a sidebar:
  // three panes don't fit, two do.
  const root = split(leaf(1), split(leaf(2), leaf(3)));
  const metas = new Map([pane(1), pane(2, { parent: 1 }), pane(3, { parent: 1 })].map((p) => [p.id, p]));
  const room = { w: PANE_MIN.w * 2 + RAIL.w + 1, h: 40 };
  assert.deepEqual([...autoFold(root, room, new Set(), new Set(), metas, 1)], [2]);
  // The oldest helper has the focus: the other one folds.
  assert.deepEqual([...autoFold(root, room, new Set(), new Set(), metas, 2)], [3]);
  // Room for one pane only: both helpers, the main thread stays.
  assert.deepEqual([...autoFold(root, { w: 25, h: 40 }, new Set(), new Set(), metas, 1)], [2, 3]);
  // Not even that: the focused pane still stays open.
  assert.deepEqual([...autoFold(root, { w: 5, h: 40 }, new Set(), new Set(), metas, 3)], [2, 1]);
  // Room for all three: nothing folds.
  assert.equal(autoFold(root, { w: 80, h: 40 }, new Set(), new Set(), metas, 1).size, 0);
  // A pane the user folded already makes the room.
  assert.equal(autoFold(root, room, new Set(), new Set([3]), metas, 1).size, 0);
  // Two panes fit only without the rail beside them: one more folds.
  const tight = { w: PANE_MIN.w * 2 + RAIL.w / 2, h: 40 };
  assert.deepEqual([...autoFold(root, tight, new Set(), new Set(), metas, 1)], [2, 3]);
});
