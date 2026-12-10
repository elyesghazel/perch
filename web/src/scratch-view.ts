// The Scratch tab's data (#113): what the daemon's `scratch_list` says, as
// plain values for the panel, and the text shown for sizes and usage.

import type { PaneId, PaneMeta, ReplyResult } from "./protocol";

export interface ScratchFile {
  path: string;
  bytes: number;
  modified_ms: number;
}

export interface ScratchListing {
  files: ScratchFile[];
  /** More files than the list holds. */
  more: boolean;
  used_bytes: number;
  max_bytes: number;
  full: boolean;
  keep_days: number;
}

/** A listing from a `scratch_list` reply, or the reason there is none. */
export function parseListing(result: ReplyResult): ScratchListing | { error: string } {
  if ("Err" in result) return { error: result.Err };
  const r = result.Ok as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return { error: "no answer" };
  if (r.ok !== true) return { error: typeof r.error === "string" ? r.error : "no scratch folder" };
  const files: ScratchFile[] = [];
  if (Array.isArray(r.files)) {
    for (const f of r.files) {
      const item = f as Record<string, unknown>;
      if (item && typeof item.path === "string" && item.path !== "") {
        files.push({
          path: item.path,
          bytes: num(item.bytes),
          modified_ms: num(item.modified_ms),
        });
      }
    }
  }
  return {
    files,
    more: r.more === true,
    used_bytes: num(r.used_bytes),
    max_bytes: num(r.max_bytes),
    full: r.full === true,
    keep_days: num(r.keep_days),
  };
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** The reply of `scratch_delete`: null when the file is gone, else why not. */
export function deleteError(result: ReplyResult): string | null {
  if ("Err" in result) return result.Err;
  const r = result.Ok as { ok?: unknown; error?: unknown } | null;
  if (r?.ok === true) return null;
  return typeof r?.error === "string" ? r.error : "could not delete the file";
}

/** 1024-based, as the daemon counts `max_mb`. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = value >= 100 || Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(1);
  return `${text} ${units[unit]}`;
}

/** "12 MB of 1 GB used", or the full message. */
export function usageText(listing: Pick<ScratchListing, "used_bytes" | "max_bytes" | "full">): string {
  const used = `${formatSize(listing.used_bytes)} of ${formatSize(listing.max_bytes)}`;
  return listing.full ? `Scratch space is full: ${used} used` : `${used} used`;
}

/** The bar turns warm from 80 % and red when full. */
export function usageTone(listing: Pick<ScratchListing, "used_bytes" | "max_bytes" | "full">): "warn" | "bad" | undefined {
  if (listing.full) return "bad";
  return listing.max_bytes > 0 && listing.used_bytes / listing.max_bytes >= 0.8 ? "warn" : undefined;
}

/** "5 min ago", "yesterday", or a date; `now` is a parameter for tests. */
export function modifiedText(ms: number, now: number = Date.now()): string {
  if (ms <= 0) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  const days = Math.floor(s / 86_400);
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return new Date(ms).toLocaleDateString();
}

/** The folder part and the file name of a listed path. */
export function splitPath(path: string): { dir: string; name: string } {
  const at = path.lastIndexOf("/");
  return at < 0 ? { dir: "", name: path } : { dir: path.slice(0, at + 1), name: path.slice(at + 1) };
}

/** The thread itself first, then the delegates it started (#112), each with
 * the pane to ask. Only agent panes have a scratch folder. */
export function scratchSources(pane: PaneId, panes: Iterable<PaneMeta>): { pane: PaneId; own: boolean }[] {
  const out = [{ pane, own: true }];
  for (const p of panes) {
    if (p.parent === pane && p.agent && p.id !== pane) out.push({ pane: p.id, own: false });
  }
  return out;
}
