// Which provider and model run a thread, for the tooltip on a sub-agent's
// row (#242).

import type { AgentMeta } from "./protocol.ts";

/** A provider's name for people. */
export function providerName(provider: string): string {
  return provider === "claude" ? "Claude" : provider === "codex" ? "Codex" : provider === "acp" ? "ACP" : provider;
}

/** "Codex · gpt-5 · high": provider, the model it runs (or was picked) and
 * the reasoning effort when one is set. Empty without an agent. */
export function providerHint(agent: Pick<AgentMeta, "provider" | "model_name" | "model" | "picked_model" | "effort"> | null | undefined): string {
  if (!agent) return "";
  const model = agent.model_name || agent.model || agent.picked_model;
  return [providerName(agent.provider), model, agent.effort].filter(Boolean).join(" · ");
}
