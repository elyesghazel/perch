import assert from "node:assert/strict";
import { test } from "node:test";
import { FIRST_LOOK_MS, finishedFrom, greeting, homeBrief, readLooked, turnTime, writeLooked } from "../src/home-brief.ts";
import { todayEvents } from "../src/activity-feed.ts";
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
    +at("2026-12-11T10:00:00"),
  );
  assert.equal(brief.home?.pane.id, 1);
  assert.deepEqual(brief.threads.map((r) => r.pane.id), [2]);
  assert.deepEqual(brief.running, [], "a helper's run is its thread's");
});

test("Running lists working threads with nothing waiting, longest first", () => {
  const brief = homeBrief(
    projects([
      pane(1, { busy: true, meters: { turn_started_ms: 200 } }),
      pane(2, { busy: true, meters: { turn_started_ms: 100 } }),
      pane(3, { busy: true, pending: [ask(5)] }),
      pane(4, { busy: false }),
    ]),
    +at("2026-12-11T10:00:00"),
  );
  assert.deepEqual(brief.running.map((r) => r.pane.id), [2, 1]);
});

test("Finished keeps turns that ended since you looked, whatever the hour, newest first (#315)", () => {
  const ms = (t: string) => +at(t);
  const looked = ms("2026-12-11T09:40:00");
  const brief = homeBrief(
    projects([
      pane(1, { finished_ms: ms("2026-12-11T14:00:00") }),
      pane(2, { finished_ms: ms("2026-12-11T10:30:00") }),
      pane(3, { finished_ms: ms("2026-12-11T09:00:00") }),
      pane(4, { finished_ms: looked }),
      pane(5, { finished_ms: ms("2026-12-11T15:00:00"), busy: true }),
    ]),
    looked,
  );
  assert.deepEqual(brief.finished.map((r) => r.pane.id), [1, 2], "an afternoon turn counts; one before the look, or running again, does not");
  // Looking again moves the window on: the same threads are gone.
  assert.deepEqual(homeBrief(projects([pane(1, { finished_ms: ms("2026-12-11T14:00:00") })]), ms("2026-12-11T14:05:00")).finished, []);
});

test("the last look is kept per client, and a first visit covers the last day", () => {
  const store = new Map<string, string>();
  const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.equal(readLooked(fake), null);
  assert.equal(finishedFrom(null, 10 * FIRST_LOOK_MS), 9 * FIRST_LOOK_MS);
  writeLooked(fake, 1_765_000_000_000);
  assert.equal(readLooked(fake), 1_765_000_000_000);
  assert.equal(finishedFrom(readLooked(fake), 1_765_000_100_000), 1_765_000_000_000);
  store.set("perch.homeLooked", "junk");
  assert.equal(readLooked(fake), null);
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  assert.equal(readLooked(broken), null);
  assert.doesNotThrow(() => writeLooked(broken, 5));
});

test("Activity today keeps the events since midnight", () => {
  const ev = (key: string, t: string) => ({ key, pane: 1, kind: "finished" as const, at: +at(t) });
  const events = [ev("a", "2026-12-11T13:00:00"), ev("b", "2026-12-11T00:10:00"), ev("c", "2026-12-10T23:50:00")];
  assert.deepEqual(todayEvents(events, +at("2026-12-11T14:00:00")).map((e) => e.key), ["a", "b"]);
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
