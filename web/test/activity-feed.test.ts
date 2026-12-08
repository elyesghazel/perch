import assert from "node:assert/strict";
import { test } from "node:test";
import { type FeedState, askKind, feedStep } from "../src/activity-feed.ts";
import type { Activity } from "../src/model.ts";
import type { AgentMeta, PaneMeta, PendingPermission } from "../src/protocol.ts";

const agent = (over: Partial<AgentMeta> = {}): AgentMeta =>
  ({ id: "a", provider: "claude", permission_mode: "default", last_event: 0, busy: false, running: true, pending: [], ...over }) as AgentMeta;
const at = (secs: number) => ({ secs_since_epoch: secs, nanos_since_epoch: 0 });
const pane = (id: number, over: Partial<PaneMeta> = {}): PaneMeta =>
  ({ id, ring: null, exited: null, agent: agent(), ...over }) as PaneMeta;
const empty: FeedState = { seen: null, events: [] };

test("a ring is listed once, with its own time", () => {
  const panes = [pane(1, { ring: { kind: "done", message: "", at: at(10) } })];
  const state = () => "done" as Activity;
  const one = feedStep(empty, panes, state, 99_000);
  assert.deepEqual(one.events.map((e) => [e.pane, e.kind, e.at]), [[1, "finished", 10_000]]);
  const two = feedStep(one, panes, state, 100_000);
  assert.equal(two.events.length, 1);
});

test("what an agent waits on names the event", () => {
  const ask = (p: Partial<PendingPermission>) => askKind(p as PendingPermission);
  assert.equal(ask({ tool_name: "Bash" }), "command");
  assert.equal(ask({ tool_name: "Edit" }), "edit");
  assert.equal(ask({ tool_name: "Bash", questions: [{}] as PendingPermission["questions"] }), "question");
  assert.equal(ask({ tool_name: "WebFetch" }), "permission");
  assert.equal(askKind(undefined), "needs");
});

test("changes are listed only once seen live, newest first", () => {
  let states: Record<number, Activity> = { 1: "working", 2: "working" };
  const state = (p: PaneMeta) => states[p.id];
  // The first state is the baseline: nothing changed yet.
  let feed = feedStep(empty, [pane(1), pane(2)], state, 1000);
  assert.equal(feed.events.length, 0);
  states = { 1: "exited", 2: "working" };
  feed = feedStep(feed, [pane(1, { exited: 1 }), pane(2)], state, 2000);
  states = { 1: "exited", 2: "done" };
  feed = feedStep(feed, [pane(1, { exited: 1 }), pane(2)], state, 3000);
  assert.deepEqual(feed.events.map((e) => [e.pane, e.kind]), [[2, "finished"], [1, "failed"]]);
});

test("a new pane is a baseline, not a change", () => {
  const feed = feedStep({ seen: new Map(), events: [] }, [pane(3)], () => "done", 1000);
  assert.equal(feed.events.length, 0);
});
