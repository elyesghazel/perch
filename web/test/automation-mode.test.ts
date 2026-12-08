import assert from "node:assert/strict";
import test from "node:test";

import { automationNeedsConfirm, outsideSource } from "../src/automation-mode.ts";

test("bypass always asks, auto only when outside text feeds it, ask never", () => {
  assert.equal(automationNeedsConfirm("bypassPermissions", false), true);
  assert.equal(automationNeedsConfirm("bypassPermissions", true), true);
  assert.equal(automationNeedsConfirm("auto", true), true);
  assert.equal(automationNeedsConfirm("auto", false), false);
  assert.equal(automationNeedsConfirm(null, true), false);
});

test("every watcher source but a timer carries outside text", () => {
  for (const type of ["github_issues", "github_review_comments", "github_ci", "mail", "webhook", "mcp", "files"]) {
    assert.equal(outsideSource(type), true, type);
  }
  assert.equal(outsideSource("schedule"), false);
});
