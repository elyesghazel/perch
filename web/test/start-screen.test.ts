// Overview is the start screen; the Home assistant is an optional switch.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { homeAssistantOn, readStart, viewItems } from "../src/start-screen.ts";

const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

test("Overview is the default start screen", () => {
  assert.equal(readStart(null), "overview");
  assert.equal(readStart(""), "overview");
  assert.equal(readStart("inbox"), "overview");
  assert.equal(readStart("overview"), "overview");
  assert.equal(readStart("home"), "home");
  const app = src("App.tsx");
  assert.match(app, /useState<StartScreen>\(loadStart\)/);
});

test("the Home switch is off for a new install and on where a Home thread exists", () => {
  assert.equal(homeAssistantOn(undefined, false), false, "new install: no thread, unset");
  assert.equal(homeAssistantOn(null, false), false);
  assert.equal(homeAssistantOn(undefined, true), true, "existing install with a Home thread");
  assert.equal(homeAssistantOn(false, true), false, "explicit off wins over the thread");
  assert.equal(homeAssistantOn(true, false), true, "explicit on without a thread");
});

test("the palette always offers Overview and offers Home only while it is on", () => {
  const noop = () => {};
  const off = viewItems({ needs: 0, assistant: false, keys: "Ctrl I", overview: noop, home: noop });
  assert.deepEqual(off.map((i) => i.id), ["overview"]);
  assert.equal(off[0].label, "Overview");
  assert.equal(off[0].keys, "Ctrl I");
  assert.match(off[0].keywords ?? "", /home/, "typing home still finds Overview");
  const on = viewItems({ needs: 2, assistant: true, overview: noop, home: noop });
  assert.deepEqual(on.map((i) => i.id), ["overview", "home"]);
  assert.equal(on[0].hint, "2 need you");
  assert.equal(on[1].label, "Home");
});

test("the phone's first tab is Overview", () => {
  const phone = src("phone.tsx");
  const tabs = phone.slice(phone.indexOf("const tabs:"));
  const first = tabs.match(/label: "([^"]+)"/);
  assert.equal(first?.[1], "Overview");
});

test("Settings > General offers the start screen and the Home switch", () => {
  const s = src("start-settings.tsx");
  assert.match(s, /title="Start screen"/);
  assert.match(s, /title="Home assistant"/);
  assert.ok(src("settings-dialog.tsx").includes("<StartSettings {...startScreen} />"));
});
