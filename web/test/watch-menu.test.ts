import { deepEqual, equal } from "node:assert/strict";
import { test } from "node:test";
import type { ScheduleMeta, WatcherMeta } from "../src/protocol.ts";
import { scheduleMenu, watcherMenu } from "../src/watch-menu.ts";

test("watcher context menu uses the available trigger and sends the selected action", async () => {
  const calls: string[] = [];
  const actions = {
    edit: () => { calls.push("edit"); },
    remove: () => { calls.push("remove"); },
    run: async () => { calls.push("run"); },
    enable: async (enabled: boolean) => { calls.push(String(enabled)); },
  };
  const watcher = { enabled: true, source: { type: "files", dir: "/tmp" } } as WatcherMeta;
  const items = watcherMenu(watcher, true, actions);
  deepEqual(items.map((item) => item.label), ["Run now", "Pause", "Edit", "Delete"]);
  for (const item of items) await item.run();
  deepEqual(calls, ["run", "false", "edit", "remove"]);
  equal(watcherMenu({ ...watcher, source: { type: "webhook" } }, true, actions)[0].disabled, true);
  deepEqual(scheduleMenu({ enabled: false } as ScheduleMeta, true, actions).map((item) => item.label),
    ["Run now", "Resume", "Edit", "Delete"]);
  equal(scheduleMenu({ enabled: false } as ScheduleMeta, false, actions).every((item) => item.disabled), true);
});
