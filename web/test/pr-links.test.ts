import assert from "node:assert/strict";
import test from "node:test";

import { prName, prNeedsAllow, prPendingLine, prStatus, prUnattended } from "../src/pr-links.ts";
import type { PrLinkMeta } from "../src/protocol.ts";

const link = (over: Partial<PrLinkMeta> = {}): PrLinkMeta => ({
  repo: "octo/demo",
  number: 9,
  url: "https://github.com/octo/demo/pull/9",
  how: "created",
  watching: true,
  waiting: 0,
  ignored: 0,
  ...over,
});

test("pull request names: URLs and owner/repo#n only", () => {
  assert.equal(prName("https://github.com/octo/demo/pull/9"), "octo/demo#9");
  assert.equal(prName(" https://github.com/octo/demo/pull/9/files "), "octo/demo#9");
  assert.equal(prName("octo/demo#12"), "octo/demo#12");
  for (const bad of ["", "octo/demo", "octo/demo#0", "https://github.com/octo/demo/issues/9", "https://evil.example/octo/demo/pull/9"]) {
    assert.equal(prName(bad), null, bad);
  }
});

test("the chip says what the watch does", () => {
  assert.equal(prStatus(link()), "watching");
  assert.equal(prStatus(link({ waiting: 2 })), "watching, 2 waiting");
  assert.equal(prStatus(link({ watching: false })), "stopped");
  assert.equal(prStatus(link({ ended: "merged", watching: false })), "merged");
  assert.equal(prStatus(link({ error: "x" })), "watching, GitHub unreachable");
});

test("events wait in Auto or Bypass until a person allows that very mode", () => {
  assert.equal(prNeedsAllow(link(), "claude", "default"), false);
  assert.equal(prNeedsAllow(link(), "claude", "bypassPermissions"), true);
  assert.equal(prNeedsAllow(link({ allowed_mode: "bypassPermissions" }), "claude", "bypassPermissions"), false);
  assert.equal(prNeedsAllow(link({ allowed_mode: "bypassPermissions" }), "claude", "auto"), true);
  assert.equal(prNeedsAllow(link(), "codex", "auto"), false);
  // Accept edits writes files unasked: it counts too.
  assert.equal(prNeedsAllow(link(), "claude", "acceptEdits"), true);
  assert.equal(prUnattended("acp", "acceptEdits"), true);
  assert.equal(prUnattended("claude", "plan"), false);
});

test("the send confirm names the account's own comments", () => {
  assert.equal(prPendingLine({ kind: "comment", author: "alice" }), "Comment by alice");
  assert.match(prPendingLine({ kind: "comment", author: "perch-bot", own: true }), /perch's own GitHub account/);
  assert.equal(prPendingLine({ kind: "review", author: "bob", state: "APPROVED" }), "Review by bob: APPROVED");
  assert.equal(prPendingLine({ kind: "ci", author: "abcdef1", state: "failed" }), "CI failed on abcdef1");
});
