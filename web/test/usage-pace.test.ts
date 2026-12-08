// node --test test/  (Node 22.6+ strips the types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { runsOut, usageTone, windowPassed } from "../src/usage.ts";
import type { UsageWindow } from "../src/protocol.ts";

const NOW = 1_000_000;
const H = 3600;
const D = 86_400;

const five = (used: number, resets_at?: number): UsageWindow => ({ kind: "five_hour", used, resets_at });
const week = (used: number, resets_at?: number): UsageWindow => ({ kind: "weekly", used, resets_at });

test("the pace mark is the share of the window that has passed", () => {
  assert.equal(windowPassed(five(10, NOW + 5 * H), NOW), 0);
  assert.equal(windowPassed(five(10, NOW + 4 * H), NOW), 0.2);
  assert.equal(windowPassed(five(10, NOW + 1), NOW), (5 * H - 1) / (5 * H));
  assert.equal(windowPassed(week(10, NOW + 3.5 * D), NOW), 0.5);
  assert.equal(windowPassed(week(10, NOW + D), NOW), 6 / 7);
});

test("no pace mark without a reset ahead or a known window length", () => {
  assert.equal(windowPassed(five(10), NOW), null);
  assert.equal(windowPassed(five(10, NOW), NOW), null);
  assert.equal(windowPassed(five(10, NOW - 60), NOW), null);
  assert.equal(windowPassed({ kind: "other", used: 10, resets_at: NOW + H }, NOW), null);
  // A reset further away than a whole window (a clock off) starts at 0.
  assert.equal(windowPassed(five(10, NOW + 6 * H), NOW), 0);
});

test("a straight line from the reading says when the limit is hit", () => {
  // 3 of 5 hours passed at 90%: 100% after 3 h 20 min, 40 min from now.
  assert.equal(runsOut(five(90, NOW + 2 * H), NOW, NOW), NOW + 20 * 60);
  // Exactly at the pace: hit at the reset, which isn't before it.
  assert.equal(runsOut(five(60, NOW + 2 * H), NOW, NOW), null);
  // Slower than the pace: never.
  assert.equal(runsOut(five(55, NOW + 2 * H), NOW, NOW), null);
  // A week, 61% used after 3 of 7 days: about 4.9 days in, before the reset.
  const out = runsOut(week(61, NOW + 4 * D), NOW, NOW)!;
  assert.equal(out, Math.round(NOW - 3 * D + (3 * D * 100) / 61));
  assert.ok(out > NOW && out < NOW + 4 * D);
});

test("the rate is the reading's, not stretched to now", () => {
  // Read 30 min ago, 2 h into the window, at 75%: 100% after 2 h 40 min,
  // 10 min from now.
  const reset = NOW + 2.5 * H;
  assert.equal(runsOut(five(75, reset), NOW - 30 * 60, NOW), NOW + 10 * 60);
  // Measured up to now instead, the same 75% would look slower: 50 min.
  assert.equal(runsOut(five(75, reset), NOW, NOW), NOW + 50 * 60);
});

test("no estimate below half used, early in a window, at the limit or in the past", () => {
  // 49%: not yet, even far ahead of the pace.
  assert.equal(runsOut(five(49, NOW + 4 * H), NOW, NOW), null);
  // 50% after 40 min: ahead of the pace, and enough of the window passed.
  assert.equal(runsOut(five(50, NOW + 5 * H - 40 * 60), NOW, NOW), NOW + 40 * 60);
  // Under a tenth of the window passed at the reading: says nothing yet.
  assert.equal(runsOut(five(80, NOW + 5 * H - 29 * 60), NOW, NOW), null);
  assert.notEqual(runsOut(five(80, NOW + 5 * H - 30 * 60), NOW, NOW), null);
  // Full already: the row says so, no estimate.
  assert.equal(runsOut(five(100, NOW + H), NOW, NOW), null);
  // An old reading whose line ends before now shows nothing, never a past time.
  assert.equal(runsOut(five(95, NOW + H), NOW - 2 * H, NOW), null);
  // The line ending exactly now is in the past too.
  assert.equal(runsOut(five(90, NOW + 4 * H), NOW - 6 * 60, NOW), null);
  assert.ok(runsOut(five(90, NOW + 4 * H), NOW - 5 * 60, NOW)! > NOW);
});

test("no estimate without a reset ahead, a known length or a reading", () => {
  assert.equal(runsOut(five(90), NOW, NOW), null);
  assert.equal(runsOut(five(90, NOW), NOW - H, NOW), null);
  assert.equal(runsOut({ kind: "other", used: 90, resets_at: NOW + H }, NOW, NOW), null);
  assert.equal(runsOut(five(90, NOW + H), 0, NOW), null);
  // A reading from after the reset belongs to the next window.
  assert.equal(runsOut(five(90, NOW + H), NOW + H, NOW), null);
});

test("usage turns amber from 75% and red from 90%", () => {
  assert.equal(usageTone(0), undefined);
  assert.equal(usageTone(74), undefined);
  assert.equal(usageTone(75), "warn");
  assert.equal(usageTone(89), "warn");
  assert.equal(usageTone(90), "bad");
  assert.equal(usageTone(100), "bad");
});
