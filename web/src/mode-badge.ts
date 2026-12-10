// Which per-thread mode badge a row carries (#232). A thread in the saved
// default mode (#137) carries none: when Bypass is the default, a red badge
// on every row says nothing. Only a thread that differs is marked.

const BYPASS = "bypassPermissions";

/** "bypass": the red warning badge. "other": a quiet marker naming the
 * thread's own mode, on a thread that left a Bypass default. null: none. */
export type ModeBadgeKind = "bypass" | "other" | null;

export function threadModeBadge(
  provider: string | null | undefined,
  mode: string | null | undefined,
  defaults: Record<string, string | null> | undefined,
): ModeBadgeKind {
  if (!provider) return null;
  const bypassDefault = defaults?.[provider] === BYPASS;
  if (mode === BYPASS) return bypassDefault ? null : "bypass";
  return bypassDefault ? "other" : null;
}
