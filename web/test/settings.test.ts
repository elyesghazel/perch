import { test } from "node:test";
import assert from "node:assert/strict";
import { savesSetting } from "../src/settings-saves.ts";
import { shownRows } from "../src/settings-search.ts";

const rows = [
  { text: "Zoom scales the whole app", group: "This client" },
  { text: "Theme Perch High contrast", group: "Shared" },
];

test("a search shows the rows that mention every word", () => {
  assert.deepEqual(shownRows("Appearance", rows, "zoom"), [true, false]);
  assert.deepEqual(shownRows("Appearance", rows, "CONTRAST theme"), [false, true]);
  assert.deepEqual(shownRows("Appearance", rows, "client"), [true, false]);
  assert.deepEqual(shownRows("Appearance", rows, "dictation"), [false, false]);
});

test("a section named by the search shows everything in it", () => {
  assert.deepEqual(shownRows("Appearance", rows, "appear"), [true, true]);
});

test("only a kept change says Saved", () => {
  const ok = { Ok: { ok: true } };
  assert.ok(savesSetting({ op: "notify_kinds", sound: true } as never, ok));
  assert.ok(savesSetting({ op: "memory", action: "set_mode" } as never, ok));
  assert.ok(!savesSetting({ op: "memory", action: "list" } as never, ok));
  assert.ok(!savesSetting({ op: "providers" } as never, ok));
  assert.ok(!savesSetting({ op: "provider_set" } as never, { Ok: { ok: false, error: "no" } }));
  assert.ok(!savesSetting({ op: "provider_set" } as never, { Err: "no" }));
});

test("a problem stays in sight while its section matches", () => {
  const rows = [
    { text: "Let other devices connect", group: "" },
    { text: "tailscale is not running", group: "", status: true },
  ];
  assert.deepEqual(shownRows("Remote access", rows, "connect"), [true, true]);
  assert.deepEqual(shownRows("Remote access", rows, "zoom"), [false, false]);
});
