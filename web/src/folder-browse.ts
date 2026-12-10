// The folder browser on New task (#75): what the daemon's `browse_folders`
// answers, and the plain logic that turns typing into a listing request and
// a listing into suggestions.

export interface BrowseDir {
  name: string;
  hidden: boolean;
}

export interface Listing {
  /** The folder's real location, links resolved. */
  path: string;
  parent: string | null;
  dirs: BrowseDir[];
  /** The daemon stopped at its cap: more folders are there than listed. */
  truncated: boolean;
}

/** What a listing was asked for. */
export interface Asked {
  dir: string | null;
  prefix: string;
  hidden: boolean;
}

export type BrowseResult = { listing: Listing } | { error: string };

/** Asks the daemon; undefined where the daemon can't browse. */
export type BrowseFn = (path: string | null, prefix: string, hidden: boolean) => Promise<BrowseResult>;

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** The `browse_folders` reply, keeping well-formed entries only. */
export function listingOf(value: unknown): Listing | null {
  const o = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const path = str(o.path);
  if (!path || !path.startsWith("/") || !Array.isArray(o.dirs)) return null;
  const dirs = o.dirs.flatMap((d): BrowseDir[] => {
    const e = (d && typeof d === "object" ? d : {}) as Record<string, unknown>;
    const name = str(e.name);
    return name && !name.includes("/") ? [{ name, hidden: e.hidden === true }] : [];
  });
  return { path, parent: str(o.parent), dirs, truncated: o.truncated === true };
}

/** Join a folder and a name from a listing. */
export function joinPath(dir: string, name: string): string {
  return dir.endsWith("/") ? dir + name : `${dir}/${name}`;
}

/** A typed path as the folder to list and the name begun in it, or null when
 * it is not a full path yet ("/srv/ap" is "/srv/" and "ap"). */
export function splitTyped(typed: string): { dir: string; prefix: string } | null {
  const text = typed.trim();
  if (!text.startsWith("/")) return null;
  const cut = text.lastIndexOf("/");
  return { dir: text.slice(0, cut + 1), prefix: text.slice(cut + 1) };
}

/** The request typing calls for, null when there is nothing to list. */
export function wanted(typed: string, hidden: boolean): Asked | null {
  const split = splitTyped(typed);
  return split ? { ...split, hidden } : null;
}

const lower = (s: string) => s.toLowerCase();

/** Whether a listing already holds what `want` would list: the same folder, a
 * shorter filter, and nothing cut off by the daemon's cap (unless the filter
 * is the same). */
export function covers(have: { asked: Asked; truncated: boolean } | null, want: Asked): boolean {
  if (!have || have.asked.dir !== want.dir || have.asked.hidden !== want.hidden) return false;
  const a = lower(have.asked.prefix);
  const w = lower(want.prefix);
  return a === w || (!have.truncated && w.startsWith(a));
}

/** The folders a listing offers for what is typed: the ones whose names begin
 * with the name typed so far, as full paths in the folder as it was typed. */
export function listedDirs(
  have: { asked: Asked; listing: Listing } | null,
  typed: string,
  hidden: boolean,
): { path: string; hidden: boolean }[] {
  const want = wanted(typed, hidden);
  if (!want || !have || !covers({ asked: have.asked, truncated: have.listing.truncated }, want)) return [];
  const prefix = lower(want.prefix);
  return have.listing.dirs
    .filter((d) => lower(d.name).startsWith(prefix))
    .map((d) => ({ path: joinPath(want.dir!, d.name), hidden: d.hidden }));
}
