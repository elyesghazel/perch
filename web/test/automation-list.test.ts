import assert from "node:assert/strict";
import test from "node:test";

import {
  automations,
  CARDS_MAX,
  cronWords,
  filterAutomations,
  layoutFor,
  summaryLine,
  triggerCounts,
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

test("a schedule and a watcher read as one list, timed ones first, each in one sentence", () => {
  const list = automations([schedule()], [watcher()], NOW);
  assert.deepEqual(list.map((a) => a.key), ["s1", "w2"]);
  const [s, w] = list;
  assert.equal(s.trigger, "time");
  assert.equal(s.sentence, "Every weekday at 08:00 in harbor: summarise the open pull requests.");
  assert.equal(s.nextLabel, "Next");
  assert.equal(s.run, "Run now");
  assert.equal(w.trigger, "event");
  assert.equal(w.sentence, "When an issue labeled bug is opened in org/harbor by you and mara-k: fix it in its own branch and opens a PR. Asks before starting.");
  assert.equal(w.nextLabel, "Checks");
  assert.equal(w.next, "every 2 min");
  assert.equal(w.run, "Check now");
  assert.equal(w.icon, "needCircle");
});

test("a prompt that already says how it ends is not told twice", () => {
  const said = (prompt: string, kind: WatcherMeta["result"]["kind"]) =>
    automations(null, [watcher({ action: { ...watcher().action, prompt }, result: { kind, review: true } })], NOW)[0].sentence;
  assert.match(said("Fix it and open a PR.", "pr"), /: fix it and open a PR\. Asks/);
  assert.match(said("Answer it with a comment.", "comment"), /: answer it with a comment\. Asks/);
  assert.match(said("Find out why and tell me.", "notify"), /: find out why and tell me\. Asks/);
  assert.match(said("Find out why.", "notify"), /: find out why and tells you\. Asks/);
});

test("the ring is the state: paused, waiting, working, failed, last outcome, idle", () => {
  const ring = (w: Partial<WatcherMeta>) => automations(null, [watcher(w)], NOW)[0].ring;
  const item = (status: WatcherMeta["items"][number]["status"]) => ({ id: 1, status, title: "#44", prompt: "", created_ms: NOW });
  assert.equal(ring({}), "idle");
  assert.equal(ring({ enabled: false, items: [item("pending")] }), "off");
  assert.equal(ring({ items: [item("done"), item("pending")] }), "need");
  assert.equal(ring({ items: [item("running")] }), "work");
  assert.equal(ring({ error: "403 from GitHub" }), "bad");
  assert.equal(ring({ items: [item("done")] }), "ok");
  const run = (status: ScheduleMeta["runs"][number]["status"]) => ({ id: 1, schedule: 1, scheduled_ms: NOW, started_ms: NOW, status });
  assert.equal(automations([schedule({ runs: [run("failed")] })], null, NOW)[0].ring, "bad");
  assert.equal(automations([schedule({ runs: [run("running")] })], null, NOW)[0].last?.spin, true);
});

test("a watcher on a timer counts as at a time; a webhook waits and has no Check now", () => {
  const [timer, hook] = automations(null, [
    watcher({ id: 3, source: { type: "schedule", cron: "0 2 * * *" } }),
    watcher({ id: 4, source: { type: "webhook" }, filter: { authors: [], labels: [] } }),
  ], NOW);
  assert.equal(timer.trigger, "time");
  assert.equal(timer.next, "every day at 02:00");
  assert.equal(hook.nextLabel, "Waits");
  assert.equal(hook.run, undefined);
});

test("counts, the trigger filter and the text filter", () => {
  const list = automations([schedule(), schedule({ id: 5, name: "Nightly tests", cwd: "/work/fieldnotes" })], [watcher()], NOW);
  assert.deepEqual(triggerCounts(list), { all: 3, time: 2, event: 1 });
  assert.deepEqual(filterAutomations(list, "event", "").map((a) => a.key), ["w2"]);
  assert.deepEqual(filterAutomations(list, "all", "fieldnotes").map((a) => a.key), ["s5"]);
  assert.deepEqual(filterAutomations(list, "all", "HARBOR digest").map((a) => a.key), ["s1"]);
  assert.deepEqual(filterAutomations(list, "time", "bug"), []);
});

test("cards up to eight, the dense list past that, unless one was chosen", () => {
  assert.equal(layoutFor(CARDS_MAX, null), "cards");
  assert.equal(layoutFor(CARDS_MAX + 1, null), "list");
  assert.equal(layoutFor(20, "cards"), "cards");
  assert.equal(layoutFor(2, "list"), "list");
});

test("the summary line counts what is on, what waits and the next run", () => {
  const waiting = watcher({ items: [{ id: 1, status: "pending", title: "#44", prompt: "", created_ms: NOW }] });
  const list = automations([schedule(), schedule({ id: 6, enabled: false })], [waiting], NOW);
  const time = new Date(NOW + 2 * HOUR).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  assert.equal(summaryLine(list, NOW), `3 automations, 2 on · 1 waiting for you · next run ${time}`);
  assert.equal(summaryLine([], NOW), "None yet");
});

test("cron lines in words", () => {
  assert.equal(cronWords("0 8 * * 1-5"), "every weekday at 08:00");
  assert.equal(cronWords("30 7 * * 1,4"), "Mondays and Thursdays at 07:30");
  assert.equal(cronWords("*/15 * * * *"), "every 15 minutes");
  assert.equal(cronWords("0 */2 * * *"), "every 2 hours");
  assert.equal(cronWords("0 9 1 * *"), "on the 1st of each month at 09:00");
  assert.equal(cronWords("0 9 * 1 *"), 'on "0 9 * 1 *"');
});
