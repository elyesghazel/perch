// Moving an idle thread to another provider from the model picker (#185).
// Kept free of imports (but types) so node can test it as is.
import type { AgentMeta } from "./protocol";

/** Who runs the models behind a provider: a conversation sent to a provider
 * of another vendor leaves the one it was with. An unknown provider (an
 * agent over ACP) is its own vendor. */
export function vendorOf(provider: string): string {
  if (provider === "claude") return "Anthropic";
  if (provider === "codex") return "OpenAI";
  return provider;
}

/** Whether moving from `from` to `to` sends the conversation to another vendor. */
export function changesVendor(from: string, to: string): boolean {
  return vendorOf(from) !== vendorOf(to);
}

/** Whether the thread may move to another provider now: only when it is idle.
 * Not while a turn runs, helpers are awaited or a permission is open, not
 * while a handoff brief is being written, and never for a settled thread or a
 * profile session (it stays on its profile's provider). */
export function canSwitchProvider(agent: AgentMeta, live: boolean): boolean {
  return (
    live &&
    !agent.busy &&
    agent.pending.length === 0 &&
    !agent.waiting_for &&
    !agent.brief &&
    !agent.settled &&
    !agent.profile
  );
}

/** The accounts a thread can move to: another provider's, never its own
 * provider's (the daemon refuses that; its own models are picked as ever). */
export function switchTargets<T extends { provider: string }>(accounts: T[], provider: string): T[] {
  return accounts.filter((a) => a.provider !== provider);
}
