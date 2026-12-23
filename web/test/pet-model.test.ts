import assert from "node:assert/strict";
import { test } from "node:test";
import { petAccounts, petModelChoice, petModelValue, petPick } from "../src/profiles.ts";

test("an empty pet model is the Default choice, which saves no model", () => {
  assert.deepEqual(petModelChoice(""), { model: null, effort: null });
  assert.deepEqual(petModelChoice("  "), { model: null, effort: null });
  assert.equal(petModelValue({ model: null }), "");
});

test("a listed or custom model is kept as it is", () => {
  assert.deepEqual(petModelChoice("opus"), { model: "opus", effort: null });
  assert.equal(petModelValue({ model: "claude-opus-4-1[1m]" }), "claude-opus-4-1[1m]");
  assert.equal(petModelValue(petModelChoice("my-custom.model")), "my-custom.model");
});

test("the picker offers the first account of each pet provider", () => {
  const account = (provider: string, preset: string) => ({ preset, provider, color: null, model: null, extra: [], models: [], fallback: true });
  const offered = petAccounts([account("acp", "x"), account("codex", "c1"), account("claude", "a1"), account("claude", "a2"), account("codex", "c2")]);
  assert.deepEqual(
    offered.map((a) => a.preset),
    ["a1", "c1"],
  );
  assert.deepEqual(petAccounts([account("claude", "a1")]).map((a) => a.provider), ["claude"]);
});

test("a model from the other provider's list moves the pet there, Default too", () => {
  const form = { provider: "claude", model: "opus" };
  assert.deepEqual(petPick(form, { model: "gpt-6.2-sol" }, { provider: "codex" }), { provider: "codex", model: "gpt-6.2-sol" });
  assert.deepEqual(petPick(form, { model: null }, { provider: "codex" }), { provider: "codex", model: "" });
  // A custom id typed in keeps the provider; no account is no move.
  assert.deepEqual(petPick({ provider: "codex", model: "" }, { model: "my-model" }, null), { provider: "codex", model: "my-model" });
  // An account of a provider pets don't run on moves nothing.
  assert.deepEqual(petPick(form, { model: "x" }, { provider: "acp" }), { provider: "claude", model: "x" });
});
