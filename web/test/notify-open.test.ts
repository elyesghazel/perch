import assert from "node:assert/strict";
import { test } from "node:test";
import { openMessage, openPlace, parseOpenLink } from "../src/notify-open.ts";

test("the cold-start link names a pane and maybe an environment", () => {
  assert.deepEqual(parseOpenLink("#open=12&env=home-pc"), { pane: 12, env: "home-pc" });
  assert.deepEqual(parseOpenLink("#open=0"), { pane: 0, env: null });
  assert.deepEqual(parseOpenLink("#open=3&env=a%20b"), { pane: 3, env: "a b" });
  for (const hash of ["", "#pair=ABCD-EFGH", "#open=", "#open=-1", "#open=1.5", "#open=x", "#open=99999999999999999"]) {
    assert.equal(parseOpenLink(hash), null, hash);
  }
  assert.deepEqual(parseOpenLink(`#open=4&env=${"e".repeat(65)}`), { pane: 4, env: null });
});

test("only a perch-open message from the worker counts", () => {
  assert.deepEqual(openMessage({ t: "perch-open", pane: 7, env: "home" }), { pane: 7, env: "home" });
  assert.deepEqual(openMessage({ t: "perch-open", pane: 7 }), { pane: 7, env: null });
  for (const data of [null, "perch-open", { t: "other", pane: 7 }, { t: "perch-open", pane: "7x" }, { t: "perch-open", pane: -2 }]) {
    assert.equal(openMessage(data), null, JSON.stringify(data));
  }
});

const here = (open: number[], waiting: number[] = []) => ({
  env: "home",
  open: (pane: number) => open.includes(pane),
  waiting: (pane: number) => waiting.includes(pane),
});

test("a waiting thread opens its inbox card, any other its thread", () => {
  assert.deepEqual(openPlace({ pane: 4, env: "home" }, here([4], [4])), { to: "inbox", pane: 4 });
  assert.deepEqual(openPlace({ pane: 4, env: "home" }, here([4])), { to: "thread", pane: 4 });
  assert.deepEqual(openPlace({ pane: 4, env: null }, here([4])), { to: "thread", pane: 4 });
});

test("a thread that is gone lands on the inbox with a note", () => {
  const place = openPlace({ pane: 9, env: "home" }, here([4]));
  assert.equal(place.to, "gone");
  assert.match((place as { note: string }).note, /gone/);
});

test("a notification from another environment says so instead of opening a pane", () => {
  const place = openPlace({ pane: 4, env: "work" }, here([4], [4]));
  assert.equal(place.to, "elsewhere");
  assert.match((place as { note: string }).note, /work.*home/);
});
