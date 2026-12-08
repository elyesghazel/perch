import assert from "node:assert/strict";
import { test } from "node:test";
import { autoStart, lastAuto, livePick, pickLine, readPick, rememberAuto } from "../src/auto-model.ts";

const name = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);

test("a pick shows the model and why before anything starts", () => {
  const pick = readPick({ ok: true, model: "opus", why: "migrating live Traefik config", fallback: false }, " move traefik ");
  assert.deepEqual(pick, { model: "opus", why: "migrating live Traefik config", fallback: false, text: "move traefik" });
  assert.equal(pickLine(pick, name, null), "Opus - migrating live Traefik config. Enter starts, or pick another model.");
});

test("anything but a pick falls back to Sonnet with the reason", () => {
  const failed = readPick({ ok: true, model: "sonnet", why: "the routing model timed out", fallback: true }, "x");
  assert.equal(failed.fallback, true);
  assert.match(pickLine(failed, name, null), /^Sonnet: Auto model could not pick - the routing model timed out\. Enter starts/);
  for (const reply of [null, "opus", { ok: true, model: "auto", why: "x" }, { ok: false, error: "the daemon went away" }]) {
    const pick = readPick(reply, "x");
    assert.equal(pick.model, "sonnet");
    assert.equal(pick.fallback, true);
    assert.ok(pick.why.length > 0);
  }
  assert.equal(readPick({ ok: false, error: "lost\nconnection‮" }, "x").why, "lost connection");
});

test("editing the message drops the pick", () => {
  const pick = readPick({ ok: true, model: "haiku", why: "bulk rename", fallback: false }, "rename getUser");
  assert.equal(livePick(pick, "rename getUser  "), pick);
  assert.equal(livePick(pick, "rename getUser everywhere"), null);
  assert.equal(livePick(null, "x"), null);
});

test("the start sends the resolved model, the effort and the route, never auto", () => {
  const pick = readPick({ ok: true, model: "opus", why: "live config", fallback: false }, "x");
  assert.deepEqual(autoStart(pick, null, "high"), {
    model: "opus",
    effort: "high",
    route: { suggested: "opus", why: "live config" },
  });
  const over = autoStart(pick, { model: "sonnet", effort: "low" }, "high");
  assert.deepEqual(over, { model: "sonnet", effort: "low", route: { suggested: "opus", why: "live config", overridden: true } });
  assert.equal(pickLine(pick, name, { model: "sonnet", effort: null }), "Starts on Sonnet; Auto suggested Opus. Enter starts.");
  assert.equal(autoStart(pick, { model: "opus", effort: null }, null).route.overridden, false);
});

test("on a phone the pick names the send button, not Enter", () => {
  const pick = readPick({ ok: true, model: "opus", why: "live config migration", fallback: false }, "x");
  const failed = readPick({ ok: true, model: "sonnet", why: "the routing model failed", fallback: true }, "x");
  assert.equal(pickLine(pick, name, null, true), "Opus - live config migration. Send to start.");
  assert.equal(pickLine(failed, name, null, true), "Sonnet: Auto could not pick - the routing model failed. Send to start.");
  assert.equal(pickLine(pick, name, { model: "sonnet", effort: null }, true), "Sonnet; Auto suggested Opus. Send to start.");
  for (const line of [pickLine(pick, name, null, true), pickLine(failed, name, null, true)]) assert.doesNotMatch(line, /Enter/);
});

test("Auto model is remembered in this browser", () => {
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  assert.equal(lastAuto(store), false);
  rememberAuto(true, store);
  assert.equal(lastAuto(store), true);
  rememberAuto(false, store);
  assert.equal(lastAuto(store), false);
});
