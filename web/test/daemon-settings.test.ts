import assert from "node:assert/strict";
import { test } from "node:test";
import { readSettings, textChange } from "../src/daemon-settings.ts";

test("a settings reply is read, a refusal says why", () => {
  const ok = readSettings({
    Ok: { ok: true, values: { "small_model.model": "m" }, restart: [], presets: ["claude"], small_model_problem: null },
  });
  assert.ok(!("error" in ok));
  assert.equal(ok.values["small_model.model"], "m");
  assert.deepEqual(readSettings({ Ok: { ok: false, error: "refused inside a perch pane" } }), {
    error: "refused inside a perch pane",
  });
  assert.deepEqual(readSettings({ Err: "view-only device" }), { error: "view-only device" });
  // An older daemon without `settings` answers with an error of its own.
  assert.ok("error" in readSettings({ Ok: { ok: true } }));
});

test("only changed text is sent, and empty text unsets the key", () => {
  assert.equal(textChange(" m ", "m"), undefined);
  assert.equal(textChange("n", "m"), "n");
  assert.equal(textChange("  ", "m"), null);
  assert.equal(textChange("", null), undefined);
});

test("a dropped key is reported so the screen can say so", () => {
  const got = readSettings({ Ok: { ok: true, values: {}, key_dropped: true } });
  assert.ok(!("error" in got) && got.keyDropped);
  const plain = readSettings({ Ok: { ok: true, values: {} } });
  assert.ok(!("error" in plain) && !plain.keyDropped);
});
