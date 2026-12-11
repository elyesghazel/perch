import assert from "node:assert/strict";
import { test } from "node:test";
import { greeting, homeBrief, nightOf, turnTime } from "../src/home-brief.ts";
import type { ProjectView } from "../src/model.ts";
import type { PaneMeta } from "../src/protocol.ts";

const at = (text: string) => new Date(text);

function pane(id: number, agent: Record<string, unknown>, parent: number | null = null): PaneMeta {
  return { id, title: `t${id}`, parent, agent: { id: `a${id}`, busy: false, pending: [], ...agent } } as unknown as PaneMeta;
}

const projects = (panes: PaneMeta[]) =>
  [{ key: "/src/app", label: "app", title: "app", workspaces: [{ ws: { id: 1 }, agents: panes.map((pane) => ({ pane, depth: 0 })) }] }] as unknown as ProjectView[];

const ask = (event: number) => ({ request_id: `r${event}`, event, tool_name: "Bash" });

test("Home watches threads, never itself, helpers or archived ones (#258)", () => {
  const brief = homeBrief(
    projects([
      pane(1, { home: true, busy: true }),
      pane(2, {}),
      pane(3, { archived: true }),
      pane(4, { busy: true }, 2),
    ]),
    at("2026-12-11T10:00:00"),
  );
  assert.equal(brief.home?.pane.id, 1);
  assert.deepEqual(brief.threads.map((r) => r.pane.id), [2]);
  assert.deepEqual(brief.running, [], "a helper's run is its thread's");
});

test("Now lists working threads with nothing waiting, longest first", () => {
  const brief = homeBrief(
    projects([
      pane(1, { busy: true, meters: { turn_started_ms: 200 } }),
      pane(2, { busy: true, meters: { turn_started_ms: 100 } }),
      pane(3, { busy: true, pending: [ask(5)] }),
      pane(4, { busy: false }),
    ]),
    at("2026-12-11T10:00:00"),
  );
  assert.deepEqual(brief.running.map((r) => r.pane.id), [2, 1]);
});

test("Needs you lists every open request, oldest first", () => {
  const brief = homeBrief(
    projects([pane(1, { busy: true, pending: [ask(9)] }), pane(2, { busy: true, pending: [ask(3), ask(4)] })]),
    at("2026-12-11T10:00:00"),
  );
  assert.deepEqual(brief.pending.map((p) => [p.row.pane.id, p.request.event]), [[2, 3], [2, 4], [1, 9]]);
});

test("Finished overnight keeps turns from 18:00 to 08:00, newest first", () => {
  const ms = (t: string) => +at(t);
  const brief = homeBrief(
    projects([
      pane(1, { finished_ms: ms("2026-12-10T23:00:00") }),
      pane(2, { finished_ms: ms("2026-12-11T07:59:00") }),
      pane(3, { finished_ms: ms("2026-12-10T17:00:00") }),
      pane(4, { finished_ms: ms("2026-12-11T09:00:00") }),
      pane(5, { finished_ms: ms("2026-12-11T02:00:00"), busy: true }),
    ]),
    at("2026-12-11T10:00:00"),
  );
  assert.deepEqual(brief.finished.map((r) => r.pane.id), [2, 1]);
});

test("the night is the one before, or the one that started this evening", () => {
  const [from, to] = nightOf(at("2026-12-11T10:00:00"));
  assert.equal(from, +at("2026-12-10T18:00:00"));
  assert.equal(to, +at("2026-12-11T08:00:00"));
  const [eveningFrom] = nightOf(at("2026-12-11T21:00:00"));
  assert.equal(eveningFrom, +at("2026-12-11T18:00:00"));
});

test("turn times and greetings read like the mockup", () => {
  assert.equal(turnTime(38_000), "38s");
  assert.equal(turnTime(252_000), "4m 12s");
  assert.equal(turnTime(3_900_000), "1h 05m");
  assert.equal(turnTime(-5), "0s");
  assert.equal(greeting(at("2026-12-11T07:00:00")), "Good morning");
  assert.equal(greeting(at("2026-12-11T13:00:00")), "Good afternoon");
  assert.equal(greeting(at("2026-12-11T20:00:00")), "Good evening");
  assert.equal(greeting(at("2026-12-11T02:00:00")), "Good evening");
});
