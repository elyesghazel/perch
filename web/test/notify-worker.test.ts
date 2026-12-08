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

/** The worker with stand-ins for its clients, and what it did. */
function worker(windows: { url: string; focus?: () => Promise<unknown> }[]) {
  const handlers = new Map<string, (event: unknown) => void>();
  const opened: string[] = [];
  const posted: unknown[] = [];
  const focused: string[] = [];
  const clients = windows.map((w) => ({
    url: w.url,
    postMessage: (message: unknown) => posted.push(message),
    focus: async () => {
      focused.push(w.url);
      return w.focus?.();
    },
  }));
  runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
    URL,
    self: {
      location: { origin: "https://perch.example.com" },
      addEventListener: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler),
      clients: {
        matchAll: async () => clients,
        openWindow: async (url: string) => {
          opened.push(url);
        },
      },
    },
  });
  const click = async (data: unknown) => {
    let done: Promise<unknown> | undefined;
    let closed = false;
    handlers.get("notificationclick")!({
      notification: { data, close: () => (closed = true) },
      waitUntil: (promise: Promise<unknown>) => {
        done = promise;
      },
    });
    assert.ok(closed);
    await done;
  };
  return { click, opened, posted, focused };
}

test("a tap with perch closed starts it at the thread's link", async () => {
  const w = worker([]);
  await w.click({ pane: 12, env: "home-pc" });
  assert.deepEqual(w.opened, ["/#open=12&env=home-pc"]);
  const other = worker([{ url: "https://elsewhere.example.com/" }]);
  await other.click({ pane: 3, env: null });
  assert.deepEqual(other.opened, ["/#open=3"]);
  assert.deepEqual(other.posted, []);
  const bare = worker([]);
  await bare.click({ pane: null });
  assert.deepEqual(bare.opened, ["/"]);
});

test("a tap with perch open tells that window and brings it up", async () => {
  const w = worker([{ url: "https://perch.example.com/" }]);
  await w.click({ pane: 12, env: "home-pc" });
  // The message comes from the worker's realm: compare it as JSON.
  assert.equal(JSON.stringify(w.posted), JSON.stringify([{ t: "perch-open", pane: 12, env: "home-pc" }]));
  assert.deepEqual(w.focused, ["https://perch.example.com/"]);
  assert.deepEqual(w.opened, []);
});

test("a window that refuses focus is opened through the link", async () => {
  const w = worker([
    {
      url: "https://perch.example.com/",
      focus: async () => {
        throw new Error("not allowed");
      },
    },
  ]);
  await w.click({ pane: 5, env: "a b" });
  assert.equal(w.posted.length, 1);
  assert.deepEqual(w.opened, ["/#open=5&env=a%20b"]);
});
