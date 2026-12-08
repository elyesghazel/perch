import assert from "node:assert/strict";
import test from "node:test";

import { prName, prNeedsAllow, prPendingParts, prShownKeys, prStatus, prUnattended } from "../src/pr-links.ts";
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

test("the send confirm shows each event in full and names the account's own", () => {
  const body = "x".repeat(1990) + "\nlast line";
  const comment = { key: "c1", kind: "comment", text: `- Comment by alice https://github.com/o/r/pull/9#c1\n${body}` };
  assert.deepEqual(prPendingParts(comment), { head: "Comment by alice https://github.com/o/r/pull/9#c1", body });
  assert.match(prPendingParts({ ...comment, own: true }).head, /perch's own GitHub account/);
  assert.deepEqual(prPendingParts({ key: "end", kind: "merged", text: "- Merged. Watching has ended." }), {
    head: "Merged. Watching has ended.",
    body: "",
  });
});

test("send now names every event the confirm showed", () => {
  const pending = [
    { key: "c1", kind: "comment", text: "a" },
    { key: "c2", kind: "comment", text: "b", left_out: true },
  ];
  assert.deepEqual(prShownKeys(link({ waiting: 2, pending })), ["c1", "c2"]);
  assert.deepEqual(prShownKeys(link()), []);
});
