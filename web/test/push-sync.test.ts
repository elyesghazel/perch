import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReplyResult, Request } from "../src/protocol.ts";
import { type BrowserSubscription, pushState, resyncPush } from "../src/push-sync.ts";

const KEY = "BKey";
const SUB: BrowserSubscription = { endpoint: "https://web.push.apple.com/x", p256dh: "p", auth: "a", key: KEY };

function daemon(answers: Partial<Record<string, ReplyResult>> = {}) {
  const asked: Request[] = [];
  const request = async (req: Request): Promise<ReplyResult> => {
    asked.push(req);
    const op = (req as { op: string }).op;
    if (answers[op]) return answers[op]!;
    if (op === "notify_status") return { Ok: { ok: true, push: { key: KEY, subscriptions: 0 } } };
    return { Ok: { ok: true } };
  };
  return { request, asked };
}

test("an existing subscription is handed over again on connect", async () => {
  const d = daemon();
  assert.equal(await resyncPush(d.request, async () => SUB), "sent");
  assert.deepEqual(d.asked.at(-1), { op: "push_subscribe", endpoint: SUB.endpoint, p256dh: "p", auth: "a" });
  const unknownKey = daemon();
  assert.equal(await resyncPush(unknownKey.request, async () => ({ ...SUB, key: null })), "sent");
});

test("without permission or a subscription nothing is asked", async () => {
  const d = daemon();
  assert.equal(await resyncPush(d.request, async () => null), "none");
  assert.equal(
    await resyncPush(d.request, async () => {
      throw new Error("no service worker");
    }),
    "none",
  );
  assert.deepEqual(d.asked, []);
});

test("a subscription for another key is left to Settings", async () => {
  const d = daemon();
  assert.equal(await resyncPush(d.request, async () => ({ ...SUB, key: "Old" })), "other-key");
  assert.equal(d.asked.some((r) => (r as { op: string }).op === "push_subscribe"), false);
});

test("a device the daemon refuses is left alone", async () => {
  const view = daemon({ notify_status: { Err: "insufficient scope" } });
  assert.equal(await resyncPush(view.request, async () => SUB), "refused");
  const session = daemon({ push_subscribe: { Ok: { ok: false, error: "Web Push requires a persistent device pairing" } } });
  assert.equal(await resyncPush(session.request, async () => SUB), "refused");
});

test("push is only on when the daemon took this browser's subscription", () => {
  assert.equal(pushState(true, "granted", "sent", 1), "on");
  // Permission without a subscription only covers the open page.
  assert.equal(pushState(true, "granted", "none", 0), "open-only");
  assert.equal(pushState(true, "granted", "none", 2), "open-only");
  assert.equal(pushState(true, "granted", "other-key", 1), "open-only");
  assert.equal(pushState(true, "granted", "refused", 1), "open-only");
  assert.equal(pushState(true, "granted", "sent", 0), "open-only");
  assert.equal(pushState(true, "default", "none", 3), "off");
  assert.equal(pushState(true, "denied", "none", 1), "blocked");
  assert.equal(pushState(false, "unsupported", "none", 1), "unsupported");
});
