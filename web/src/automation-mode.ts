// Auto or Bypass for schedules and watchers (#183): which picks ask first.

const BYPASS = "bypassPermissions";

/** A watcher source whose events carry text other people wrote: every one
 * but a timer. */
export function outsideSource(type: string): boolean {
  return type !== "schedule";
}

/** Whether raising an automation to `mode` asks first: always for Bypass,
 * and for Auto too when outside text feeds it. Back to Ask never does. */
export function automationNeedsConfirm(mode: string | null, outside: boolean): boolean {
  if (mode === BYPASS) return true;
  return mode === "auto" && outside;
}
