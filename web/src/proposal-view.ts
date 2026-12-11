// Schedules an agent proposed for its own thread (#183), apart from the
// screen: which ones wait, how each reads, the form it opens with, and how a
// daemon answer reads. The daemon checks everything again on accept.

import type { ProposalMeta, ReplyResult, ScheduleSpec } from "./protocol";
import { describeTiming } from "./schedule-form.ts";

/** The proposals to show, newest first. */
export function waitingProposals(proposals: ProposalMeta[] | null): ProposalMeta[] {
  return [...(proposals ?? [])].sort((a, b) => b.created_ms - a.created_ms || b.id - a.id);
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
