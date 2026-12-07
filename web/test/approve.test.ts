import { test } from "node:test";
import assert from "node:assert/strict";
import { terminalApproves } from "../src/approve.ts";

const ring = { kind: "attention" as const, message: "needs you" };

test("an agent CLI asking in a terminal pane gets Approve / Deny", () => {
  assert.equal(terminalApproves({ agent: null, ring, asking: true }), true);
});

test("a plain shell that rang never gets Approve (#132)", () => {
  // `perch notify`, a bell or an OSC 9 note from a shell with a half-typed line.
  assert.equal(terminalApproves({ agent: null, ring, asking: false }), false);
  // A daemon that predates `asking` leaves it out: no Enter either.
  assert.equal(terminalApproves({ agent: null, ring }), false);
});

test("no attention ring, nothing to approve", () => {
  assert.equal(terminalApproves({ agent: null, ring: null, asking: true }), false);
  assert.equal(terminalApproves({ agent: null, ring: { kind: "done", message: "done" }, asking: true }), false);
});

test("structured agent panes answer requests, not keys", () => {
  const agent = { id: "a" } as unknown as NonNullable<Parameters<typeof terminalApproves>[0]["agent"]>;
  assert.equal(terminalApproves({ agent, ring, asking: true }), false);
});
