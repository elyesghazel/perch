import assert from "node:assert/strict";
import test from "node:test";

import type { ScheduleSpec } from "../src/protocol.ts";
import { buildSpec, describeTiming, type FormState, initialForm, localStamp, splitOnce, threadChoices } from "../src/schedule-form.ts";

const NOW = new Date(2027, 0, 15, 8, 0);
const blank: ScheduleSpec = { name: "n", cron: "0 9 * * *", preset: "claude", prompt: "check", cwd: "/work", enabled: true };
const form = (over: Partial<FormState> = {}): FormState => ({ ...initialForm(blank, "claude"), ...over });

test("a repeating schedule to a new agent keeps today's shape", () => {
  const spec = buildSpec(form({ when: "weekdays", time: "07:30" }), NOW);
  assert.deepEqual(spec, { id: undefined, rev: undefined, name: "n", cron: "30 7 * * 1-5", preset: "claude", prompt: "check", cwd: "/work", enabled: true });
});

test("once sends the local date and time and no cron", () => {
  const spec = buildSpec(form({ timing: "once", date: "2027-01-16", onceTime: "9:05" }), NOW) as ScheduleSpec;
  assert.equal(spec.once, "2027-01-16T09:05");
  assert.equal(spec.cron, "");
});

test("a past or missing once-time is refused before sending", () => {
  assert.match(buildSpec(form({ timing: "once", date: "2027-01-15", onceTime: "07:59" }), NOW) as string, /already in the past/);
  assert.match(buildSpec(form({ timing: "once", date: "2027-01-15", onceTime: "08:00" }), NOW) as string, /already in the past/);
  assert.match(buildSpec(form({ timing: "once", date: "", onceTime: "09:00" }), NOW) as string, /date/i);
  assert.match(buildSpec(form({ timing: "once", date: "2027-01-16", onceTime: "25:00" }), NOW) as string, /00:00 to 23:59/);
});

test("a thread target needs a thread and sends no folder", () => {
  assert.match(buildSpec(form({ target: "thread", thread: "" }), NOW) as string, /Pick the thread/);
  const spec = buildSpec(form({ target: "thread", thread: "a-1" }), NOW) as ScheduleSpec;
  assert.equal(spec.thread, "a-1");
  assert.equal(spec.cwd, "");
});

test("editing reads a once schedule and a thread target back", () => {
  const f = initialForm({ ...blank, cron: "", once: "2027-02-01T18:30", thread: "a-9", cwd: "" }, "claude");
  assert.equal(f.timing, "once");
  assert.equal(f.date, "2027-02-01");
  assert.equal(f.onceTime, "18:30");
  assert.equal(f.target, "thread");
  assert.equal(f.thread, "a-9");
});

test("timings read as people say them, and done shows", () => {
  assert.equal(describeTiming({ cron: "0 9 * * *" }), "Daily at 09:00");
  assert.equal(describeTiming({ cron: "", once: "2027-02-01T18:30" }), "Once 2027-02-01 18:30");
  assert.equal(describeTiming({ cron: "", once: "2027-02-01T18:30" }, true), "Ran once 2027-02-01 18:30");
  assert.deepEqual(splitOnce(undefined), { date: "", time: "09:00" });
  assert.equal(localStamp(NOW), "2027-01-15T08:00");
});

test("the thread picker lists open threads, not archived ones or helpers", () => {
  const panes = [
    { title: "fix bug", agent: { id: "a" } },
    { title: "old", agent: { id: "b", archived: true } },
    { title: "helper", agent: { id: "c", profile: { handle: "x" } } },
    { title: "shell", agent: null },
  ];
  assert.deepEqual(threadChoices(panes), [{ agent: "a", label: "fix bug" }]);
  // A schedule already pointing at an archived or gone thread still shows it.
  assert.deepEqual(threadChoices(panes, "b").map((t) => t.label), ["fix bug", "old (archived)"]);
  assert.equal(threadChoices(panes, ["b"]).at(-1)?.state, "archived");
  assert.equal(threadChoices(panes, "zz").at(-1)?.label, "A thread that is gone");
});
