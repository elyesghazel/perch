// Pull requests that wake their thread (#182): what a link's chip says.
import type { PrLinkMeta } from "./protocol";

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

/** The thread runs in a mode where events wait unless a person allowed them. */
export function prNeedsAllow(link: PrLinkMeta, provider: string, mode: string): boolean {
  if (provider === "codex" || (mode !== "auto" && mode !== "bypassPermissions")) return false;
  return link.allowed_mode !== mode;
}
