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

/** One waiting event for the "Send now" confirm: its first line, and the
 * GitHub text below it, in full. */
export function prPendingParts(event: PrPendingMeta): { head: string; body: string } {
  const cut = event.text.indexOf("\n");
  const head = (cut < 0 ? event.text : event.text.slice(0, cut)).replace(/^- /, "");
  const body = cut < 0 ? "" : event.text.slice(cut + 1);
  return { head: event.own ? `${head} (perch's own GitHub account)` : head, body };
}

/** The keys a confirmed "Send now" names: what the confirm showed. */
export function prShownKeys(link: PrLinkMeta): string[] {
  return (link.pending ?? []).map((event) => event.key);
}
