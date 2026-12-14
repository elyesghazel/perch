import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHATS_KEY } from "../src/chats.ts";
import type { Activity, ProjectView, WorkspaceView } from "../src/model.ts";
import type { PaneMeta } from "../src/protocol.ts";
import { ago, helpersOpen, lastActive, readPrefs, subHelpers, threadList, toggleKey, type ListGroup, type ThreadItem } from "../src/side-list.ts";

const pane = (id: number, patch: Partial<PaneMeta> & { state?: Activity; at?: number; settled?: boolean } = {}): PaneMeta => {
  const { state = "idle", at = 0, settled, ...rest } = patch;
  return {
    id,
    title: `t${id}`,
    name: null,
    cwd: "/src/app",
    branch: null,
    fg: "",
    ring: at ? { kind: "done", at: { secs_since_epoch: at, nanos_since_epoch: 0 } } : null,
    working: false,
    exited: null,
    last_message: null,
    parent: null,
    state,
    size: [80, 24],
    agent: { id: `a${id}`, provider: "claude", permission_mode: "default", last_event: 0, busy: false, running: true, pending: [], settled },
    ...rest,
  } as PaneMeta;
};

const ws = (id: number, panes: PaneMeta[], patch: Partial<WorkspaceView["ws"]> = {}, label = `w${id}`): WorkspaceView => ({
  ws: { id, name: null, root: { Leaf: panes[0].id } as never, focus: panes[0].id, ...patch },
  label,
  activity: "idle",
  agents: panes.map((p) => ({ pane: p, depth: p.parent === null ? 0 : 1 })),
});

const opts = (patch: object = {}) => ({
  group: "project" as const,
  sort: "recent" as const,
  state: (p: PaneMeta) => p.state as Activity,
  title: (p: PaneMeta) => p.title,
  ...patch,
});

const shape = (groups: ListGroup[]) =>
  groups.map((g) => [g.label, g.blocks.map((b) => [b.ws?.label ?? null, b.threads.map((t) => t.pane.id)])]);

test("by project: a repository's worktrees sit together, folders outside git apart, no folder last", () => {
  const projects: ProjectView[] = [
    {
      key: "/src/app",
      label: "app",
      title: "/src/app",
      workspaces: [
        ws(1, [pane(1, { at: 10 })], {}, "app"),
        ws(2, [pane(2, { cwd: "/wt/fix", at: 30 })], { worktree: { path: "/wt/fix", branch: "fix", repo: "/src/app", base: "" } }, "fix"),
      ],
    },
    {
      key: "",
      label: "other",
      title: "",
      workspaces: [ws(3, [pane(3, { cwd: "/tmp/a", at: 20 })], {}, "a"), ws(4, [pane(4, { cwd: "/tmp/b", at: 5 })], {}, "b")],
    },
    { key: CHATS_KEY, label: "Chats", title: "", workspaces: [ws(5, [pane(5, { cwd: "/chats/x", at: 99 })], {}, "t5")] },
  ];
  assert.deepEqual(shape(threadList(projects, opts())), [
    ["app", [[null, [1]], ["fix", [2]]]],
    ["a", [[null, [3]]]],
    ["b", [[null, [4]]]],
    ["No folder", [[null, [5]]]],
  ]);
  // By folder the worktree is its own group, and newest first.
  assert.deepEqual(
    threadList(projects, opts({ group: "folder" })).map((g) => g.label),
    ["fix", "a", "app", "b", "No folder"],
  );
  // None: one list, newest first.
  assert.deepEqual(shape(threadList(projects, opts({ group: "none" }))), [["Threads", [[null, [5, 2, 3, 1, 4]]]]]);
});

test("a terminal in a repository's folder joins the repository", () => {
  const projects: ProjectView[] = [
    { key: "/src/app", label: "app", title: "/src/app", workspaces: [ws(1, [pane(1, { at: 10 })], {}, "app")] },
    { key: "", label: "other", title: "", workspaces: [ws(2, [pane(2, { cwd: "/src/app/web", agent: null })], {}, "web"), ws(3, [pane(3, { cwd: "/src/apple" })], {}, "apple")] },
  ];
  assert.deepEqual(threadList(projects, opts()).map((g) => [g.label, g.count]), [["app", 2], ["apple", 1]]);
});

test("sorting: recent activity, needs you first, or by name", () => {
  const projects: ProjectView[] = [
    {
      key: "/src/app",
      label: "app",
      title: "",
      workspaces: [
        ws(1, [pane(1, { title: "beta", at: 30 })], { name: "x1" }, "app"),
        ws(2, [pane(2, { title: "Alpha", state: "needs", at: 10 })], {}, "app"),
        ws(3, [pane(3, { title: "gamma", state: "done", at: 20 })], {}, "app"),
      ],
    },
  ];
  const ids = (sort: string) => threadList(projects, opts({ group: "none", sort })).flatMap((g) => g.blocks.flatMap((b) => b.threads.map((t) => t.pane.id)));
  assert.deepEqual(ids("recent"), [1, 3, 2]);
  assert.deepEqual(ids("needs"), [2, 3, 1]);
  assert.deepEqual(ids("name"), [2, 1, 3]);
});

test("helpers nest under their thread, across workspaces, and settled threads stay apart", () => {
  const lead = pane(1, { at: 1 });
  const helper = pane(2, { parent: 1, state: "working" });
  const other = pane(3, { parent: 1, cwd: "/elsewhere" });
  const settled = pane(4, { settled: true });
  const projects: ProjectView[] = [
    { key: "/src/app", label: "app", title: "", workspaces: [ws(1, [lead, helper, settled], {}, "app")] },
    { key: "", label: "other", title: "", workspaces: [ws(2, [other], {}, "elsewhere")] },
  ];
  const [app, elsewhere] = threadList(projects, opts());
  assert.deepEqual(app.blocks[0].threads.map((t) => [t.pane.id, t.helpers.map((h) => h.pane.id)]), [[1, [2, 3]]]);
  assert.equal(app.count, 3);
  assert.equal(app.activity, "working");
  assert.deepEqual(app.settled.map((s) => s.pane.id), [4]);
  // The helper's own workspace still exists for its actions, with nothing listed.
  assert.equal(elsewhere.count, 0);
});

test("a helper list opens by hand, else while a helper works or needs you", () => {
  const p = pane(7);
  assert.equal(helpersOpen(p, [{ state: "done" }], {}), false);
  assert.equal(helpersOpen(p, [{ state: "working" }], {}), true);
  assert.equal(helpersOpen(p, [{ state: "needs" }], { 7: false }), false);
  assert.equal(helpersOpen(p, [{ state: "done" }], { 7: true }), true);
});

test("pets are not listed again as sub-agents, plain helpers are", () => {
  const w = ws(1, [pane(1)]);
  const item = (p: PaneMeta, helpers: ThreadItem[] = []): ThreadItem => ({ pane: p, ws: w, helpers });
  const pet = (id: number, handle: string) =>
    pane(id, { parent: 1, agent: { ...pane(id).agent!, profile: { handle, name: handle } } as PaneMeta["agent"] });
  // Only pets: no fold at all, not an empty "0 sub-agents".
  assert.deepEqual(subHelpers(item(pane(1), [item(pet(2, "tock")), item(pet(3, "hoot"))])), []);
  // A plain helper stays; a helper a pet started is listed in the pet's stead.
  const thread = item(pane(1), [item(pet(2, "tock"), [item(pane(5, { parent: 2 }))]), item(pane(4, { parent: 1 }))]);
  assert.deepEqual(subHelpers(thread).map((h) => h.pane.id), [5, 4]);
});

test("the sidebar counts only those helpers and shows a waiting pet on the row", () => {
  const src = readFileSync(new URL("../src/sidebar.tsx", import.meta.url), "utf8");
  assert.match(src, /const helpers = subHelpers\(t\);\s*const total = helpers\.length \+ native\.length;/);
  assert.doesNotMatch(src, /t\.helpers\.length \+ native/);
  assert.match(src, /petsNeeding\(petList\)/);
  assert.match(src, /waiting\.length \? rowLook\(pane, "needs"\)/);
});

test("prefs read back, with nonsense falling back to the defaults", () => {
  assert.deepEqual(readPrefs('{"group":"folder","sort":"name","closed":["repo:/a",3],"subs":{"4":true,"5":"x"}}'), {
    group: "folder",
    sort: "name",
    closed: ["repo:/a"],
    subs: { 4: true },
  });
  for (const raw of [null, "", "{", "[]", '"x"', '{"group":"nope","sort":1}']) {
    const prefs = readPrefs(raw);
    assert.equal(prefs.group, "project");
    assert.equal(prefs.sort, "recent");
  }
  assert.deepEqual(toggleKey(["a"], "a"), []);
  assert.deepEqual(toggleKey(["a"], "b"), ["a", "b"]);
});

test("last activity and its short time", () => {
  const p = pane(1, { at: 100 });
  assert.equal(lastActive(p), 100_000);
  const now = new Date(2026, 11, 8, 12, 0).getTime();
  assert.equal(ago(0, now), "");
  assert.equal(ago(now - 20_000, now), "now");
  assert.equal(ago(now - 4 * 60_000, now), "4m");
  assert.equal(ago(now - 3 * 3600_000, now), "3h");
  assert.equal(ago(new Date(2026, 11, 7, 9).getTime(), now), "Mon");
  assert.equal(ago(new Date(2026, 10, 20).getTime(), now), "20 Nov");
});
