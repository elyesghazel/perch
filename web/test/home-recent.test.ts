import assert from "node:assert/strict";
import { test } from "node:test";
import { CHATS_KEY } from "../src/chats.ts";
import { recentThreads } from "../src/home-recent.ts";
import type { ProjectView } from "../src/model.ts";
import type { PaneMeta } from "../src/protocol.ts";

const pane = (id: number, agent = true) => ({ id, title: `t${id}`, agent: agent ? { id: `a${id}` } : undefined }) as unknown as PaneMeta;
const project = (key: string, label: string, panes: PaneMeta[]) =>
  ({ key, label, title: label, workspaces: [{ ws: { id: panes[0].id }, label: "same as the title", agents: panes.map((p) => ({ pane: p, depth: 0 })) }] }) as unknown as ProjectView;

test("recent threads name their project folder, never 'other' or the workspace (#227)", () => {
  const rows = recentThreads([
    project("/src/app", "app", [pane(1), pane(2, false)]),
    project("", "other", [pane(3)]),
    project(CHATS_KEY, "Chats", [pane(4)]),
  ]);
  assert.deepEqual(
    rows.map((r) => [r.pane.id, r.ws, r.where]),
    [
      [1, 1, "app"],
      [3, 3, null],
      [4, 4, null],
    ],
  );
});
