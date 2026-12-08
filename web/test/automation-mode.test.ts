import assert from "node:assert/strict";
import test from "node:test";

import { automationNeedsConfirm, outsideSource, whoStarts } from "../src/automation-mode.ts";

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

test("the confirm says who can start a run, and when it skips approval", () => {
  assert.match(whoStarts("webhook", "auto"), /anyone who has its webhook address and secret/i);
  assert.match(whoStarts("webhook", "auto"), /without your approval/);
  assert.match(whoStarts("webhook", "ask"), /waits for your approval/);
  assert.match(whoStarts("files", "auto"), /any person or program that can write a file/i);
  assert.match(whoStarts("files", "auto"), /without your approval/);
  assert.match(whoStarts("mail", "ask"), /can be forged/);
  // These always wait for approval, whatever the gate says.
  for (const type of ["github_issues", "github_review_comments", "mail", "mcp"]) {
    assert.doesNotMatch(whoStarts(type, "auto"), /without your approval/, type);
  }
  assert.match(whoStarts("github_ci", "auto"), /allowed list.*without your approval/);
});
