// The sidebar holds the places, the top bar only Search (#316).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { usagePeak, type UsageRow } from "../src/usage.ts";

const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

test("the sidebar lists Overview, Automations, Usage, then New task, each lit while open", () => {
  const side = src("sidebar.tsx");
  const order = ['label="Overview"', 'label="Automations"', 'label="Usage"', 'label="New task"'].map((l) => side.indexOf(l));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), `order ${order}`);
  assert.match(side, /label="Overview" current=\{view === "overview"\}/);
  assert.match(side, /label="Automations" current=\{view === "watchers"\}/);
  assert.match(side, /label="Usage" current=\{view === "usage"\}/);
  assert.match(side, /current=\{view === "newtask"\}/);
  assert.ok(!side.includes('label="Search"'), "Search lives in the top bar only");
});

test("the top bar holds one Search chip and no tabs or usage pill", () => {
  const app = src("App.tsx");
  const bar = app.slice(app.indexOf('<header\n          className="topbar"'), app.indexOf("</header>", app.indexOf('className="topbar"')));
  assert.ok(bar.includes("Search threads, history and commands"));
  assert.ok(!bar.includes("<NavTabs") && !bar.includes("usagePill"));
  assert.equal(bar.match(/onClick=\{\(\) => setDialog\("palette"\)\}/g)?.length, 1);
});

test("the Usage row shows the fullest limit", () => {
  const row = (used: number | null, atLimit = false) =>
    ({ provider: "claude", atLimit, fiveHour: used === null ? null : { used }, weekly: null }) as unknown as UsageRow;
  assert.equal(usagePeak([]), null);
  assert.equal(usagePeak([row(null)]), null);
  assert.equal(usagePeak([row(12), row(42)]), 42);
  assert.equal(usagePeak([row(12), row(5, true)]), 100);
});

test("the kit shows a sidebar row with a note", () => {
  assert.ok(src("ui/kit-page.tsx").includes(`label="Automations" note="next 02:00"`));
});
