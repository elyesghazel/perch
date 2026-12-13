import assert from "node:assert/strict";
import test from "node:test";

import { automationPaletteItems } from "../src/automation-palette.ts";
import { automations } from "../src/automation-list.ts";
import { draftItem, scoped } from "../src/palette-order.ts";
import type { ScheduleMeta, WatcherMeta } from "../src/protocol.ts";

const NOW = new Date(2027, 0, 13, 8, 30).getTime();
const list = automations(
  [{ id: 1, rev: 1, name: "Morning PR digest", cron: "0 8 * * 1-5", preset: "sonnet", prompt: "Summarise the open PRs", cwd: "/work/harbor", enabled: true, runs: [] } as ScheduleMeta],
  [{
    id: 2, rev: 1, name: "Bug issues to PRs", enabled: true,
    source: { type: "github_issues", repo: "org/harbor" }, filter: { authors: ["you"], labels: ["bug"] },
    action: { preset: "opus", cwd: "/work/harbor", prompt: "Fix it", worktree: true }, gate: "ask",
    limits: { max_concurrent: 1, max_minutes: 60, max_subagents: 3 }, result: { kind: "pr", review: true },
    interval_secs: 120, ignored: 0, items: [],
  } as WatcherMeta, {
    id: 3, rev: 1, name: "Deploy failed", enabled: true, source: { type: "webhook" }, filter: { authors: [], labels: [] },
    action: { preset: "opus", cwd: "/work/tidewater", prompt: "Find out why", worktree: false }, gate: "auto",
    limits: { max_concurrent: 1, max_minutes: 60, max_subagents: 3 }, result: { kind: "notify", review: false },
    ignored: 0, items: [],
  } as WatcherMeta],
  NOW,
);

function items(calls: string[] = [], canCreate = true) {
  return automationPaletteItems(list, {
    describe: () => calls.push("describe"),
    byHand: () => calls.push("hand"),
    open: (a) => calls.push(`open ${a.key}`),
    run: (a) => calls.push(`run ${a.key}`),
    view: () => calls.push("view"),
  }, { canCreate });
}

test("Describe, by hand, a Run row per runnable automation, each by name, and the view", () => {
  const all = items();
  assert.deepEqual(all.map((i) => i.id), [
    "describe-automation", "new-automation",
    "run-s1", "run-w2",
    "automation-s1", "automation-w2", "automation-w3",
    "automations",
  ]);
  assert.equal(all.find((i) => i.id === "automations")?.hint, "3 automations");
  assert.equal(all.find((i) => i.id === "run-w2")?.label, "Run Bug issues to PRs now");
  // A webhook cannot be checked: no Run row.
  assert.ok(!all.some((i) => i.id === "run-w3"));
  // Without a daemon that saves, nothing new is offered.
  assert.deepEqual(items([], false).slice(0, 1).map((i) => i.id), ["run-s1"]);
});

test("each entry runs its action", () => {
  const calls: string[] = [];
  for (const i of items(calls)) i.run();
  assert.deepEqual(calls, ["describe", "hand", "run s1", "run w2", "open s1", "open w2", "open w3", "view"]);
});

test("Describe is found by the words people think of", () => {
  const all = items();
  for (const query of ["watcher", "every morning", "remind", "when my pr", "cron", "schedule", "describe"]) {
    assert.equal(scoped(all, query)[0]?.id, "describe-automation", query);
  }
  assert.ok(scoped(all, "digest").some((i) => i.id === "automation-s1"));
});

test("a sentence that reads like a rule offers a draft first; other text does not", () => {
  const row = {
    read: (text: string) => (/^(every|when)\b/i.test(text) ? "At a time · every day at 08:00" : null),
    run: () => {},
  };
  const item = draftItem("every day at 8 check the backups", row);
  assert.equal(item?.id, "draft-automation");
  assert.equal(item?.label, "Draft an automation from this");
  assert.equal(item?.note, "At a time · every day at 08:00");
  assert.equal(draftItem("open settings", row), null);
  assert.equal(draftItem(">pause", row), null);
  assert.equal(draftItem("   ", row), null);
});
