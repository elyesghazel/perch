// The prompt queue (#80): what the composer does with a message, and how
// the queue cards describe and reorder their prompts.
import type { AgentMeta, QueuedPrompt } from "./protocol";
import { inheritsMode } from "./mode-badge.ts";

/** A message goes into the queue while a turn runs or others wait in it;
 * otherwise it is sent as a prompt. */
export function composerQueues(agent: Pick<AgentMeta, "busy" | "queue">): boolean {
  return agent.busy || (agent.queue?.length ?? 0) > 0;
}

/** Whether Stop shows: a turn runs, or a Codex pet's thread still opens
 * for a queued prompt (stopping it keeps the prompt queued). */
export function stops(agent: Pick<AgentMeta, "busy" | "starting">): boolean {
  return agent.busy || !!agent.starting;
}

/** The position one step up or down, or null at an end. */
export function stepTo(queue: QueuedPrompt[], id: number, step: -1 | 1): number | null {
  const at = queue.findIndex((q) => q.id === id);
  if (at < 0) return null;
  const to = at + step;
  return to < 0 || to >= queue.length ? null : to;
}

/** The line above the queued cards: when they go out. */
export function queueHead(agent: Pick<AgentMeta, "queue" | "queue_held" | "queue_held_restart">): string {
  if (agent.queue_held) {
    const why = agent.queue_held_restart ? "a perch restart" : "Stop";
    return `Queue held after ${why}: send one to go on`;
  }
  const count = agent.queue?.length ?? 0;
  return `${count} queued, sent ${count === 1 ? "when this turn ends" : "one per turn"}`;
}

/** What "Send now" does with this agent: steer the running turn, or start
 * one. A Codex pet takes nothing into a running turn: it goes next. */
export function sendNowLabel(agent: Pick<AgentMeta, "busy" | "provider" | "profile">): { label: string; title: string } {
  if (!agent.busy) return { label: "Send now", title: "Send this one next, now" };
  if (inheritsMode(agent.provider, agent.profile)) return { label: "Next", title: "Send this one first, once the turn ends" };
  return steers(agent.provider)
    ? { label: "Steer", title: "Add it to the running turn now" }
    : { label: "Steer", title: "This provider takes no message during a turn" };
}

/** What the steer key (#122) does for the focused agent: put the first
 * queued prompt into the running turn, or say why not. It never starts a
 * turn: a queue held after Stop or an error is released only from its card. */
export function steerQueued(
  agent: Pick<AgentMeta, "queue" | "busy" | "brief" | "provider" | "profile"> | null | undefined,
): { item: number } | { notice: string } {
  const first = agent?.queue?.[0];
  if (!agent || !first) return { notice: "Nothing is queued in this thread" };
  if (!agent.busy) return { notice: "No turn is running: use Send now on the queued message" };
  if (inheritsMode(agent.provider, agent.profile)) return { notice: "This pet takes no message during a turn: use Next on the queued message" };
  if (!steers(agent.provider)) return { notice: "This provider takes no message during a turn" };
  if (agent.brief?.state === "writing") return { notice: "Wait for the handoff brief, or stop it first" };
  return { item: first.id };
}

/** Providers that take a message into a running turn. */
export function steers(provider: string): boolean {
  return provider === "claude" || provider === "codex";
}
