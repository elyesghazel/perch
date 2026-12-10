import assert from "node:assert/strict";
import { test } from "node:test";
import { RENEW_EVERY, due, endedNotice, notePaired, onLocalAddress, renew, renewIfDue, wasPaired } from "../src/session.ts";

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

const localPage = { protocol: "http:", hostname: "127.0.0.1" };
const securePage = { protocol: "https:", hostname: "perch.example" };

test("a local session the daemon forgot says it ended with the daemon, not a 30-day expiry", async () => {
  const gone = answer(401, { error: "missing or invalid device token" }).fetcher;
  const text = await endedNotice(gone, memory(), 0, localPage);
  assert.match(text ?? "", /ended with the daemon/);
  assert.doesNotMatch(text ?? "", /30 days/);
});

test("a removed device off the local address does not blame the daemon or the 30 days", async () => {
  const gone = answer(401, { error: "missing or invalid device token" }).fetcher;
  const text = await endedNotice(gone, memory(), 0, securePage);
  assert.match(text ?? "", /removed/);
  assert.doesNotMatch(text ?? "", /30 days|memory/);
});

test("only a real idle expiry mentions 30 days", async () => {
  const expired = answer(401, { error: "pairing expired", expired: true }).fetcher;
  assert.match((await endedNotice(expired, memory(), 0, securePage)) ?? "", /30 days/);
});

test("a reachable session or a down daemon keeps the page reconnecting", async () => {
  assert.equal(await endedNotice(answer(200, { session: true }).fetcher, memory(), 0, localPage), null);
  assert.equal(await endedNotice(answer(200, { device: "d" }).fetcher, memory(), 0, securePage), null);
  const down = (async () => {
    throw new TypeError("network");
  }) as unknown as typeof fetch;
  assert.equal(await endedNotice(down, memory(), 0, localPage), null);
});

test("the local address is loopback over plain http only", () => {
  assert.equal(onLocalAddress(localPage), true);
  assert.equal(onLocalAddress({ protocol: "http:", hostname: "localhost" }), true);
  assert.equal(onLocalAddress({ protocol: "https:", hostname: "127.0.0.1" }), false);
  assert.equal(onLocalAddress({ protocol: "http:", hostname: "192.168.1.5" }), false);
});
