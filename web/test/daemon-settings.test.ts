import assert from "node:assert/strict";
import { test } from "node:test";
import { RESTART_KEYS, parsed, readSettings, shown, textChange } from "../src/daemon-settings.ts";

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

test("numbers and lists are read from text before they are sent", () => {
  const int = { key: "agents.max_agents", label: "", kind: "int", min: 1, max: 100 } as const;
  const list = { key: "rings.agents", label: "", kind: "list" } as const;
  assert.equal(parsed(int, "5"), 5);
  for (const bad of ["0", "101", "2.5", "five"]) assert.equal(parsed(int, bad), undefined);
  assert.equal(parsed(int, null), null);
  assert.deepEqual(parsed(list, " claude, ,aider "), ["claude", "aider"]);
  assert.equal(shown(["claude", "aider"]), "claude, aider");
  assert.equal(shown(12), "12");
  assert.equal(shown(null), "");
});

test("agent presets are read when the daemon sends them", () => {
  const got = readSettings({ Ok: { ok: true, values: {}, presets: ["shell", "a"], agent_presets: ["a"] } });
  assert.ok(!("error" in got));
  assert.deepEqual(got.agentPresets, ["a"]);
});

test("keys the daemon reads once at start are flagged in the rows", () => {
  for (const key of ["agents.enabled", "server.max_upload_mb", "dictation.enabled", "dictation.max_seconds"]) {
    assert.ok(RESTART_KEYS.includes(key), key);
  }
  for (const key of ["agents.max_agents", "scrollback", "small_model.model"]) assert.ok(!RESTART_KEYS.includes(key), key);
});
