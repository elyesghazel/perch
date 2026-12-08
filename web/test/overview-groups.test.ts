import assert from "node:assert/strict";
import { test } from "node:test";
import type { Activity, ProjectView } from "../src/model.ts";
import type { AgentMeta, PaneMeta, ScheduleMeta, WatcherMeta } from "../src/protocol.ts";
import { automationLine, groupOf, overviewGroups, planProgress } from "../src/overview-groups.ts";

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

const pane = (id: number, over: Partial<PaneMeta> = {}): PaneMeta =>
  ({ id, title: `t${id}`, name: null, cwd: "/src/app", parent: null, ring: null, agent: agent(), ...over }) as PaneMeta;

const project = (key: string, nodes: { pane: PaneMeta; depth: number }[]): ProjectView =>
  ({ key, label: "app", title: "app", workspaces: [{ ws: { id: 1 }, label: "w", activity: "idle", agents: nodes }] }) as unknown as ProjectView;

test("states go in Needs you, Running or Done; idle ones stay out", () => {
  const groups = (["needs", "working", "parked", "done", "exited", "idle"] as Activity[]).map(groupOf);
  assert.deepEqual(groups, ["needs", "running", "running", "done", "done", null]);
});

test("threads are grouped, settled and idle ones counted, not listed", () => {
  const states: Record<number, Activity> = { 1: "needs", 2: "working", 3: "done", 4: "idle", 5: "done" };
  const out = overviewGroups(
    [
      project("repo:/src/app", [
        { pane: pane(1), depth: 0 },
        { pane: pane(2), depth: 0 },
        { pane: pane(3), depth: 0 },
        { pane: pane(4), depth: 0 },
        { pane: pane(5, { agent: agent({ settled: true }) }), depth: 0 },
      ]),
    ],
    (p) => states[p.id],
  );
  assert.deepEqual([out.needs, out.running, out.done].map((g) => g.map((i) => i.pane.id)), [[1], [2], [3]]);
  assert.equal(out.idle, 1);
  assert.equal(out.settled, 1);
  assert.equal(out.needs[0].where, "app");
});

test("a helper is listed only while it needs you, under its thread", () => {
  const states: Record<number, Activity> = { 1: "working", 2: "needs", 3: "working" };
  const out = overviewGroups(
    [
      project("", [
        { pane: pane(1), depth: 0 },
        { pane: pane(2, { parent: 1 }), depth: 1 },
        { pane: pane(3, { parent: 1 }), depth: 1 },
      ]),
    ],
    (p) => states[p.id],
  );
  assert.deepEqual(out.needs.map((i) => [i.pane.id, i.parent?.id, i.where]), [[2, 1, "app"]]);
  assert.deepEqual(out.running.map((i) => i.pane.id), [1]);
});

test("a chat runs in no folder; running threads list parked ones last", () => {
  const states: Record<number, Activity> = { 1: "parked", 2: "working", 3: "working" };
  const meters = (ms: number) => agent({ meters: { turn_started_ms: ms } as AgentMeta["meters"] });
  const out = overviewGroups(
    [
      project("chats:", [
        { pane: pane(1, { agent: meters(1) }), depth: 0 },
        { pane: pane(2, { agent: meters(30) }), depth: 0 },
        { pane: pane(3, { agent: meters(20) }), depth: 0 },
      ]),
    ],
    (p) => states[p.id],
  );
  assert.deepEqual(out.running.map((i) => i.pane.id), [3, 2, 1]);
  assert.equal(out.running[0].where, "No folder");
});

test("plan progress counts the completed steps", () => {
  const items = [{ status: "completed" }, { status: "in_progress" }, { status: "pending" }];
  const p = pane(1, { agent: agent({ plan: { items, updated_ms: 0 } as unknown as AgentMeta["plan"] }) });
  assert.deepEqual(planProgress(p), { done: 1, total: 3 });
  assert.equal(planProgress(pane(2)), null);
});

test("the automation line has the next run and the newest one", () => {
  const schedules = [
    { name: "nightly", enabled: true, next_run: 500, runs: [{ started_ms: 100 }] },
    { name: "off", enabled: false, next_run: 50, runs: [] },
    { name: "weekly", enabled: true, next_run: 900, runs: [] },
  ] as unknown as ScheduleMeta[];
  const watchers = [{ name: "prs", items: [{ created_ms: 300 }, { created_ms: 200 }] }] as unknown as WatcherMeta[];
  assert.deepEqual(automationLine(schedules, watchers), { next: { name: "nightly", at: 500 }, last: { name: "prs", at: 300 } });
  assert.equal(automationLine([], null), null);
});
