import { test } from "node:test";
import assert from "node:assert/strict";
import { type SelectOption, moveOption, measureNatural, placeList, shouldCloseOnScroll, typeAhead } from "../src/ui/select-model.ts";

const o = (label: string, disabled = false): SelectOption => ({ value: label, label, disabled });
const opts = [o("Apple"), o("Avocado", true), o("Banana"), o("Blueberry"), o("Cherry")];

test("arrows move to the next enabled option and stop at the ends", () => {
  assert.equal(moveOption(opts, 0, "ArrowDown"), 2);
  assert.equal(moveOption(opts, 4, "ArrowDown"), 4);
  assert.equal(moveOption(opts, 2, "ArrowUp"), 0);
  assert.equal(moveOption(opts, 0, "ArrowUp"), 0);
  assert.equal(moveOption(opts, -1, "ArrowDown"), 0);
});

test("Home and End go to the first and last enabled option", () => {
  assert.equal(moveOption([o("x", true), o("y"), o("z"), o("w", true)], 2, "Home"), 1);
  assert.equal(moveOption([o("x", true), o("y"), o("z"), o("w", true)], 1, "End"), 2);
});

test("nothing to choose gives -1", () => {
  assert.equal(moveOption([o("x", true)], -1, "ArrowDown"), -1);
  assert.equal(moveOption([], -1, "Home"), -1);
});

test("type-ahead finds the first label with the prefix, skipping disabled ones", () => {
  assert.equal(typeAhead(opts, "a", -1), 0);
  assert.equal(typeAhead(opts, "av", -1), -1);
  assert.equal(typeAhead(opts, "BL", 0), 3);
  assert.equal(typeAhead(opts, "", 0), -1);
  assert.equal(typeAhead(opts, "z", 0), -1);
});

test("the same letter again steps through the matches and wraps", () => {
  assert.equal(typeAhead(opts, "b", 2), 3);
  assert.equal(typeAhead(opts, "b", 3), 2);
  assert.equal(typeAhead(opts, "bb", 2), 3);
});

test("a growing prefix may stay on the current option", () => {
  assert.equal(typeAhead(opts, "ba", 2), 2);
});

const vp = { width: 390, height: 700 };

test("the list opens below the anchor when it fits", () => {
  const p = placeList({ top: 100, left: 20, width: 200, height: 36 }, vp, { width: 150, height: 120 });
  assert.equal(p.above, false);
  assert.equal(p.top, 140);
  assert.equal(p.left, 20);
  assert.equal(p.minWidth, 200);
});

test("it flips above near the bottom and is capped to the room", () => {
  const p = placeList({ top: 600, left: 20, width: 200, height: 36 }, vp, { width: 150, height: 300 });
  assert.equal(p.above, true);
  assert.equal(p.top, 296);
  const tall = placeList({ top: 600, left: 20, width: 200, height: 36 }, vp, { width: 150, height: 900 });
  assert.equal(tall.top, 600 - 4 - tall.maxHeight);
  assert.ok(tall.top >= 8);
});

test("it stays below with a capped height when above has less room", () => {
  const p = placeList({ top: 40, left: 20, width: 200, height: 36 }, vp, { width: 150, height: 900 });
  assert.equal(p.above, false);
  assert.equal(p.maxHeight, 700 - 76 - 4 - 8);
});

test("it never leaves the viewport sideways", () => {
  const p = placeList({ top: 100, left: 300, width: 80, height: 36 }, vp, { width: 250, height: 100 });
  assert.ok(p.left + 250 <= 390 - 8 && p.left >= 8);
  const wide = placeList({ top: 100, left: 0, width: 80, height: 36 }, vp, { width: 900, height: 100 });
  assert.equal(wide.maxWidth, 374);
});

test("a scroll closes the list only when it moves the trigger", () => {
  const box = (...inside: unknown[]) => ({ contains: (n: unknown) => inside.includes(n) });
  const list = box("opt");
  const at = { top: 100, left: 20 };
  // Inside the list: never.
  assert.equal(shouldCloseOnScroll("opt", list, at, { top: 40, left: 20 }), false);
  // The document or a dialog scrolled by zero (or by a sub-pixel): the trigger stayed.
  assert.equal(shouldCloseOnScroll("doc", list, at, { top: 100, left: 20 }), false);
  assert.equal(shouldCloseOnScroll("doc", list, at, { top: 100.2, left: 20 }), false);
  // It moved the trigger: close.
  assert.equal(shouldCloseOnScroll("doc", list, at, { top: 60, left: 20 }), true);
  // Nothing known about where it was: close, as before.
  assert.equal(shouldCloseOnScroll("doc", list, null, { top: 100, left: 20 }), true);
});

test("measuring the natural size puts the height cap back", () => {
  const seen: string[] = [];
  let cap = "331.5px";
  const el = {
    style: { get maxHeight() { return cap; }, set maxHeight(v: string) { cap = v; seen.push(v); } },
    get scrollWidth() { return cap === "none" ? 200 : 180; },
    get scrollHeight() { return cap === "none" ? 612 : 331; },
  };
  assert.deepEqual(measureNatural(el), { width: 200, height: 612 });
  assert.equal(cap, "331.5px");
  assert.deepEqual(seen, ["none", "331.5px"]);
});
