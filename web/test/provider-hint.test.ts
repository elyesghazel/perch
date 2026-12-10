import assert from "node:assert/strict";
import { test } from "node:test";
import { providerHint, providerName } from "../src/provider-hint.ts";

test("provider names", () => {
  assert.equal(providerName("claude"), "Claude");
  assert.equal(providerName("codex"), "Codex");
  assert.equal(providerName("acp"), "ACP");
  assert.equal(providerName("other"), "other");
});

test("hint names provider, model and effort", () => {
  assert.equal(providerHint({ provider: "codex", model: "gpt-5", effort: "high" }), "Codex · gpt-5 · high");
  assert.equal(providerHint({ provider: "claude", model_name: "Opus 5.5", model: "claude-opus-5-5" }), "Claude · Opus 5.5");
});

test("hint falls back to the picked model, then to the provider alone", () => {
  assert.equal(providerHint({ provider: "claude", picked_model: "sonnet" }), "Claude · sonnet");
  assert.equal(providerHint({ provider: "acp" }), "ACP");
  assert.equal(providerHint(undefined), "");
});
