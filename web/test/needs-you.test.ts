import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { InboxItem } from "../src/model.ts";
import { needsYou, windowTitle, type WatcherAsk } from "../src/needs-you.ts";
import type { PaneMeta, PendingPermission, ProposalMeta, SecretRequestMeta } from "../src/protocol.ts";

const ask = (event: number): PendingPermission =>
  ({ request_id: `r${event}`, tool_use_id: null, tool_name: "Bash", description: null, input: {}, blocked_path: null, suggestions: [], event });
const agent = (id: number, pending: PendingPermission[], extra: Partial<NonNullable<PaneMeta["agent"]>> = {}, ring = 0) =>
  ({
    id, title: `t${id}`, state: pending.length ? "needs_input" : "idle", exited: null, parent: null,
    ring: ring ? { kind: "attention", at: { secs_since_epoch: ring, nanos_since_epoch: 0 } } : null,
    agent: { id: `a${id}`, provider: "claude", pending, busy: false, ...extra },
  }) as unknown as PaneMeta;
const item = (pane: PaneMeta): InboxItem => ({ pane, ws: { id: 1 } as InboxItem["ws"], wsLabel: "ws" });
const watcherAsk = (id: number, created: number): WatcherAsk =>
  ({ watcher: { id: 1 }, item: { id, created_ms: created, status: "pending" }, status: "pending" }) as unknown as WatcherAsk;

test("a permission in a thread, one in the Home thread and a watcher approval count 3 (#318)", () => {
  const thread = agent(1, [ask(5)], {}, 100);
  const home = agent(2, [ask(7)], { home: true }, 200);
  const needs = needsYou({
    agents: [thread, home],
    items: [item(thread), item(home)],
    secrets: null,
    proposals: null,
    approvals: [watcherAsk(9, 50_000)],
  });
  assert.equal(needs.length, 3);
  assert.deepEqual(needs.map((n) => n.kind), ["watcher", "permission", "permission"]);
  assert.equal(windowTitle(needs.length), "(3) perch");
  assert.equal(windowTitle(0), "perch");
});

test("a request counts even when its ring was seen, and once per request", () => {
  const seen = agent(1, [ask(1), ask(2)]);
  const needs = needsYou({ agents: [seen], items: [], secrets: [], proposals: [], approvals: [] });
  assert.deepEqual(needs.map((n) => n.key), ["p:1:1", "p:1:2"]);
});

test("every kind is listed, oldest first, and a secret stands in for its thread's item (#314)", () => {
  const parked = agent(1, [], { limit: { provider: "claude" } as never }, 30);
  const asking = agent(2, [], {}, 10);
  const terminal = { ...agent(3, []), agent: undefined, ring: { kind: "attention", at: { secs_since_epoch: 20, nanos_since_epoch: 0 } } } as unknown as PaneMeta;
  const secret = { id: 4, pane: 2, created_ms: 40_000 } as SecretRequestMeta;
  const proposal = { id: 5, created_ms: 5_000 } as ProposalMeta;
  const needs = needsYou({
    agents: [parked, asking],
    items: [item(parked), item(asking), item(terminal)],
    secrets: [secret],
    proposals: [proposal],
    approvals: [watcherAsk(6, 60_000)],
  });
  assert.deepEqual(needs.map((n) => n.kind), ["proposal", "terminal", "thread", "secret", "watcher"]);
});

test("the sidebar badge, the phone Overview tab and the title read the same count (#318)", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /document\.title = windowTitle\(inboxCount\)/);
  assert.match(app, /needs: inboxCount,/);
  assert.match(app, /const inboxCount = needs\.length;/);
  const side = readFileSync(new URL("../src/sidebar.tsx", import.meta.url), "utf8");
  assert.match(side, /const waiting = props\.needs;/);
  // The status bar has the environment and the connection only.
  const bar = app.slice(app.indexOf('<footer className="statusbar">'), app.indexOf("</footer>"));
  assert.ok(!bar.includes("st-count") && !bar.includes("Next automation"));
});
