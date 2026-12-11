import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { ProposalMeta } from "../src/protocol.ts";
import { buildSpec, initialForm } from "../src/schedule-form.ts";
import {
  editedSpec, isScheduleProposal, proposalCode, proposalHeading, proposalName, proposalNote, proposalOutcome, proposalQuestion, proposalSpec, proposalTiming,
  waitingProposals,
} from "../src/proposal-view.ts";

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

test("the card is plain text with Add or Accept, Edit and Decline, and does not render markup", () => {
  const src = readFileSync(new URL("../src/proposals.tsx", import.meta.url), "utf8");
  for (const label of ["Edit", "Decline"]) assert.match(src, new RegExp(`>\\s*${label}\\s*<`));
  assert.match(src, /\{schedule \? "Add" : "Accept"\}/);
  assert.doesNotMatch(src, /dangerouslySetInnerHTML|Markdown/);
  // The prompt, timing and reason go through `visible`, as text.
  assert.match(src, /visible\(proposalCode\(proposal\)\)/);
  assert.match(src, /visible\(proposal\.reason\)/);
  // Accept sends no schedule of its own; only Edit carries one.
  assert.match(src, /op: "proposal_accept", id: proposal\.id \}/);
});

test("the editor locks the thread when it opens a proposal", () => {
  const src = readFileSync(new URL("../src/schedules.tsx", import.meta.url), "utf8");
  assert.match(src, /lock \? \(/);
  assert.match(src, /readOnly disabled/);
});

const newThread: ProposalMeta = {
  id: 3, agent: "a-3", pane: 7, kind: "thread", prompt: "write the release notes", folder: "/work/app", title: "Release\u001b notes\nsecond line", created_ms: 30,
};
const settle: ProposalMeta = { id: 4, agent: "a-3", pane: 7, kind: "settle", prompt: "", target: "a-9", target_title: "Old bug hunt", target_pane: 9, created_ms: 40 };
const archive: ProposalMeta = { id: 5, agent: "a-3", kind: "archive", prompt: "", target: "a-8", created_ms: 50 };

test("a proposal without a kind is a schedule, and only a schedule has an editor", () => {
  assert.equal(isScheduleProposal(once), true);
  assert.equal(isScheduleProposal({ kind: "schedule" }), true);
  for (const p of [newThread, settle, archive]) assert.equal(isScheduleProposal(p), false);
});

test("each kind reads as what accepting it does", () => {
  assert.equal(proposalHeading(once), "Proposes a schedule");
  assert.equal(proposalHeading(newThread), "Proposes a new thread");
  assert.equal(proposalHeading(settle), "Proposes to settle a thread");
  assert.equal(proposalHeading(archive), "Proposes to archive a thread");
  assert.equal(proposalQuestion(once), "Once 2027-01-15 08:00");
  // One plain line of the suggested title.
  assert.equal(proposalQuestion(newThread), "Release notes");
  assert.equal(proposalQuestion({ ...newThread, title: undefined }), "A new thread");
  // perch's own title for the target, else its id.
  assert.equal(proposalQuestion(settle), "Settle: Old bug hunt");
  assert.equal(proposalQuestion(archive), "Archive: a-8");
  assert.match(proposalNote(newThread), /default agent, in the default mode/);
  assert.match(proposalNote(newThread), /Nothing starts until you accept/);
  assert.match(proposalNote(settle), /Nothing changes until you accept/);
  assert.match(proposalNote(archive), /restore/);
  assert.match(proposalNote(once), /Nothing is scheduled until you accept/);
});

test("the card's code box says what accepting adds", () => {
  assert.equal(proposalCode(once), "look at CI\nthen report · Once 2027-01-15 08:00");
  assert.equal(proposalCode({ ...once, prompt: "" }), "Once 2027-01-15 08:00");
  assert.equal(proposalCode(newThread), "Release notes · write the release notes");
  assert.equal(proposalCode(settle), "Settle: Old bug hunt");
});

test("thread proposals are listed with schedules, newest first", () => {
  assert.deepEqual(waitingProposals([once, settle, newThread, daily]).map((p) => p.id), [4, 3, 2, 1]);
});

test("the card shows a thread proposal as text, with Edit only for schedules", () => {
  const src = readFileSync(new URL("../src/proposals.tsx", import.meta.url), "utf8");
  assert.match(src, /visible\(proposal\.folder\)/);
  assert.match(src, /visible\(proposalCode\(proposal\)\)/);
  assert.match(src, /\{schedule && openPane !== undefined && \(\s*<Button variant="quiet" size="small" disabled=\{!live \|\| busy\} onClick=\{\(\) => setEditing\(true\)\}>Edit/);
  assert.match(src, /\{schedule && editing && \(/);
  assert.match(src, /Open target/);
  // Accept is the same request for every kind: the daemon tells them apart.
  assert.equal(src.match(/op: "proposal_accept", id: proposal\.id \}/g)?.length, 1);
});

test("thread access has its own settings group, both off unless turned on", () => {
  const src = readFileSync(new URL("../src/daemon-sections.tsx", import.meta.url), "utf8");
  assert.match(src, /title: "Thread access"/);
  assert.match(src, /key: "agents\.thread_access", kind: "bool"/);
  assert.match(src, /key: "agents\.thread_access_archived", kind: "bool"/);
});

test("the settings say a closed thread stays readable", () => {
  const src = readFileSync(new URL("../src/daemon-sections.tsx", import.meta.url), "utf8");
  assert.match(src, /closed ones included/);
  assert.match(src, /A closed thread is not archived and stays readable/);
});

test("a request card's kind line wraps instead of being cut on a phone", () => {
  const css = readFileSync(new URL("../src/ui/ui.css", import.meta.url), "utf8");
  const rule = css.match(/\.k-need \.k-task-l2 \{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /white-space: normal/);
  assert.match(rule, /flex-wrap: wrap/);
});
