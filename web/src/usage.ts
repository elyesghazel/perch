// Plan usage per account (#65): what the top bar, the popover and the tray
// show. The numbers are the provider's own report; a window whose reset time
// has passed says nothing any more and is left out until the next report.
//
// In the desktop app the other environments' accounts are shown too (#135),
// from what their pages last handed the shell. Two environments' rows are one
// account when their daemons read the same sign-in (the same hash of
// provider, organisation or workspace and user), or when they carry the same
// daemon id of it: both names lead to the same daemon. A row without a
// sign-in (an API key, an older CLI) stays its own, named by its environment.

import { brandName, presetLabel } from "./model-choice.ts";
import type { PaneMeta, ProviderUsage, UsageWindow } from "./protocol.ts";

/** The providers with a ring of their own: outer and inner. */
export const RINGS = ["claude", "codex"] as const;

export interface UsageRow {
  provider: string;
  /** Null for agents parked at a limit on an account that reported nothing. */
  account: string | null;
  /** The preset of the account's latest report. */
  label: string;
  /** Tells accounts apart; empty while a provider has only one row. */
  suffix: string;
  /** Agents on the account. */
  members: number;
  fiveHour: UsageWindow | null;
  weekly: UsageWindow | null;
  /** A window is full, or an agent is parked at the limit. */
  atLimit: boolean;
  /** Agents of this provider parked at its limit. */
  paused: PaneMeta[];
  /** The earliest time perch resumes one of them by itself. */
  resumesAt: number | null;
  /** Free limit resets that can be spent; 0 when none or not reported. */
  resets: number;
  attempt: ProviderUsage["reset"] | null;
  /** When the numbers were read, Unix seconds; 0 when never. */
  updatedAt: number;
  /** Why there are no numbers, or why the last read failed. */
  note: string | null;
  /** The hash of the sign-in, when this environment's daemon read one. */
  identity: string | null;
  /** The daemon could tell which login it is. */
  known: boolean;
  /** The shell's opaque name of the login, for rows only other environments
   * have. */
  group: string | null;
  /** The environments the account was seen in, this one first; empty while
   * only this one has rows. */
  envs: string[];
  /** The environment whose read is shown, when it isn't this one. */
  from: string | null;
  /** Only other environments have it: nothing can be done from here. */
  remote: boolean;
  /** The environment whose read is shown doesn't answer now. */
  offline: boolean;
}

function current(usage: ProviderUsage | undefined, kind: string, now: number): UsageWindow | null {
  const w = usage?.windows.find((w) => w.kind === kind);
  return w && !(w.resets_at && w.resets_at <= now) ? w : null;
}

function parkedOn(pane: PaneMeta, provider: string): boolean {
  const a = pane.agent;
  return !!a?.limit && a.provider === provider && a.limit.provider === provider && !a.busy;
}

/** One row per account that reported usage, plus one per provider for agents
 * parked at a limit on no such account; Claude and Codex first. `now`: Unix
 * seconds. */
export function usageRows(usage: ProviderUsage[], panes: PaneMeta[], now: number): UsageRow[] {
  const known = new Set(usage.flatMap((u) => u.agents));
  const strays = panes.filter((p) => p.agent && !known.has(p.id) && parkedOn(p, p.agent.provider));
  const sources: { provider: string; report?: ProviderUsage; paused: PaneMeta[] }[] = usage.map((report) => ({
    provider: report.provider,
    report,
    paused: panes.filter((p) => report.agents.includes(p.id) && parkedOn(p, report.provider)),
  }));
  for (const provider of new Set(strays.map((p) => p.agent!.provider))) {
    sources.push({ provider, paused: strays.filter((p) => p.agent!.provider === provider) });
  }
  const order = (p: string) => {
    const i = (RINGS as readonly string[]).indexOf(p);
    return i < 0 ? RINGS.length : i;
  };
  return sources
    .sort((a, b) => order(a.provider) - order(b.provider) || a.provider.localeCompare(b.provider))
    .map(({ provider, report, paused }) => {
      const fiveHour = current(report, "five_hour", now);
      const weekly = current(report, "weekly", now);
      const times = paused.map((p) => p.agent!.limit!.resume_at).filter((t): t is number => !!t);
      const several = sources.filter((s) => s.provider === provider).length > 1;
      return {
        provider,
        account: report?.account ?? null,
        label: report?.label ?? "",
        suffix: several ? report?.label || "other" : "",
        members: report?.agents.length ?? paused.length,
        fiveHour,
        weekly,
        atLimit: paused.length > 0 || (fiveHour?.used ?? 0) >= 100 || (weekly?.used ?? 0) >= 100,
        paused,
        resumesAt: times.length ? Math.min(...times) : null,
        resets: report?.resets ?? 0,
        attempt: report?.reset ?? null,
        updatedAt: report?.updated_at ?? 0,
        note: report?.note ?? null,
        identity: report?.identity ?? null,
        known: !!report?.identity,
        group: null,
        envs: [],
        from: null,
        remote: false,
        offline: false,
      };
    });
}

/** The provider's name, with the account's preset when there are several
 * and it is not the provider's default one. */
export function accountName(row: UsageRow, provider: string): string {
  const own = row.suffix ? presetLabel(row.provider, row.suffix) : "";
  return own ? `${provider} (${own})` : provider;
}

/** The account's name, with its environments when there is more than one. */
export function rowName(row: UsageRow, provider: string): string {
  const name = accountName(row, provider);
  return row.envs.length ? `${name} · ${row.envs.join(", ")}` : name;
}

/** One of this environment's accounts as it goes to the shell: only what the
 * popup shows, never agents, credentials or paths. */
export interface ReportRow {
  provider: string;
  account: string;
  label: string;
  windows: UsageWindow[];
  updated_at: number;
  note?: string;
  identity?: string;
}

/** One of another environment's accounts as the shell hands it back. The
 * shell matched it against this environment's accounts: it never passes on
 * another environment's account id or sign-in hash. */
export interface SharedRow {
  /** The same for one login in every other environment. */
  group: string;
  /** This environment's own account of the same login. */
  mine?: string;
  /** The daemon could tell which login it is. */
  known: boolean;
  provider: string;
  label: string;
  windows: UsageWindow[];
  updated_at: number;
  note?: string;
}

export interface SharedEnv {
  name: string;
  state: "online" | "offline" | "unknown";
  rows: SharedRow[];
}

/** The shell's answer: this environment's name and the others' last report. */
export interface SharedUsage {
  here: string;
  others: SharedEnv[];
}

/** This environment's accounts for the shell: rows of an account only. */
export function shareRows(rows: UsageRow[]): ReportRow[] {
  return rows
    .filter((r) => !r.remote && r.account !== null)
    .map((r) => ({
      provider: r.provider,
      account: r.account!,
      label: r.label,
      windows: [r.fiveHour, r.weekly].filter((w): w is UsageWindow => w !== null),
      updated_at: r.updatedAt,
      ...(r.note ? { note: r.note } : {}),
      ...(r.identity ? { identity: r.identity } : {}),
    }));
}

const word = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(v) ? v : null);
const seconds = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

function sharedRow(raw: unknown): SharedRow[] {
  const r = raw as Record<string, unknown> | null;
  const provider = word(r?.provider);
  const group = typeof r?.group === "string" && /^g[0-9]{1,20}$/.test(r.group) ? r.group : null;
  if (!r || !provider || !group) return [];
  const windows = (Array.isArray(r.windows) ? r.windows : []).flatMap((w: Record<string, unknown> | null) => {
    if (!w || !["five_hour", "weekly", "other"].includes(w.kind as string)) return [];
    if (typeof w.used !== "number" || !Number.isFinite(w.used)) return [];
    const at = seconds(w.resets_at);
    return [{ kind: w.kind as UsageWindow["kind"], used: Math.min(100, Math.max(0, Math.round(w.used))), ...(at ? { resets_at: at } : {}) }];
  });
  const mine = word(r.mine);
  return [
    {
      group,
      ...(mine ? { mine } : {}),
      known: r.known === true,
      provider,
      label: typeof r.label === "string" ? r.label : "",
      windows,
      updated_at: seconds(r.updated_at),
      ...(typeof r.note === "string" && r.note ? { note: r.note } : {}),
    },
  ];
}

/** The shell's answer, taken apart field by field; null when it makes no sense
 * (an older app answers nothing at all). */
export function sharedUsage(reply: unknown): SharedUsage | null {
  const r = reply as { here?: unknown; others?: unknown } | null;
  if (!r || typeof r.here !== "string" || !r.here) return null;
  const others = (Array.isArray(r.others) ? r.others : []).flatMap((o: Record<string, unknown> | null) => {
    if (!o || typeof o.name !== "string" || !o.name || o.name === r.here || !Array.isArray(o.rows)) return [];
    const state = o.state === "online" || o.state === "offline" ? o.state : "unknown";
    return [{ name: o.name, state: state as SharedEnv["state"], rows: o.rows.flatMap(sharedRow) }];
  });
  return { here: r.here, others };
}

/** This environment's rows with the other environments' accounts: one row per
 * account, the newest read winning with its own age, in the provider order of
 * `usageRows`. `label` turns an environment's name into what is shown. */
export function withEnvironments(
  own: UsageRow[],
  shared: SharedUsage | null,
  now: number,
  label: (name: string) => string = (n) => n,
): UsageRow[] {
  if (!shared || !shared.others.length) return own;
  const here = label(shared.here);
  const rows: UsageRow[] = own.map((r) => ({ ...r, envs: [here] }));
  let added = false;
  for (const env of shared.others) {
    const name = label(env.name);
    for (const report of env.rows) {
      const fiveHour = current({ windows: report.windows } as ProviderUsage, "five_hour", now);
      const weekly = current({ windows: report.windows } as ProviderUsage, "weekly", now);
      const numbers = {
        fiveHour,
        weekly,
        updatedAt: report.updated_at,
        note: report.note ?? null,
        from: name,
        offline: env.state === "offline",
      };
      // This environment's own login: its own numbers stay, and so do what
      // it is at the limit and which resets it offers. Another environment's
      // read is only shown while this one has none.
      const mine = report.mine ? rows.findIndex((r) => !r.remote && r.provider === report.provider && r.account === report.mine) : -1;
      if (mine >= 0) {
        const row = rows[mine];
        const envs = row.envs.includes(name) ? row.envs : [...row.envs, name];
        const borrowed = row.updatedAt === 0 || (row.from !== null && report.updated_at > row.updatedAt);
        rows[mine] = borrowed && report.updated_at > 0 ? { ...row, ...numbers, envs } : { ...row, envs };
        continue;
      }
      const at = rows.findIndex((r) => r.remote && r.group === report.group);
      const atLimit = (fiveHour?.used ?? 0) >= 100 || (weekly?.used ?? 0) >= 100;
      if (at >= 0) {
        const row = rows[at];
        const envs = row.envs.includes(name) ? row.envs : [...row.envs, name];
        rows[at] = report.updated_at > row.updatedAt ? { ...row, ...numbers, atLimit, envs } : { ...row, envs };
        continue;
      }
      added = true;
      rows.push({
        provider: report.provider,
        account: null,
        label: report.label,
        suffix: "",
        members: 0,
        atLimit,
        paused: [],
        resumesAt: null,
        resets: 0,
        attempt: null,
        identity: null,
        known: report.known,
        group: report.group,
        envs: [name],
        remote: true,
        ...numbers,
      });
    }
  }
  // Only this environment had accounts to show: no names needed.
  const shown = added || rows.some((r) => r.envs.length > 1) ? rows : rows.map((r) => ({ ...r, envs: [] }));
  const order = (p: string) => {
    const i = (RINGS as readonly string[]).indexOf(p);
    return i < 0 ? RINGS.length : i;
  };
  return shown
    .sort(
      (a, b) =>
        order(a.provider) - order(b.provider) ||
        a.provider.localeCompare(b.provider) ||
        Number(a.remote) - Number(b.remote) ||
        (a.envs[0] ?? "").localeCompare(b.envs[0] ?? ""),
    )
    .map((r, _, all) => {
      const several = all.filter((o) => o.provider === r.provider).length > 1;
      return { ...r, suffix: several ? r.label || "other" : "" };
    });
}

/** Whether an account has a limit to show as a bar. */
export function hasLimits(row: UsageRow): boolean {
  return !!(row.fiveHour || row.weekly || (row.atLimit && row.paused.length));
}

/** The bars of an account, 5 hours and week: the 5-hour one full while its
 * agents are parked at the limit, whatever it said. With `reported`, only
 * the windows that have a reading (Overview's card), else both. */
export function limitBars(row: UsageRow, reported = false): { kind: "five_hour" | "weekly"; window: UsageWindow | null }[] {
  const parked = row.atLimit && row.paused.length > 0;
  const five: UsageWindow | null = parked ? { kind: "five_hour", used: 100, resets_at: row.fiveHour?.resets_at } : row.fiveHour;
  return [
    { kind: "five_hour" as const, window: five },
    { kind: "weekly" as const, window: row.weekly },
  ].filter((bar) => bar.window || !reported);
}

/** What Overview's Usage card shows: the accounts with a limit to draw, and
 * one faint line for the rest, by provider: "OpenCode reports no limits" for
 * one that never does, "No current report from Codex" for one not read yet.
 * The sidebar's ring is drawn from the same rows. */
export function overviewUsage(rows: UsageRow[]): { shown: UsageRow[]; quiet: string } {
  const shown = rows.filter(hasLimits);
  const rest = rows.filter((r) => !hasLimits(r) && !shown.some((s) => s.provider === r.provider));
  const names = (ring: boolean) => [
    ...new Set(rest.filter((r) => (RINGS as readonly string[]).includes(r.provider) === ring).map((r) => brandName(r.provider))),
  ];
  const list = (n: string[]) => (n.length > 1 ? `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}` : n[0]);
  const silent = names(false);
  const unread = names(true);
  return {
    shown,
    quiet: [
      silent.length ? `${list(silent)} ${silent.length > 1 ? "report" : "reports"} no limits` : "",
      unread.length ? `No current report from ${list(unread)}` : "",
    ].filter(Boolean).join(" · "),
  };
}

/** Whether a login may still be shown once per machine: several environments
 * are shown, and one of their rows has no sign-in perch could read. */
export function unmatched(rows: UsageRow[]): boolean {
  const many = rows.some((r) => r.remote || r.envs.length > 1);
  return many && rows.some((r) => !r.known && (r.provider === "claude" || r.provider === "codex"));
}

/** The share a row's ring shows: its 5-hour window, full at a limit. */
export function ringShare(row: UsageRow | undefined): number | null {
  if (!row) return null;
  if (row.atLimit) return 100;
  return row.fiveHour?.used ?? row.weekly?.used ?? null;
}

/** A provider's ring: the fullest of its accounts. */
export function providerShare(rows: UsageRow[], provider: string): number | null {
  const shares = rows.filter((r) => r.provider === provider).map(ringShare);
  const known = shares.filter((s): s is number => s !== null);
  return known.length ? Math.max(...known) : null;
}

/** The fullest limit of any account in percent, for the sidebar's Usage row
 * (#316); null without a report. */
export function usagePeak(rows: UsageRow[]): number | null {
  const shares = rows.map(ringShare).filter((s): s is number => s !== null);
  return shares.length ? Math.max(...shares) : null;
}

/** How long a window lasts, in seconds, when its kind says it. */
export const WINDOW_LENGTH: Partial<Record<UsageWindow["kind"], number>> = { five_hour: 5 * 3600, weekly: 7 * 86_400 };

/** From this share a usage bar turns amber, and red from the second. */
export const WARN_AT = 75;
export const BAD_AT = 90;

/** A runs-out estimate needs this much used, and this share of the window
 * passed at the time of the reading: earlier, a straight line says little. */
export const ESTIMATE_FROM = 50;
export const ESTIMATE_AFTER = 0.1;

/** How a share of a limit is coloured: plain, amber or red. */
export function usageTone(used: number): "warn" | "bad" | undefined {
  return used >= BAD_AT ? "bad" : used >= WARN_AT ? "warn" : undefined;
}

/** The share of a window that has passed at `now`, 0 to 1 (the pace mark).
 * Null without a reset time still ahead or for a window of unknown length.
 * Unix seconds. */
export function windowPassed(window: UsageWindow, now: number): number | null {
  const length = WINDOW_LENGTH[window.kind];
  if (!length || !window.resets_at || window.resets_at <= now) return null;
  return Math.min(1, Math.max(0, (now - (window.resets_at - length)) / length));
}

/** When the limit is hit if use goes on at the rate of the reading at
 * `readAt`, in Unix seconds; null unless that is before the reset and still
 * ahead of `now`, at least `ESTIMATE_FROM` percent is used and at least
 * `ESTIMATE_AFTER` of the window had passed when it was read. The rate is the
 * reading's own, so an old reading doesn't look slower than it was. */
export function runsOut(window: UsageWindow, readAt: number, now: number): number | null {
  const length = WINDOW_LENGTH[window.kind];
  const reset = window.resets_at;
  if (!length || !reset || reset <= now || readAt <= 0 || readAt >= reset) return null;
  if (window.used < ESTIMATE_FROM || window.used >= 100) return null;
  const elapsed = readAt - (reset - length);
  if (elapsed < length * ESTIMATE_AFTER) return null;
  const out = Math.round(reset - length + (elapsed * 100) / window.used);
  return out < reset && out > now ? out : null;
}

/** How long ago the numbers were read: "just now", "5 min ago", "3 h ago", "2 d ago". */
export function ago(now: number, at: number): string {
  const s = Math.max(0, now - at);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

/** Whether one account's row needs its own "Read … ago" line: the card
 * already says when the newest numbers came in, so a row only says it when
 * it reads differently or came from another environment (#319). */
export function ownReadLine(row: UsageRow, read: number, now: number): boolean {
  return row.updatedAt > 0 && (row.from !== null || ago(now, row.updatedAt) !== ago(now, read));
}

export function agents(n: number): string {
  return n === 1 ? "1 agent" : `${n} agents`;
}

/** What spending one reset will do, for the confirm. */
export function confirmText(row: UsageRow, name: string): { account: string; what: string; left: string } {
  const resumes = row.paused.length
    ? ` ${agents(row.paused.length)} paused at the limit ${row.paused.length === 1 ? "resumes" : "resume"}.`
    : "";
  const left = Math.max(0, row.resets - 1);
  return {
    account: `Spent on the account of the "${row.label}" preset, used by ${agents(row.members)}.`,
    what: `${name}'s limits that a reset covers start over now.${resumes}`,
    left: `${left} of ${row.resets} free ${row.resets === 1 ? "reset" : "resets"} left afterwards. This can't be undone.`,
  };
}
