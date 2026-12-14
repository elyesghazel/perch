// The sidebar's one thread list (#162): threads grouped by project, folder or
// not at all, sorted by recent activity, by what needs you, or by name, each
// with its helpers nested under it. Pure, so the order can be tested; the
// sidebar draws what this returns.

import { CHATS_KEY } from "./chats.ts";
import type { Activity, ProjectView, WorkspaceView } from "./model.ts";
import type { PaneId, PaneMeta } from "./protocol.ts";
import { workspaceRow } from "./side-tree.ts";
import { splitSettled } from "./threads.ts";

export type GroupBy = "project" | "folder" | "none";
export type SortBy = "recent" | "needs" | "name";

export const GROUP_BY: readonly { value: GroupBy; label: string }[] = [
  { value: "project", label: "Project" },
  { value: "folder", label: "Folder" },
  { value: "none", label: "None" },
];
export const SORT_BY: readonly { value: SortBy; label: string }[] = [
  { value: "recent", label: "Recent activity" },
  { value: "needs", label: "Needs you first" },
  { value: "name", label: "Name" },
];

/** What the list remembers in this browser. `subs` holds the helper lists
 * opened or closed by hand, by thread; the rest follow their helpers. */
export interface ListPrefs {
  group: GroupBy;
  sort: SortBy;
  closed: string[];
  subs: Record<string, boolean>;
}

export const DEFAULT_PREFS: ListPrefs = { group: "project", sort: "recent", closed: [], subs: {} };

/** The stored prefs; anything unreadable falls back to the defaults. */
export function readPrefs(raw: string | null): ListPrefs {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? "null");
  } catch {
    return DEFAULT_PREFS;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return DEFAULT_PREFS;
  const v = value as Record<string, unknown>;
  const subs: Record<string, boolean> = {};
  if (v.subs && typeof v.subs === "object" && !Array.isArray(v.subs)) {
    for (const [key, open] of Object.entries(v.subs)) if (typeof open === "boolean") subs[key] = open;
  }
  return {
    group: GROUP_BY.some((g) => g.value === v.group) ? (v.group as GroupBy) : DEFAULT_PREFS.group,
    sort: SORT_BY.some((s) => s.value === v.sort) ? (v.sort as SortBy) : DEFAULT_PREFS.sort,
    closed: Array.isArray(v.closed) ? v.closed.filter((k): k is string => typeof k === "string") : [],
    subs,
  };
}

export function toggleKey(list: string[], key: string): string[] {
  return list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
}

/** A thread row and the helper panes started from it, nested. */
export interface ThreadItem {
  pane: PaneMeta;
  /** The workspace it lives in. */
  ws: WorkspaceView;
  helpers: ThreadItem[];
}

/** Threads of a group under one heading: a workspace whose name says more
 * than the group's (a worktree, a named workspace), or none. */
export interface Block {
  ws: WorkspaceView | null;
  threads: ThreadItem[];
}

export interface ListGroup {
  /** Stable across sessions: what `closed` stores. */
  key: string;
  label: string;
  /** The full path or a note, for the tooltip. */
  title: string;
  kind: "repo" | "folder" | "nofolder" | "all";
  /** Flat threads first, then the workspaces with their own heading. */
  blocks: Block[];
  /** Put-aside threads, behind a "Settled" row. */
  settled: { ws: WorkspaceView; pane: PaneMeta }[];
  /** The workspaces in it, in daemon order: the heading's actions act on the first. */
  workspaces: WorkspaceView[];
  /** Threads listed, helpers included. */
  count: number;
  /** The most urgent state inside. */
  activity: Activity;
}

export interface ListOptions {
  group: GroupBy;
  sort: SortBy;
  state(pane: PaneMeta): Activity;
  title(pane: PaneMeta): string;
}

const rank: Record<Activity, number> = { needs: 0, parked: 1, working: 2, done: 3, idle: 4, exited: 5 };

function stamp(at: { secs_since_epoch: number; nanos_since_epoch: number } | undefined): number {
  return at ? at.secs_since_epoch * 1000 + at.nanos_since_epoch / 1e6 : 0;
}

/** When a thread last did something, as far as the daemon says: its newest
 * ring, the start of its running turn, its plan's last change. 0: unknown. */
export function lastActive(pane: PaneMeta): number {
  return Math.max(
    stamp(pane.ring?.at),
    pane.agent?.meters?.turn_started_ms ?? 0,
    pane.agent?.plan?.updated_ms ?? 0,
  );
}

/** A thread's time in the list: "now", "4m", "2h", "Mon", "3 Dec". */
export function ago(ms: number, now: number): string {
  if (!ms) return "";
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  const date = new Date(ms);
  if (minutes < 6 * 24 * 60) return date.toLocaleDateString("en-GB", { weekday: "short" });
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function basename(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || trimmed || "/";
}

/** The pane a workspace is known by: its focused top-level one. */
function lead(w: WorkspaceView): PaneMeta | undefined {
  return (w.agents.find((a) => a.pane.id === w.ws.focus && a.depth === 0) ?? w.agents[0])?.pane;
}

/** Which group a workspace falls in. A project is a git repository, so its
 * worktrees sit together; a folder outside one is a group of its own. */
function groupOf(
  project: ProjectView,
  w: WorkspaceView,
  by: GroupBy,
  repos: ProjectView[],
): Pick<ListGroup, "key" | "label" | "title" | "kind"> {
  if (by === "none") return { key: "all", label: "Threads", title: "", kind: "all" };
  const cwd = project.key === CHATS_KEY ? null : (w.ws.worktree?.path ?? lead(w)?.cwd ?? null);
  // A terminal knows no repository; its folder inside one still puts it there.
  const repo =
    project.key !== "" && project.key !== CHATS_KEY
      ? project
      : cwd
        ? repos.find((r) => cwd === r.key || cwd.startsWith(`${r.key.replace(/\/+$/, "")}/`))
        : undefined;
  if (by === "project" && repo) {
    return { key: `repo:${repo.key}`, label: repo.label, title: repo.title, kind: "repo" };
  }
  if (!cwd) return { key: "nofolder", label: "No folder", title: "Chats and terminals without a folder", kind: "nofolder" };
  return { key: `dir:${cwd}`, label: basename(cwd), title: cwd, kind: "folder" };
}

/** The one list: groups in order, each with its blocks and settled threads. */
export function threadList(projects: ProjectView[], opts: ListOptions): ListGroup[] {
  const { state, title } = opts;
  // Daemon order breaks ties, so equal rows don't swap places.
  const order = new Map<PaneId, number>();
  const wsOf = new Map<PaneId, WorkspaceView>();
  const shownByWs = new Map<WorkspaceView, PaneMeta[]>();
  const settledByWs = new Map<WorkspaceView, PaneMeta[]>();
  for (const project of projects) {
    for (const w of project.workspaces) {
      const { shown, settled } = splitSettled(w.agents.filter(({ pane }) => !pane.agent?.home));
      shownByWs.set(w, shown.map((n) => n.pane));
      settledByWs.set(w, settled.map((n) => n.pane));
      for (const { pane } of shown) {
        order.set(pane.id, order.size);
        wsOf.set(pane.id, w);
      }
    }
  }
  // A helper sits under its parent even when the two are in different workspaces.
  const parentOf = (pane: PaneMeta) =>
    pane.parent !== null && pane.parent !== pane.id && wsOf.has(pane.parent) ? pane.parent : null;
  const children = new Map<PaneId, PaneMeta[]>();
  for (const panes of shownByWs.values()) {
    for (const pane of panes) {
      const parent = parentOf(pane);
      if (parent !== null) children.set(parent, [...(children.get(parent) ?? []), pane]);
    }
  }
  const seen = new Set<PaneId>();
  const item = (pane: PaneMeta): ThreadItem => {
    seen.add(pane.id);
    const helpers = (children.get(pane.id) ?? []).filter((c) => !seen.has(c.id)).map(item);
    return { pane, ws: wsOf.get(pane.id)!, helpers };
  };

  // A thread sorts by its own activity and its helpers' (a working helper keeps it on top).
  const recentOf = (t: ThreadItem): number => Math.max(lastActive(t.pane), ...t.helpers.map(recentOf));
  const stateOf = (t: ThreadItem): number => Math.min(rank[state(t.pane)], ...t.helpers.map(stateOf));
  const cmp = (a: ThreadItem, b: ThreadItem): number => {
    if (opts.sort === "name") {
      const byName = title(a.pane).localeCompare(title(b.pane), undefined, { sensitivity: "base", numeric: true });
      if (byName) return byName;
    }
    if (opts.sort === "needs") {
      const byState = stateOf(a) - stateOf(b);
      if (byState) return byState;
    }
    if (opts.sort !== "name") {
      const byTime = recentOf(b) - recentOf(a);
      if (byTime) return byTime;
    }
    return order.get(a.pane.id)! - order.get(b.pane.id)!;
  };
  const best = (threads: ThreadItem[]) => [...threads].sort(cmp)[0];

  const repos = projects.filter((p) => p.key !== "" && p.key !== CHATS_KEY);
  const groups = new Map<string, ListGroup & { flat: ThreadItem[]; headed: Block[] }>();
  for (const project of projects) {
    for (const w of project.workspaces) {
      const at = groupOf(project, w, opts.group, repos);
      let group = groups.get(at.key);
      if (!group) {
        group = { ...at, blocks: [], settled: [], workspaces: [], count: 0, activity: "exited", flat: [], headed: [] };
        groups.set(at.key, group);
      }
      group.workspaces.push(w);
      for (const pane of settledByWs.get(w)!) group.settled.push({ ws: w, pane });
      const top = shownByWs.get(w)!.filter((pane) => parentOf(pane) === null && !seen.has(pane.id)).map(item);
      if (top.length === 0) continue;
      const own =
        opts.group !== "none" &&
        workspaceRow(w, group.kind === "nofolder" ? null : group.label, top.map((t) => title(t.pane)), project.key === CHATS_KEY);
      if (own) group.headed.push({ ws: w, threads: top });
      else group.flat.push(...top);
    }
  }
  // Panes left over by a parent cycle: listed flat rather than lost.
  for (const [id, w] of wsOf) {
    if (seen.has(id)) continue;
    const project = projects.find((p) => p.workspaces.includes(w))!;
    groups.get(groupOf(project, w, opts.group, repos).key)!.flat.push(item(w.agents.find((a) => a.pane.id === id)!.pane));
  }

  const out: ListGroup[] = [];
  for (const group of groups.values()) {
    const all = [...group.flat, ...group.headed.flatMap((b) => b.threads)];
    const walk = (t: ThreadItem): ThreadItem[] => [t, ...t.helpers.flatMap(walk)];
    const every = all.flatMap(walk);
    group.flat.sort(cmp);
    for (const block of group.headed) block.threads.sort(cmp);
    group.headed.sort((a, b) => cmp(best(a.threads), best(b.threads)));
    const { flat, headed, ...rest } = group;
    out.push({
      ...rest,
      blocks: [...(flat.length ? [{ ws: null, threads: flat }] : []), ...headed],
      count: every.length,
      activity: every.reduce<Activity>((acc, t) => (rank[state(t.pane)] < rank[acc] ? state(t.pane) : acc), "exited"),
    });
  }
  // No folder goes last; groups with nothing listed (only settled threads) after the rest.
  const top = (g: ListGroup) => best(g.blocks.flatMap((b) => b.threads));
  return out.sort((a, b) => {
    const last = Number(a.kind === "nofolder") - Number(b.kind === "nofolder");
    if (last) return last;
    const la = top(a);
    const lb = top(b);
    if (!la || !lb) return Number(!la) - Number(!lb);
    if (opts.sort === "name") return a.label.localeCompare(b.label, undefined, { sensitivity: "base", numeric: true });
    return cmp(la, lb);
  });
}

/** The helpers a thread's "sub-agents" fold lists. Pets (profile sessions)
 * have their own place on the row, so they are not listed again as plain
 * sub-agents; the helpers a pet started are, in its stead. */
export function subHelpers(t: ThreadItem): ThreadItem[] {
  return t.helpers.flatMap((h) => (h.pane.agent?.profile ? subHelpers(h) : [h]));
}

/** Whether a thread's helper list is open: as set by hand, else while a
 * helper works or waits on you. */
export function helpersOpen(
  pane: PaneMeta,
  helpers: { state: Activity | "failed" | "unknown" }[],
  subs: Record<string, boolean>,
): boolean {
  const set = subs[String(pane.id)];
  if (set !== undefined) return set;
  return helpers.some((h) => h.state === "working" || h.state === "needs");
}
