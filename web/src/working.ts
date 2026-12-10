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
