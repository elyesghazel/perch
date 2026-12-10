import { test } from "node:test";
import assert from "node:assert/strict";
import { inputSummary, quickAllow, showsAllInput } from "../src/request-view.ts";
import { decisionBadge } from "../src/approvals.ts";
import type { PendingPermission } from "../src/protocol.ts";

const pending = (tool_name: string, input: unknown, extra: Partial<PendingPermission> = {}): PendingPermission =>
  ({ request_id: "r", tool_use_id: "t", tool_name, description: null, input, blocked_path: null, suggestions: [], event: 1, ...extra }) as PendingPermission;

test("a collapsed request's summary is the command's first line, extra lines counted (#136)", () => {
  assert.equal(inputSummary({ command: "ls -la", description: "list" }, "Bash"), "ls -la");
  assert.equal(inputSummary({ command: "cd x\nrm -rf y\nls" }, "Bash"), "cd x (+2 more lines)");
  assert.equal(inputSummary({ file_path: "/a/b.ts" }, "Read"), "/a/b.ts");
});

test("a long first line is cut with an ellipsis", () => {
  const s = inputSummary({ command: "x".repeat(300) }, "Bash");
  assert.equal(s, "x".repeat(200) + "...");
});

test("an input without a main field is summarised as clipped JSON", () => {
  assert.equal(inputSummary({ a: 1 }, "Custom"), '{"a":1}');
  assert.ok(inputSummary({ a: "y".repeat(300) }, "Custom").endsWith("..."));
});

test("the collapsed line labels the answer", () => {
  assert.equal(decisionBadge("allow")?.label, "Allowed");
  assert.equal(decisionBadge("deny")?.label, "Denied");
  assert.equal(decisionBadge(undefined), null);
});

test("quick Allow only when the summary is the whole input", () => {
  assert.equal(quickAllow(pending("Bash", { command: "ls", description: "list" })), true);
  assert.equal(quickAllow(pending("Bash", { command: "ls", timeout: 5000 })), false);
  assert.equal(quickAllow(pending("Bash", { command: "a\nb" })), false);
  assert.equal(quickAllow(pending("Bash", { command: "x".repeat(201) })), false);
  assert.equal(quickAllow(pending("Bash", { command: "ls" }, { needs_review: true })), false);
  assert.equal(quickAllow(pending("Bash", { command: "ls" }, { truncated: true })), false);
  assert.equal(quickAllow(pending("AskUserQuestion", { questions: [{ question: "?" }] })), false);
  assert.equal(quickAllow(pending("apply_patch", { changes: [{ path: "a", diff: "x" }] })), false);
});

test("a chat card claims the full view only when it drew the whole input", () => {
  const ev = { id: 1, ts: 0, kind: "permission" };
  assert.equal(showsAllInput(undefined), false);
  assert.equal(showsAllInput(ev), false);
  assert.equal(showsAllInput({ ...ev, input: { command: "ls" }, truncated: true }), false);
  assert.equal(showsAllInput({ ...ev, input: { command: "ls\nrm" } }), true);
});
