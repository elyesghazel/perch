import assert from "node:assert/strict";
import { test } from "node:test";
import { RENEW_EVERY, due, notePaired, renew, renewIfDue, wasPaired } from "../src/session.ts";

function memory(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  };
}

function answer(status: number, body: unknown) {
  const calls: RequestInit[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    assert.equal(url, "/session");
    calls.push(init);
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

test("a renewal posts with the cookie and starts the throttle", async () => {
  const storage = memory();
  const { fetcher, calls } = answer(200, { device: "d", idle_days: 30 });
  assert.equal(await renew(fetcher, storage, 1_000), "renewed");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].credentials, "same-origin");
  assert.equal(wasPaired(storage), true);
  assert.equal(due(storage, 1_000 + RENEW_EVERY - 1), false);
  assert.equal(due(storage, 1_000 + RENEW_EVERY), true);
  assert.equal(await renewIfDue(fetcher, storage, 2_000), null);
  assert.equal(calls.length, 1);
  // A clock set back does not stop renewal for good.
  assert.equal(due(storage, 0), true);
});

test("a loopback session is acknowledged without a cookie", async () => {
  const { fetcher } = answer(200, { session: true });
  assert.equal(await renew(fetcher, memory()), "session");
});

test("an expired pairing is told apart from a refused one", async () => {
  const storage = memory();
  assert.equal(await renew(answer(401, { error: "pairing expired", expired: true }).fetcher, storage), "expired");
  assert.equal(await renew(answer(401, { error: "missing or invalid device token" }).fetcher, storage), "refused");
  assert.equal(due(storage), true, "a failed renewal is retried");
  assert.equal(await renew(answer(403, { error: "bad origin" }).fetcher, storage), "offline");
  const unreachable = (async () => {
    throw new TypeError("network");
  }) as unknown as typeof fetch;
  assert.equal(await renew(unreachable, storage), "offline");
});

test("a live connection marks the browser as paired", () => {
  const storage = memory();
  assert.equal(wasPaired(storage), false);
  notePaired(storage);
  assert.equal(wasPaired(storage), true);
  assert.equal(due(storage), true);
});

test("broken storage is ignored", () => {
  const storage = memory();
  storage.setItem("perch.session", "{not json");
  assert.equal(wasPaired(storage), false);
  assert.equal(due(storage), true);
  assert.equal(wasPaired(undefined), false);
});
