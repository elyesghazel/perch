// Secret requests of agents (#184), apart from the screen: which ones wait,
// where they show, what an answer sends, and how a daemon answer reads. The
// values only live in the card's inputs until they are sent; the daemon
// writes them to private files and checks everything again.

import type { PaneId, ReplyResult, Request, SecretField, SecretRequestMeta } from "./protocol";

/** The requests to show, newest first. */
export function waitingSecrets(list: SecretRequestMeta[] | null): SecretRequestMeta[] {
  return [...(list ?? [])].sort((a, b) => b.created_ms - a.created_ms || b.id - a.id);
}

/** The requests of one thread. */
export function secretsOf(list: SecretRequestMeta[] | null, agent: string | undefined): SecretRequestMeta[] {
  return agent ? waitingSecrets(list).filter((s) => s.agent === agent) : [];
}

/** The panes with a waiting request: their card stands in for the plain
 * "needs you" item of the inbox. */
export function secretPanes(list: SecretRequestMeta[] | null): Set<PaneId> {
  return new Set((list ?? []).flatMap((s) => (s.pane === undefined ? [] : [s.pane])));
}

/** A field that asks for a one-time code, which a phone may fill in from a message. */
export function isCodeField(field: SecretField): boolean {
  return /(^|[^a-z])(otp|totp|2fa|mfa|one[- ]?time|verification|code)([^a-z]|$)/i.test(`${field.name.replaceAll("_", " ")} ${field.label}`);
}

/** Empty inputs, one per field. */
export function blankValues(request: SecretRequestMeta): Record<string, string> {
  return Object.fromEntries(request.fields.map((f) => [f.name, ""]));
}

/** The answer request for what was typed, or why it can't go yet. Only the
 * fields asked for are sent, each one filled in. */
export function answerRequest(request: SecretRequestMeta, values: Record<string, string>): { req: Request } | { error: string } {
  const out: Record<string, string> = {};
  for (const field of request.fields) {
    const value = values[field.name] ?? "";
    if (!value) return { error: `Fill in ${field.label}, or decline.` };
    out[field.name] = value;
  }
  return { req: { op: "secret_answer", id: request.id, values: out } };
}

/** How long is left, for people: "9 min left", "under a minute left". */
export function timeLeft(request: Pick<SecretRequestMeta, "expires_ms">, now: number): string {
  const ms = request.expires_ms - now;
  if (ms <= 0) return "expired";
  if (ms < 60_000) return "under a minute left";
  return `${Math.ceil(ms / 60_000)} min left`;
}

/** The error of a daemon answer, or null when it went through. */
export function secretOutcome(result: ReplyResult): string | null {
  if ("Err" in result) return result.Err;
  const body = result.Ok as { ok?: boolean; error?: string } | null;
  return body?.ok === false ? (body.error ?? "failed") : null;
}
