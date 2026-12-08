import assert from "node:assert/strict";
import { test } from "node:test";
import { KIND_DEFAULTS, KIND_OPTIONS, readKinds, ringOptions } from "../src/notify-kinds.ts";

test("kinds default to on and keep only booleans", () => {
  assert.deepEqual(readKinds(undefined), KIND_DEFAULTS);
  assert.deepEqual(readKinds({ failed: false, sound: "no", finished: 0 }), {
    finished: true,
    needs_you: true,
    failed: false,
    sound: true,
  });
});

test("every kind has a switch", () => {
  assert.deepEqual(KIND_OPTIONS.map((o) => o.key).sort(), Object.keys(KIND_DEFAULTS).sort());
});

test("a ring is silent only when the daemon says so", () => {
  assert.equal(ringOptions(3, "b", false).silent, true);
  assert.equal(ringOptions(3, "b", true).silent, false);
  assert.equal(ringOptions(3, "b", undefined).silent, false);
  // The same tag as the service worker's push, so one ring shows once.
  assert.equal(ringOptions(3, "b", true).tag, "perch-pane-3");
});
