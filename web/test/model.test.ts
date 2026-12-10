import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTree, inboxItems, workspaceLabel } from "../src/model.ts";
import type { PaneMeta, WorkspaceMeta } from "../src/protocol.ts";

const ws = { id: 1, name: null, focus: 1, root: { Leaf: 1 } } as unknown as WorkspaceMeta;
const pane = (title: string, generated?: string) =>
  ({ id: 1, title, name: null, cwd: "/src/app", agent: { generated_title: generated } }) as unknown as PaneMeta;

test("a workspace goes by its thread's title, a rename included (#227)", () => {
  assert.equal(workspaceLabel(ws, 0, new Map([[1, pane("Fix the login", "Fix the login")]])), "Fix the login");
  // The daemon's pane title is the rename; the generated title stays in the meta.
  assert.equal(workspaceLabel(ws, 0, new Map([[1, pane("Login bug", "Fix the login")]])), "Login bug");
});

test("a workspace without a thread title goes by its folder, a named one by its name", () => {
  assert.equal(workspaceLabel(ws, 0, new Map([[1, pane("claude")]])), "app");
  assert.equal(workspaceLabel({ ...ws, name: "Mine" }, 0, new Map([[1, pane("Login bug", "x")]])), "Mine");
  assert.equal(workspaceLabel(ws, 2, new Map()), "workspace 3");
});

test("a helper that needs approval is in the inbox while its lead waits for it (#240)", () => {
  const split = { Split: { split: "Vertical", ratio: 0.5, a: { Leaf: 1 }, b: { Leaf: 2 } } };
  const workspace = { id: 1, name: null, focus: 1, root: split } as unknown as WorkspaceMeta;
  const lead = {
    id: 1, title: "lead", name: null, cwd: "/src/app", parent: null, state: "done", ring: null, exited: null, working: false,
    agent: { busy: false, pending: [], waiting_for: { count: 1, names: ["asker"] } },
  } as unknown as PaneMeta;
  const helper = {
    id: 2, title: "asker", name: null, cwd: "/src/app", parent: 1, state: "needs_input", ring: { kind: "attention", message: "", at: 1 },
    exited: null, working: false, agent: { busy: true, pending: [{ request_id: "r" }] },
  } as unknown as PaneMeta;
  const items = inboxItems(buildTree([workspace], new Map([[1, lead], [2, helper]])));
  assert.deepEqual(items.map((i) => i.pane.id), [2]);
});
