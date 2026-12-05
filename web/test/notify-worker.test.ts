import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("the service worker shows a silent push without any app window", async () => {
  const handlers = new Map<string, (event: unknown) => void>();
  const shown: [string, NotificationOptions][] = [];
  runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
    self: {
      addEventListener: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler),
      registration: {
        showNotification: async (title: string, options: NotificationOptions) => {
          shown.push([title, options]);
        },
      },
    },
  });
  const push = handlers.get("push");
  assert.ok(push);
  let delivery: Promise<void> | undefined;
  push({
    data: { json: () => ({ title: "Agent finished", body: "Done", pane: 7, silent: true }) },
    waitUntil: (promise: Promise<void>) => {
      delivery = promise;
    },
  });
  assert.ok(delivery, "the push event keeps its worker alive for delivery");
  await delivery;
  assert.equal(shown.length, 1);
  assert.equal(shown[0][0], "Agent finished");
  assert.equal(shown[0][1].body, "Done");
  assert.equal(shown[0][1].tag, "perch-pane-7");
  assert.equal(shown[0][1].silent, true);
});
