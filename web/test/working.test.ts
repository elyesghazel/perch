import assert from "node:assert/strict";
import { test } from "node:test";
import { elapsed, workingSince } from "../src/working.ts";

test("a turn started 40s ago shows 40s on a fresh mount", () => {
  const now = 1_000_000;
  const since = workingSince(true, now - 40_000, now);
  assert.equal(since, now - 40_000);
  assert.equal(elapsed(since!, now), "40s");
});

test("an older daemon without turn_started_ms counts from when the client saw it busy", () => {
  assert.equal(workingSince(true, undefined, 5_000), 5_000);
});

test("an idle agent has no working time", () => {
  assert.equal(workingSince(false, 1_000, 2_000), null);
});

test("elapsed formats minutes and clamps clock skew", () => {
  assert.equal(elapsed(0, 187_000), "3m 07s");
  assert.equal(elapsed(10_000, 5_000), "0s");
});
