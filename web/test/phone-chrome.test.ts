import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyTerminalActions, showBackArrow, showTabBar } from "../src/phone-chrome.ts";

test("terminal with a pane hides the bar and shows the back arrow", () => {
  assert.equal(showTabBar("term", true), false);
  assert.equal(showBackArrow("term", true), true);
});

test("terminal with no pane keeps the bottom bar (#128)", () => {
  assert.equal(showTabBar("term", false), true);
  assert.equal(showBackArrow("term", false), false);
});

test("other views always have the bar and no back arrow", () => {
  for (const v of ["home", "inbox", "overview", "watchers", "usage", "agents", "search"] as const) {
    assert.equal(showTabBar(v, false), true);
    assert.equal(showTabBar(v, true), true);
    assert.equal(showBackArrow(v, true), false);
  }
});

test("the empty terminal offers the threads list and a new task", () => {
  assert.deepEqual(emptyTerminalActions.map((a) => a.view), ["agents", "home"]);
});
