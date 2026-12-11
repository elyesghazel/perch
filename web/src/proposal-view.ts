// What agents proposed (#183 schedules, #186 threads), apart from the
// screen: which ones wait, how each reads, the form a schedule opens with,
// and how a daemon answer reads. The daemon checks everything again on
// accept.

import type { ProposalMeta, ReplyResult, ScheduleSpec } from "./protocol";
import { describeTiming } from "./schedule-form.ts";

/** The proposals to show, newest first. */
export function waitingProposals(proposals: ProposalMeta[] | null): ProposalMeta[] {
  return [...(proposals ?? [])].sort((a, b) => b.created_ms - a.created_ms || b.id - a.id);
}

/** A schedule for the agent's own thread: the only kind with an editor. */
export function isScheduleProposal(p: Pick<ProposalMeta, "kind">): boolean {
  return (p.kind ?? "schedule") === "schedule";
}

/** What accepting it adds or does, for the card's code box (#314): a
 * schedule's prompt then its timing, any other kind's title or target then
 * its prompt. Plain text; the card passes it through `visible`. */
export function proposalCode(p: ProposalMeta): string {
  const question = proposalQuestion(p);
  const parts = isScheduleProposal(p) ? [p.prompt, question] : [question, p.prompt];
  return parts.filter(Boolean).join(" · ");
}

/** The card's subtitle. */
export function proposalHeading(p: Pick<ProposalMeta, "kind">): string {
  switch (p.kind ?? "schedule") {
    case "thread":
      return "Proposes a new thread";
    case "settle":
      return "Proposes to settle a thread";
    case "archive":
      return "Proposes to archive a thread";
    default:
      return "Proposes a schedule";
  }
}

/** One plain line, without control characters. */
function line(text: string | undefined): string {
  return ((text ?? "").split("\n")[0] ?? "").replace(/\p{Cc}/gu, "").trim();
}

/** The card's main line: when a schedule runs, a new thread's title, or the
 * thread a settle or archive would change, by perch's own title for it. */
export function proposalQuestion(p: ProposalMeta): string {
  switch (p.kind ?? "schedule") {
    case "thread":
      return line(p.title) || "A new thread";
    case "settle":
      return `Settle: ${line(p.target_title) || line(p.target) || "a thread"}`;
    case "archive":
      return `Archive: ${line(p.target_title) || line(p.target) || "a thread"}`;
    default:
      return proposalTiming(p);
  }
}

/** What accepting does, in the card's small print. */
export function proposalNote(p: Pick<ProposalMeta, "kind">): string {
  switch (p.kind ?? "schedule") {
    case "thread":
      return "It starts as a new thread in this folder with the default agent, in the default mode, and asks for permissions like any thread. Nothing starts until you accept.";
    case "settle":
      return "Settling moves the thread out of the active list; you can restore it. Nothing changes until you accept.";
    case "archive":
      return "Archiving puts the thread away; you can restore it. Nothing changes until you accept.";
    default:
      return "It runs in this thread as a new turn and asks for permissions like any turn. Nothing is scheduled until you accept.";
  }
}

/** When it would run, for people: "Once 2027-01-15 08:00", "Daily at 09:00". */
export function proposalTiming(p: Pick<ProposalMeta, "once" | "cron">): string {
  return describeTiming({ cron: p.cron ?? "", once: p.once });
}

/** A one-line name for the schedule an edit creates (the daemon names it too). */
export function proposalName(p: Pick<ProposalMeta, "prompt">): string {
  const first = (p.prompt.split("\n")[0] ?? "").replace(/\p{Cc}/gu, "").trim();
  return `Proposed: ${first.slice(0, 48)}`.trim();
}

/** The editor's starting point: the proposal's prompt and timing, locked to
 * its thread. The preset and folder are the daemon's to fill in. */
export function proposalSpec(p: ProposalMeta, preset: string): ScheduleSpec {
  const spec: ScheduleSpec = {
    name: proposalName(p),
    cron: p.once ? "" : (p.cron ?? ""),
    preset,
    prompt: p.prompt,
    cwd: "",
    enabled: true,
    thread: p.agent,
  };
  if (p.once) spec.once = p.once;
  return spec;
}

/** What the accept request carries after an edit: only the prompt and timing
 * matter, the thread is the proposal's whatever the form holds. */
export function editedSpec(p: ProposalMeta, edited: ScheduleSpec): ScheduleSpec {
  return { ...edited, thread: p.agent };
}

/** The error of a daemon answer, or null when it went through. */
export function proposalOutcome(result: ReplyResult): string | null {
  if ("Err" in result) return result.Err;
  const body = result.Ok as { ok?: boolean; error?: string } | null;
  return body?.ok === false ? (body.error ?? "failed") : null;
}
