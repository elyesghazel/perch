import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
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
  for (const v of ["overview", "home", "watchers", "usage", "agents", "search"] as const) {
    assert.equal(showTabBar(v, false), true);
    assert.equal(showTabBar(v, true), true);
    assert.equal(showBackArrow(v, true), false);
  }
});

test("the empty terminal offers the threads list and a new task", () => {
  assert.deepEqual(emptyTerminalActions.map((a) => a.view), ["agents", "overview"]);
});

test("the phone has four tabs that match the sidebar, and plain headers (#317)", () => {
  const phone = readFileSync(new URL("../src/phone.tsx", import.meta.url), "utf8");
  const tabs = phone.slice(phone.indexOf("const tabs:"), phone.indexOf("];", phone.indexOf("const tabs:")));
  assert.deepEqual([...tabs.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]), ["Overview", "Threads", "Automations", "Usage"]);
  assert.match(tabs, /id: "overview", label: "Overview", icon: <Icon name="grid" \/>, count: props\.inboxCount/);
  assert.doesNotMatch(tabs, /id: "home"/, "Home is a pinned thread, not a tab");
  assert.ok(!phone.includes('aria-label="History"'), "History opens from Search");
  assert.ok(!phone.includes("props.usage}"), "no usage pill in a header");
});

test("the four phone tabs share the bar evenly (#317)", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const rule = css.match(/\.ph-tabs \{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /grid-auto-flow: column/);
  assert.doesNotMatch(rule, /repeat\(5/);
});
