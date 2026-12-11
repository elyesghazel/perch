import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { ProposalMeta } from "../src/protocol.ts";
import { buildSpec, initialForm } from "../src/schedule-form.ts";
import { editedSpec, proposalName, proposalOutcome, proposalSpec, proposalTiming, waitingProposals } from "../src/proposal-view.ts";

const once: ProposalMeta = { id: 1, agent: "a-1", pane: 4, prompt: "look at CI\nthen report", once: "2027-01-15T08:00", reason: "build is flaky", created_ms: 10 };
const daily: ProposalMeta = { id: 2, agent: "a-2", prompt: "standup notes", cron: "30 7 * * 1-5", created_ms: 20 };

test("proposals are listed newest first and none while the list is unknown", () => {
  assert.deepEqual(waitingProposals(null), []);
  assert.deepEqual(waitingProposals([once, daily]).map((p) => p.id), [2, 1]);
});

test("a proposal's timing reads like a schedule's", () => {
  assert.equal(proposalTiming(once), "Once 2027-01-15 08:00");
  assert.equal(proposalTiming(daily), "Weekdays at 07:30");
});

test("the editor opens with the exact prompt and timing, locked to the thread", () => {
  const spec = proposalSpec(once, "claude");
  assert.equal(spec.thread, "a-1");
  assert.equal(spec.prompt, once.prompt);
  assert.equal(spec.once, "2027-01-15T08:00");
  assert.equal(spec.cron, "");
  assert.equal(spec.cwd, "");
  const form = initialForm(spec, "claude");
  assert.equal(form.target, "thread");
  assert.equal(form.thread, "a-1");
  assert.equal(form.timing, "once");
  const repeat = proposalSpec(daily, "claude");
  assert.equal(repeat.once, undefined);
  assert.equal(repeat.cron, "30 7 * * 1-5");
});

test("an edit keeps the proposing thread whatever the form held", () => {
  const spec = buildSpec({ ...initialForm(proposalSpec(daily, "claude"), "claude"), target: "thread", thread: "someone-else" }, new Date(2027, 0, 1));
  assert.ok(typeof spec !== "string");
  assert.equal(editedSpec(daily, spec).thread, "a-2");
});

test("the name is one plain line of the prompt", () => {
  assert.equal(proposalName(once), "Proposed: look at CI");
  assert.equal(proposalName({ prompt: "x\u001b[31m".repeat(40) }).length <= 60, true);
  assert.ok(!proposalName({ prompt: "a\u001bb" }).includes("\u001b"));
});

test("a daemon answer is an error text or null", () => {
  assert.equal(proposalOutcome({ Ok: { ok: true } }), null);
  assert.equal(proposalOutcome({ Ok: { ok: false, error: "already in the past" } }), "already in the past");
  assert.equal(proposalOutcome({ Err: "view-only device" }), "view-only device");
});

test("the card is plain text with Accept, Edit and Reject, and does not render markup", () => {
  const src = readFileSync(new URL("../src/proposals.tsx", import.meta.url), "utf8");
  for (const label of ["Accept", "Edit", "Reject"]) assert.match(src, new RegExp(`>\\s*${label}\\s*<`));
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|Markdown/);
  // The prompt and reason go through `visible`, as text.
  assert.match(src, /visible\(proposal\.prompt\)/);
  assert.match(src, /visible\(proposal\.reason\)/);
  // Accept sends no schedule of its own; only Edit carries one.
  assert.match(src, /op: "proposal_accept", id: proposal\.id \}/);
});

test("the editor locks the thread when it opens a proposal", () => {
  const src = readFileSync(new URL("../src/schedules.tsx", import.meta.url), "utf8");
  assert.match(src, /lock \? \(/);
  assert.match(src, /readOnly disabled/);
});
