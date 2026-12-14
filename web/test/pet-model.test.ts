import assert from "node:assert/strict";
import { test } from "node:test";
import { petModelChoice, petModelValue } from "../src/profiles.ts";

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
