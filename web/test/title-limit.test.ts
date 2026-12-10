import assert from "node:assert/strict";
import { test } from "node:test";
import { TITLE_MAX_BYTES, titleProblem, utf8Bytes } from "../src/title-limit.ts";

test("the title limit counts bytes, not characters", () => {
  assert.equal(titleProblem("a".repeat(TITLE_MAX_BYTES)), "");
  assert.equal(titleProblem("あ".repeat(85)), "");
  assert.match(titleProblem("あ".repeat(90)), /270 bytes/);
  assert.equal(utf8Bytes("😀".repeat(70)), 280);
  assert.match(titleProblem("😀".repeat(70)), /280 bytes/);
});

test("a title with control characters is named as such", () => {
  assert.match(titleProblem("a\u0007b"), /control or invisible/);
  assert.match(titleProblem("abc\u202Edef"), /invisible/);
  assert.equal(titleProblem("👨\u200D👩"), "");
  assert.equal(titleProblem("   "), "");
});
