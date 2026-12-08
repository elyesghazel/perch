import assert from "node:assert/strict";
import { test } from "node:test";
import { SIDE_DEFAULT, SIDE_MAX, SIDE_MIN, clampSide, readSide, sideKey } from "../src/side-size.ts";

test("the sidebar's width stays between its limits", () => {
  assert.equal(clampSide(5), SIDE_MIN);
  assert.equal(clampSide(90), SIDE_MAX);
  assert.equal(clampSide(18.123), 18.12);
  assert.equal(clampSide(Number.NaN), SIDE_DEFAULT);
});

test("a saved width and a hidden sidebar are read back", () => {
  assert.deepEqual(readSide(JSON.stringify({ width: 20, hidden: true })), { width: 20, hidden: true });
  assert.deepEqual(readSide(JSON.stringify({ width: 500 })), { width: SIDE_MAX, hidden: false });
  for (const bad of [null, "", "{", "7", '"x"', JSON.stringify({ width: "wide", hidden: "yes" })]) {
    assert.deepEqual(readSide(bad), { width: SIDE_DEFAULT, hidden: false }, String(bad));
  }
});

test("the edge answers the keyboard", () => {
  assert.equal(sideKey(16, "ArrowLeft"), 15);
  assert.equal(sideKey(16, "ArrowRight"), 17);
  assert.equal(sideKey(SIDE_MIN, "ArrowLeft"), SIDE_MIN);
  assert.equal(sideKey(16, "Home"), SIDE_MIN);
  assert.equal(sideKey(16, "End"), SIDE_MAX);
  assert.equal(sideKey(22, "Enter"), SIDE_DEFAULT);
  assert.equal(sideKey(16, "b"), null);
});
