import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { WorkspaceMeta } from "../src/protocol.ts";
import { workspaceName, workspaceRow } from "../src/side-tree.ts";

const ws = (over: Partial<WorkspaceMeta> = {}) =>
  ({ ws: { id: 1, name: null, focus: 1, root: { Leaf: 1 }, ...over } as WorkspaceMeta, label: over.name ?? "ai" });

test("a workspace named after its folder has no row: the folder lists its threads (#150)", () => {
  // Folder ai > workspace ai > thread claude, twice.
  assert.equal(workspaceRow(ws(), "ai", ["claude"]), false);
  assert.equal(workspaceRow(ws(), "AI", ["claude", "zsh"]), false);
});

test("a workspace whose name is its one thread's title has no row", () => {
  const w = { ...ws(), label: "Explain traefik setup" };
  assert.equal(workspaceRow(w, "ai", ["Explain traefik setup"]), false);
  assert.equal(workspaceRow(w, null, ["explain traefik setup"]), false);
});

test("a named workspace or a subfolder keeps its row when it says something new", () => {
  assert.equal(workspaceRow(ws({ name: "release" }), "ai", ["claude", "codex"]), true);
  assert.equal(workspaceRow({ ...ws(), label: "web" }, "perch", ["claude"]), true);
});

test("an unnamed worktree goes by its branch, and keeps its row", () => {
  const w = ws({ worktree: { branch: "feat/tabs", path: "/src/perch.worktrees/feat-tabs" } as WorkspaceMeta["worktree"] });
  assert.equal(workspaceName({ ...w, label: "perch" }), "feat/tabs");
  assert.equal(workspaceRow({ ...w, label: "perch" }, "perch", ["claude"]), true);
});

test("outside a repository the folder row stays, a one-thread chat is just its thread", () => {
  assert.equal(workspaceRow({ ...ws(), label: "tmp" }, null, ["claude"]), true);
  assert.equal(workspaceRow({ ...ws(), label: "2026-12-07-explain" }, null, ["claude"], true), false);
  assert.equal(workspaceRow({ ...ws(), label: "2026-12-07-explain" }, null, ["claude", "zsh"], true), true);
});

test("no tree row repeats the row it sits in", () => {
  // Every pairing from the issue's screenshot and its variants.
  const cases: [string, string | null, string[]][] = [["ai", "ai", ["claude"]], ["proj", "proj", ["a", "b"]], ["x", null, ["x"]]];
  for (const [label, parent, titles] of cases) {
    const shown = workspaceRow({ ...ws(), label }, parent, titles);
    const repeats = shown && (label === parent || titles.includes(label));
    assert.equal(repeats, false, `${label} under ${parent}`);
  }
});

test("a thread's row gives its title the room, not the last message", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const css = read("../src/ui/ui.css");
  const rule = (selector: string) => css.split(`\n${selector} {\n`)[1]?.split("}")[0] ?? "";
  // The title takes the first line; the message only ever goes on the second.
  assert.match(rule(".k-thread-ttl"), /flex: 1;[^]*text-overflow: ellipsis;/);
  const shell = read("../src/ui/shell.tsx");
  assert.match(shell, /<span className="k-thread-l1">\s*<span className="k-thread-ttl">\{title\}<\/span>/);
  assert.match(shell, /<span className="k-thread-meta">\{meta\}<\/span>/);
});
