// Pull requests that wake their thread (#182): what a link's chip says.
import type { PrLinkMeta, PrPendingMeta } from "./protocol";

/** `owner/repo#12` or a github.com pull request URL; null for anything else. */
export function prName(text: string): string | null {
  const t = text.trim();
  const url = /^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(t);
  const short = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(t);
  const found = url ?? short;
  if (!found || Number(found[2]) < 1) return null;
  return `${found[1]}#${found[2]}`;
}

/** One short line on what the link does now. */
export function prStatus(link: PrLinkMeta): string {
  if (link.ended) return link.waiting ? `${link.ended}, ${link.waiting} waiting` : link.ended;
  const parts: string[] = [link.watching ? "watching" : "stopped"];
  if (link.waiting) parts.push(`${link.waiting} waiting`);
  if (link.error) parts.push("GitHub unreachable");
  return parts.join(", ");
}

/** A mode where the thread asks for few or no tools, so text in its next
 * turn steers what it does unasked. */
export function prUnattended(provider: string, mode: string): boolean {
  return provider !== "codex" && (mode === "auto" || mode === "bypassPermissions" || mode === "acceptEdits");
}

/** The thread runs in a mode where events wait unless a person allowed them. */
export function prNeedsAllow(link: PrLinkMeta, provider: string, mode: string): boolean {
  if (!prUnattended(provider, mode)) return false;
  return link.allowed_mode !== mode;
}

/** One waiting event as plain text for the "Send now" confirm. */
export function prPendingLine(event: PrPendingMeta): string {
  const who = event.own ? `${event.author} (perch's own GitHub account)` : event.author;
  switch (event.kind) {
    case "comment":
      return `Comment by ${who}`;
    case "review":
      return `Review by ${who}: ${event.state ?? ""}`;
    case "review_comment":
      return `Review comment by ${who} on ${event.state ?? ""}`;
    case "ci":
      return event.state === "passed" ? `CI passed on ${event.author}` : `CI failed on ${event.author}`;
    case "conflict":
      return "The branch conflicts with the base branch";
    case "merged":
      return "Merged";
    case "closed":
      return "Closed without merging";
    default:
      return event.kind;
  }
}
