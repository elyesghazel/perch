/**
 * When the running turn started: the daemon's clock when it sends one, else
 * the moment this client first saw the agent busy (older daemons).
 */
export function workingSince(busy: boolean, turnStartedMs: number | undefined, seenMs: number | null): number | null {
  if (!busy) return null;
  return turnStartedMs ?? seenMs;
}

/** "42s" or "3m 07s" between `since` and `now`; a client behind the daemon shows 0s. */
export function elapsed(since: number, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/**
 * The quiet row of a thread that waits for its helpers in the background
 * (#240): "Waiting for 2 helpers" and their names.
 */
export function waitingLabel(wait: { count: number; names?: string[] }): { title: string; detail: string } {
  const names = (wait.names ?? []).join(", ");
  if (wait.count <= 0) return { title: "Helpers settled", detail: "their results come next" };
  return { title: `Waiting for ${wait.count} ${wait.count === 1 ? "helper" : "helpers"}`, detail: names };
}
