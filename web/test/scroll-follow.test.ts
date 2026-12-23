import assert from "node:assert/strict";
import { test } from "node:test";
import { follows, jumpLabel } from "../src/scroll-follow.ts";

test("a reader at the end keeps following while content grows under them", () => {
  // Put at the end (top 400 of 1000), then a card grew by 200 before the event.
  assert.equal(follows(true, 400, { top: 400, view: 600, content: 1200 }), true);
});

test("a reader who scrolls up is left there, and follows again at the end", () => {
  assert.equal(follows(true, 400, { top: 100, view: 600, content: 1000 }), false);
  assert.equal(follows(false, 100, { top: 200, view: 600, content: 1000 }), false);
  assert.equal(follows(false, 200, { top: 390, view: 600, content: 1000 }), true);
});

test("a hidden log changes nothing", () => {
  assert.equal(follows(false, 100, { top: 0, view: 0, content: 0 }), false);
  assert.equal(follows(true, 100, { top: 0, view: 0, content: 0 }), true);
});

test("the jump button says when something needs the reader", () => {
  assert.equal(jumpLabel(0), "Jump to latest");
  assert.equal(jumpLabel(1), "Needs you: jump to latest");
});
