// The Usage page across environments (#226), desktop app only. The shell adds
// the histories its windows handed in up (see desktop/src/usage_history.rs):
// a session in two environments counted once, and an account id that means
// nothing outside this run of the app. This file reads its answer apart and
// turns a choice (all of them, or one) into what the page draws.

import type { UsageHistory, UsageHistoryAccount, UsageHistoryRow } from "./protocol.ts";

export type EnvState = "online" | "offline" | "unknown";

/** An environment that can be opened, as the shell names it. */
export interface EnvNote {
  name: string;
  /** The window on screen. */
  here: boolean;
  /** Its window was open in this run, so its numbers are here. */
  loaded: boolean;
  state: EnvState;
  /** Unix seconds of its report; 0 with none. */
  reportedAt: number;
  /** Its daemon splits the history by session, so a session in two environments counts once. */
  checked: boolean;
}

export interface Slice {
  rows: UsageHistoryRow[];
  accounts: UsageHistoryAccount[];
  since: string | null;
}

export interface Shared {
  envs: EnvNote[];
  all: Slice;
  each: Record<string, Slice>;
}

/** The choice: every environment added up, or one by name. */
export type Choice = { all: true } | { env: string };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const text = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function slice(raw: unknown): Slice {
  const s = obj(raw) ?? {};
  const accounts = list(s.accounts).flatMap((a): UsageHistoryAccount[] => {
    const o = obj(a);
    const provider = o?.provider;
    if (!o || (provider !== "claude" && provider !== "codex") || !text(o.id)) return [];
    return [{ id: text(o.id), provider, label: text(o.label), configured: true, env: text(o.env) }];
  });
  const rows = list(s.rows).filter((r): r is UsageHistoryRow => obj(r) !== null && typeof (r as UsageHistoryRow).day === "string");
  return { rows, accounts, since: typeof s.since === "string" ? s.since : null };
}

/** The shell's answer, field by field; null when it isn't one. */
export function sharedHistory(raw: unknown): Shared | null {
  const o = obj(raw);
  if (!o || !Array.isArray(o.envs)) return null;
  const envs = o.envs.flatMap((e): EnvNote[] => {
    const n = obj(e);
    if (!n || !text(n.name)) return [];
    const state = n.state === "online" || n.state === "offline" ? n.state : "unknown";
    return [
      {
        name: text(n.name),
        here: n.here === true,
        loaded: n.loaded === true,
        state,
        reportedAt: typeof n.reported_at === "number" ? n.reported_at : 0,
        checked: n.checked === true,
      },
    ];
  });
  const each: Record<string, Slice> = {};
  for (const e of list(o.each)) {
    const n = obj(e);
    if (n && text(n.name)) each[text(n.name)] = slice(n);
  }
  return { envs, all: slice(o.all), each };
}

/** What the page draws for `choice`: the rows and accounts of that choice. In
 * one environment its accounts need no environment name; added up, they do. */
export function viewOf(shared: Shared, choice: Choice): Slice {
  if ("all" in choice) return shared.all;
  const one = shared.each[choice.env];
  if (!one) return { rows: [], accounts: [], since: null };
  return { ...one, accounts: one.accounts.map(({ env: _env, ...a }) => a) };
}

/** The choices on offer: only with a second environment to add. */
export function choices(shared: Shared | null): Choice[] {
  const loaded = shared?.envs.filter((e) => e.loaded) ?? [];
  if (!shared || shared.envs.length < 2) return [];
  return [{ all: true }, ...loaded.map((e): Choice => ({ env: e.name }))];
}

export const sameChoice = (a: Choice, b: Choice) => ("all" in a ? "all" in b : !("all" in b) && a.env === b.env);

/** What the numbers leave out or may count twice, one line each: an
 * environment that is offline or was not opened is named, never dropped. */
export function envNotes(shared: Shared, choice: Choice, when: (unixSeconds: number) => string): string[] {
  const out: string[] = [];
  const shown = "all" in choice ? shared.envs : shared.envs.filter((e) => e.name === choice.env);
  for (const e of shown) {
    if (!e.loaded) out.push(`${e.name} has not been opened in this run of the app, so its tokens are not in these numbers.`);
    else if (e.state === "offline") out.push(`${e.name} is offline: its numbers are from ${when(e.reportedAt)}.`);
    else if (e.state === "unknown" && !e.here) out.push(`${e.name} has not answered yet: its numbers are from ${when(e.reportedAt)}.`);
  }
  if ("all" in choice) {
    const unchecked = shown.filter((e) => e.loaded && !e.checked).map((e) => e.name);
    if (unchecked.length > 0 && shown.filter((e) => e.loaded).length > 1)
      out.push(`${unchecked.join(", ")} cannot tell its sessions apart (an older daemon), so a session also held elsewhere counts there too.`);
  }
  return out;
}

/** `history` with the rows and accounts of `view`. */
export function withSlice(history: UsageHistory, view: Slice): UsageHistory {
  return { ...history, rows: view.rows, accounts: view.accounts, since: view.since };
}
