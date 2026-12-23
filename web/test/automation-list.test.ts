import assert from "node:assert/strict";
import test from "node:test";

import {
  automations,
  cronWords,
  kindCounts,
  recentRuns,
  scheduleLine,
  shows,
  watcherLine,
} from "../src/automation-list.ts";
import type { ScheduleMeta, WatcherMeta } from "../src/protocol.ts";

const NOW = new Date(2027, 0, 13, 8, 30).getTime();
const HOUR = 60 * 60 * 1000;

function schedule(over: Partial<ScheduleMeta> = {}): ScheduleMeta {
  return {
    id: 1,
    rev: 1,
    name: "Morning PR digest",
    cron: "0 8 * * 1-5",
    preset: "sonnet",
    prompt: "Summarise the open pull requests.\nKeep it short.",
    cwd: "/work/harbor",
    enabled: true,
    next_run: NOW + 2 * HOUR,
    runs: [],
    ...over,
  } as ScheduleMeta;
}

function watcher(over: Partial<WatcherMeta> = {}): WatcherMeta {
  return {
    id: 2,
    rev: 3,
    name: "Bug issues to PRs",
    enabled: true,
    source: { type: "github_issues", repo: "org/harbor" },
    filter: { authors: ["you", "mara-k"], labels: ["bug"] },
    action: { preset: "opus", cwd: "/work/harbor", prompt: "Fix it in its own branch.\n\n{{title}}\n{{body}}", worktree: true },
    gate: "ask",
    limits: { max_concurrent: 1, max_minutes: 60, max_subagents: 3 },
    result: { kind: "pr", review: true },
    interval_secs: 120,
    ignored: 1,
    items: [],
    ...over,
  } as WatcherMeta;
}

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const run = (status: ScheduleMeta["runs"][number]["status"], at = NOW - HOUR, over: Partial<ScheduleMeta["runs"][number]> = {}) =>
  ({ id: 1, schedule: 1, scheduled_ms: at, started_ms: at, status, ...over });
const item = (status: WatcherMeta["items"][number]["status"], at = NOW - HOUR, over: Partial<WatcherMeta["items"][number]> = {}) =>
  ({ id: 1, status, title: "#418 Upload stalls", prompt: "", created_ms: at, ...over });

test("a schedule and a watcher read as one list, schedules first", () => {
  const list = automations([schedule()], [watcher()], NOW);
  assert.deepEqual(list.map((a) => a.key), ["s1", "w2"]);
  const [s, w] = list;
  assert.equal(s.trigger, "time");
  assert.equal(s.icon, "clock");
  assert.equal(s.run, "Run now");
  assert.equal(w.trigger, "event");
  assert.equal(w.icon, "github");
  assert.equal(w.nextLabel, "Checks");
  assert.equal(w.next, "every 2 min");
  assert.equal(w.run, "Check now");
});

test("row descriptions: when a schedule runs, what starts a watcher and how it ends", () => {
  assert.equal(scheduleLine({ cron: "0 2 * * *" }), "Every day at 02:00");
  assert.equal(scheduleLine({ cron: "30 7 * * 1-5" }), "Weekdays at 07:30");
  assert.equal(scheduleLine({ cron: "0 16 * * 5" }), "Fridays at 16:00");
  assert.equal(scheduleLine({ cron: "", once: "2027-12-20T09:00" }), "Once, 2027-12-20 at 09:00");
  assert.equal(scheduleLine({ cron: "", once: "2027-12-20T09:00", done: true }), "Ran once, 2027-12-20 at 09:00");
  const line = (over: Partial<WatcherMeta>) => watcherLine(watcher({ gate: "auto", ...over }));
  assert.equal(line({}), "Issues labelled bug on org/harbor · opens a PR");
  assert.equal(line({ gate: "ask" }), "Issues labelled bug on org/harbor · opens a PR · asks first");
  assert.equal(line({ filter: { authors: [], labels: [] }, result: { kind: "none", review: false } }), "New issues on org/harbor");
  assert.equal(line({ source: { type: "github_ci", repo: "org/harbor" } }), "CI fails on org/harbor · opens a PR");
  assert.equal(line({ source: { type: "github_issues", repo: "org/api" }, result: { kind: "comment", review: true } }), "Issues labelled bug on org/api · comments");
  assert.equal(line({ source: { type: "files", dir: "/work/fieldnotes/notes/incidents/", pattern: "*.md" }, result: { kind: "none", review: false } }), "New files in notes/incidents/*.md");
  assert.equal(line({ source: { type: "mail", dir: "/home/me/Maildir/support" }, result: { kind: "notify", review: false } }), "Mail in support · tells you");
  assert.equal(line({ source: { type: "webhook" }, result: { kind: "none", review: false } }), "Its webhook is called");
  assert.equal(line({ source: { type: "schedule", cron: "0 9 * * 1" }, result: { kind: "none", review: false } }), "Mondays at 09:00");
});

test("next lines: the next run, how often it checks, or paused", () => {
  const next = (over: Partial<ScheduleMeta>) => automations([schedule(over)], null, NOW)[0].nextLine;
  assert.equal(next({}), `Next ${time(NOW + 2 * HOUR)}`);
  assert.equal(next({ next_run: NOW + 24 * HOUR }), `Next tomorrow ${time(NOW + 24 * HOUR)}`);
  assert.equal(next({ enabled: false }), "Paused");
  assert.equal(next({ next_run: undefined }), "No next run");
  assert.equal(next({ once: "2027-01-12T09:00", done: true }), "Ran once");
  const checks = (over: Partial<WatcherMeta>) => automations(null, [watcher(over)], NOW)[0].nextLine;
  assert.equal(checks({}), "Checks every 2 min");
  assert.equal(checks({ interval_secs: undefined }), "Checks soon");
  assert.equal(checks({ interval_secs: undefined, last_poll: NOW - HOUR }), `Checked ${time(NOW - HOUR)}`);
  assert.equal(checks({ enabled: false }), "Paused");
  assert.equal(checks({ source: { type: "webhook" } }), "Waits for its webhook");
  assert.equal(checks({ source: { type: "mcp" } }), "Waits for a task");
});

test("last lines: what the last run did, in its state's colour", () => {
  const last = (over: Partial<ScheduleMeta>) => automations([schedule(over)], null, NOW)[0];
  assert.equal(last({}).last, null);
  assert.equal(last({}).never, "Never ran");
  const done = last({ runs: [run("done")] }).last!;
  assert.equal(done.text, `Done ${time(NOW - HOUR)}`);
  assert.equal(done.outcome.tone, "done");
  const failed = last({ runs: [run("failed", NOW - HOUR, { reason: "the agent stopped" })] }).last!;
  assert.equal(failed.text, `Failed ${time(NOW - HOUR)}`);
  assert.equal(failed.outcome.tone, "bad");
  assert.equal(failed.title, "the agent stopped");
  const running = last({ runs: [run("running")] }).last!;
  assert.equal(running.text, `Fired ${time(NOW - HOUR)} · running`);
  assert.equal(running.outcome.spin, true);
  assert.equal(last({ runs: [run("done", NOW - 24 * HOUR)] }).last!.text, `Done yesterday ${time(NOW - 24 * HOUR)}`);

  const w = (over: Partial<WatcherMeta>) => automations(null, [watcher(over)], NOW)[0];
  assert.equal(w({}).never, "Nothing yet");
  const waiting = w({ items: [item("done", NOW - 2 * HOUR), item("pending")] }).last!;
  assert.equal(waiting.text, `Fired ${time(NOW - HOUR)} · needs you`);
  assert.equal(waiting.outcome.tone, "need");
  const broken = w({ error: "gh failed: not logged in", items: [item("done")] }).last!;
  assert.equal(broken.text, "Check failed");
  assert.equal(broken.outcome.tone, "bad");
  assert.equal(broken.title, "gh failed: not logged in");
});

test("a paused automation is dimmed and its last run reads neutral", () => {
  const [on, off] = automations([schedule({ runs: [run("failed")] }), schedule({ id: 4, enabled: false, runs: [run("failed")] })], [], NOW);
  assert.equal(on.dim, false);
  assert.equal(on.last!.outcome.tone, "bad");
  assert.equal(off.dim, true);
  assert.equal(off.last!.outcome.tone, "pause");
  assert.equal(off.last!.text, `Failed ${time(NOW - HOUR)}`);
  const [paused] = automations(null, [watcher({ enabled: false, items: [item("done")] })], NOW);
  assert.equal(paused.dim, true);
  assert.equal(paused.last!.outcome.icon, "pauseCircle");
});

test("filter counts and what each kind shows", () => {
  assert.deepEqual(kindCounts([schedule(), schedule({ id: 5 }), schedule({ id: 6 })], [watcher(), watcher({ id: 7 })]), { all: 5, schedule: 3, watcher: 2 });
  assert.deepEqual(kindCounts(null, null), { all: 0, schedule: 0, watcher: 0 });
  assert.deepEqual(kindCounts([schedule()], null), { all: 1, schedule: 1, watcher: 0 });
  assert.equal(shows("all", "schedule"), true);
  assert.equal(shows("all", "watcher"), true);
  assert.equal(shows("schedule", "watcher"), false);
  assert.equal(shows("watcher", "watcher"), true);
});

test("recent runs: the last day's runs and items, newest first", () => {
  const runs = recentRuns(
    [schedule({ name: "Nightly", runs: [run("done", NOW - 6 * HOUR, { summary: "3 patch updates" }), run("failed", NOW - 30 * HOUR)] })],
    [watcher({ name: "Triage", items: [item("pending", NOW - HOUR, { id: 9 })] })],
    NOW,
  );
  assert.deepEqual(runs.map((r) => [r.name, r.text, r.outcome.tone]), [
    ["Triage", "#418 Upload stalls · needs you", "need"],
    ["Nightly", "3 patch updates", "done"],
  ]);
  assert.equal(recentRuns(null, null, NOW).length, 0);
  const many = schedule({ runs: Array.from({ length: 12 }, (_, i) => run("done", NOW - i * 60_000, { id: i })) });
  assert.equal(recentRuns([many], null, NOW).length, 8);
});

test("cron lines in words", () => {
  assert.equal(cronWords("0 8 * * 1-5"), "every weekday at 08:00");
  assert.equal(cronWords("30 7 * * 1,4"), "Mondays and Thursdays at 07:30");
  assert.equal(cronWords("*/15 * * * *"), "every 15 minutes");
  assert.equal(cronWords("0 */2 * * *"), "every 2 hours");
  assert.equal(cronWords("0 9 1 * *"), "on the 1st of each month at 09:00");
  assert.equal(cronWords("0 9 * 1 *"), 'on "0 9 * 1 *"');
});
