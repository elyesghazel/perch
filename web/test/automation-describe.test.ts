import assert from "node:assert/strict";
import test from "node:test";

import { draftSchedule, draftWatcher, mustAsk, pickPreset, readBack, readDetail, readSentence, triggerWords, watcherMissing } from "../src/automation-describe.ts";

// A Wednesday morning.
const NOW = new Date(2027, 0, 13, 8, 30);
const folders = [
  { name: "harbor", path: "/work/harbor" },
  { name: "tidewater", path: "/work/tidewater" },
  { name: "fieldnotes", path: "/work/fieldnotes" },
];
const read = (text: string) => readSentence(text, { now: NOW, folders });

test("every weekday at 8 is a time trigger with its cron, folder and prompt", () => {
  const r = read("every weekday at 8 summarise the open PRs in harbor");
  assert.equal(r.trigger, "time");
  assert.equal(r.cron, "0 8 * * 1-5");
  assert.equal(r.when, "every weekday at 08:00");
  assert.equal(r.folder?.path, "/work/harbor");
  assert.equal(r.action, "Summarise the open PRs");
  assert.equal(r.name, "Summarise the open PRs");
  assert.equal(r.rule, true);
  assert.equal(readBack(r), "Reads as an automation that starts at a set time");
  assert.equal(readDetail(r), "At a time · every weekday at 08:00 · in harbor");
});

test("times: am/pm, minutes, noon, parts of the day", () => {
  assert.equal(read("every day at 9:30pm check the backups").cron, "30 21 * * *");
  assert.equal(read("daily at 07.15 run the tests").cron, "15 7 * * *");
  assert.equal(read("every day at noon post the menu").cron, "0 12 * * *");
  assert.equal(read("every morning summarise open PRs").cron, "0 8 * * *");
  assert.equal(read("Every night at 02:00, run the test suite in fieldnotes").cron, "0 2 * * *");
  assert.equal(read("nightly run the test suite").cron, "0 2 * * *");
});

test("weekdays, lists of days, weekly, monthly, hourly and every N minutes", () => {
  assert.equal(read("every monday at 7 list outdated packages").cron, "0 7 * * 1");
  assert.equal(read("Mondays and Thursdays at 10:00 tidy the branches").cron, "0 10 * * 1,4");
  assert.equal(read("every mon, wed and fri at 9 check the queue").cron, "0 9 * * 1,3,5");
  assert.equal(read("Fridays at 16:00 draft the changelog").when, "Fridays at 16:00");
  assert.equal(read("weekly look for stale branches").cron, "0 9 * * 1");
  assert.equal(read("on the 1st at 09:00 fix typos in the docs").cron, "0 9 1 * *");
  assert.equal(read("every hour check the deploy").cron, "0 * * * *");
  assert.equal(read("every 15 minutes check the queue").cron, "*/15 * * * *");
  assert.equal(read("every weekend at 10 water the plants").cron, "0 10 * * 0,6");
});

test("a single date or day is a one-time trigger, never in the past", () => {
  assert.equal(read("tomorrow at 9 renew the domain").once, "2027-01-14T09:00");
  assert.equal(read("Remind me Friday 09:00 to renew the domain").once, "2027-01-15T09:00");
  assert.equal(read("on 20 dec at 09:00 send the invoice").once, "2027-12-20T09:00");
  assert.equal(read("today at 8 check the build").once, "2027-01-14T08:00");
  assert.equal(read("in 30 minutes check the deploy").once, "2027-01-13T09:00");
  const r = read("Remind me Friday 09:00 to renew the domain");
  assert.equal(r.cron, undefined);
  assert.match(triggerWords(r), /^once, 2027-01-15 at 09:00$/);
});

test("a number that is not a time stays in the prompt", () => {
  const r = read("every day at 6 look at the 3 failing tests");
  assert.equal(r.cron, "0 6 * * *");
  assert.equal(r.action, "Look at the 3 failing tests");
});

test("when CI fails is an event, with its folder and agent", () => {
  const r = read("When CI fails on main in tidewater, have Codex find out why and tell me");
  assert.equal(r.trigger, "event");
  assert.equal(r.event, "github_ci");
  assert.equal(r.folder?.name, "tidewater");
  assert.equal(r.agent, "codex");
  assert.equal(r.result, "notify");
  assert.equal(r.action, "Find out why and tell me");
  assert.equal(r.name, "CI failures in tidewater");
  assert.equal(readBack(r), "Reads as an automation that starts on an event");
  assert.equal(readDetail(r), "On an event · a CI run fails · in tidewater");
});

test("an issue labeled X keeps the label, the PR and asking first", () => {
  const r = read("When someone opens an issue in harbor labeled bug, have Claude fix it in its own branch and open a PR. Ask me before starting.");
  assert.equal(r.event, "github_issues");
  assert.equal(r.label, "bug");
  assert.equal(r.agent, "claude");
  assert.equal(r.result, "pr");
  assert.equal(r.asks, true);
  assert.equal(r.name, "Bug issues in harbor");
  assert.equal(r.action, "Fix it in its own branch and open a PR. Ask me before starting.");
  assert.equal(triggerWords(r), "an issue labeled bug is opened");
  assert.equal(read("when a bug issue is opened, try a fix").label, "bug");
  assert.equal(read("whenever an issue gets the security label, triage it").label, "security");
  assert.equal(read("when an issue is opened, triage it").label, undefined);
});

test("other events: review comments, mail, files, webhooks", () => {
  assert.equal(read("When my PR gets a review comment, address it").event, "github_review_comments");
  assert.equal(read("When mail arrives in Support, draft a reply").event, "mail");
  assert.equal(read("When mail from billing lands in Receipts, file it").event, "mail");
  assert.equal(read("When a new PDF lands in fieldnotes/inbox, summarise it").event, "files");
  assert.equal(read("When the deploy webhook fires, read the log").event, "webhook");
  // An event wins over a time said in passing.
  assert.equal(read("When CI fails every morning, tell me").trigger, "event");
});

test("a question is not a rule and keeps going to Home", () => {
  const r = read("what failed last night?");
  assert.equal(r.rule, false);
  assert.equal(read("why does every build fail?").rule, false);
  assert.equal(read("fix the login bug").trigger, null);
  assert.equal(read("fix the login bug").rule, false);
});

test("no trigger: the draft opens with the whole sentence as its prompt", () => {
  const r = read("look at the flaky tests in harbor");
  assert.equal(r.trigger, null);
  assert.equal(r.action, "Look at the flaky tests in harbor");
  assert.equal(r.folder?.name, "harbor");
  assert.match(readBack(r), /prompt/);
});

test("an absolute path is a folder even when perch does not know it", () => {
  const r = read("every day at 8 tidy /srv/app/logs");
  assert.equal(r.folder?.path, "/srv/app/logs");
  assert.equal(r.folder?.name, "logs");
});

test("a timed draft carries the cron, folder and prompt, and picks the agent's preset", () => {
  const presets = ["sonnet", "codex-high"];
  const providers = { sonnet: "claude", "codex-high": "codex" };
  const r = read("every weekday at 8 have Codex summarise the open PRs in harbor");
  const preset = pickPreset(r.agent, presets, providers);
  assert.equal(preset, "codex-high");
  assert.deepEqual(draftSchedule(r, preset), {
    name: r.name,
    cron: "0 8 * * 1-5",
    once: undefined,
    preset: "codex-high",
    prompt: r.action,
    cwd: "/work/harbor",
    enabled: true,
  });
  assert.equal(pickPreset(undefined, presets, providers), "sonnet");
  assert.equal(pickPreset("codex", [], providers), "");
});

test("an event draft asks first for text other people write, and lists what is missing", () => {
  const r = read("When an issue labeled bug is opened in harbor, fix it in a branch and open a PR");
  const w = draftWatcher(r, "sonnet");
  assert.equal(w.source.type, "github_issues");
  assert.deepEqual(w.filter.labels, ["bug"]);
  assert.equal(w.gate, "ask");
  assert.equal(w.action.cwd, "/work/harbor");
  assert.equal(w.result.kind, "pr");
  assert.equal(w.action.worktree, true);
  assert.deepEqual(watcherMissing(w), ["the repository (owner/name)", "who may trigger it (GitHub logins or mail addresses)"]);
  assert.equal(mustAsk("github_ci"), false);
  assert.equal(mustAsk("mail"), true);
  // The daemon's draft keeps its source and filters; the reading names it.
  const base = { ...w, source: { type: "github_issues" as const, repo: "org/harbor" }, filter: { authors: ["mara-k"], labels: ["bug"] } };
  const merged = draftWatcher(r, "sonnet", base);
  assert.deepEqual(merged.source, { type: "github_issues", repo: "org/harbor" });
  assert.deepEqual(watcherMissing(merged), []);
});
