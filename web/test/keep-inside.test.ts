import assert from "node:assert/strict";
import { test } from "node:test";
import { keepInside } from "../src/ui/keep-inside.ts";

test("a panel already inside stays put", () => {
  assert.equal(keepInside(100, 300, 390), 0);
});

test("a panel off the right edge moves left to the margin", () => {
  assert.equal(keepInside(264, 472, 390), -90);
});

test("a panel off the left edge moves right to the margin", () => {
  assert.equal(keepInside(-20, 180, 390), 28);
});

test("a panel wider than the room lines up with the left margin", () => {
  assert.equal(keepInside(50, 400, 320), -42);
});
