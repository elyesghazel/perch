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

/** Who or what can start a run of a watcher with this source, said plainly
 * for the confirm (#183). `gate`: whether its events wait for approval. */
export function whoStarts(type: string, gate: "ask" | "auto"): string {
  const approval = "and each one waits for your approval first";
  const unattended =
    gate === "auto" ? "and since it is set to Start automatically, the run begins without your approval" : approval;
  switch (type) {
    case "github_issues":
    case "github_review_comments":
      return `An issue or comment whose GitHub author is on its allowed list, ${approval}.`;
    case "github_ci":
      return `A failed workflow run whose actor is on its allowed list, ${unattended}. The run's logs and commit text are written by whoever pushed.`;
    case "mail":
      return `A mail whose From is on its allowed list (a From line can be forged), ${approval}.`;
    case "webhook":
      return `Anyone who has its webhook address and secret, with any body they like, ${unattended}.`;
    case "files":
      return `Any person or program that can write a file in its folder, with any content, ${unattended}.`;
    case "mcp":
      return `A remote MCP client you connected, with any task text, ${approval}.`;
    default:
      return `Its timer, ${unattended}.`;
  }
}
