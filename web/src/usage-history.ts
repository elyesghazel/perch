// The Usage page's numbers (#220): the daemon's per-day token history summed
// for a period, an account and a chart, on the viewer's own days. Prices come
// from the daemon; a row it could not price stays unpriced here.

import type { UsageHistory, UsageHistoryAccount, UsageHistoryRow, UtcOffset } from "./protocol.ts";
import { presetLabel } from "./model-choice.ts";

export type Period = "today" | "7d" | "30d" | "90d" | "all";

export const PERIODS: { id: Period; label: string; days: number | null }[] = [
  { id: "today", label: "Today", days: 1 },
  { id: "7d", label: "7d", days: 7 },
  { id: "30d", label: "30d", days: 30 },
  { id: "90d", label: "90d", days: 90 },
  { id: "all", label: "All", days: null },
];

/** The fewest days the chart shows, so Today and a young history keep context. */
export const MIN_CHART_DAYS = 7;

// ---- Days -------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, "0");

/** A civil date as `YYYY-MM-DD`. */
function civil(d: Date, utc: boolean): string {
  return utc
    ? `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The browser's day at `ms`. */
export function localDay(ms: number): string {
  return civil(new Date(ms), false);
}

const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** `day` moved by `n` calendar days. */
export function addDays(day: string, n: number): string {
  return civil(new Date(dayMs(day) + n * 86_400_000), true);
}

/** Calendar days from `a` to `b`; 0 for the same day. */
export function daysBetween(a: string, b: string): number {
  return Math.round((dayMs(b) - dayMs(a)) / 86_400_000);
}

/** The Monday of `day`'s week. */
export function weekOf(day: string): string {
  const weekday = (new Date(dayMs(day)).getUTCDay() + 6) % 7;
  return addDays(day, -weekday);
}

/** The browser's offset from UTC in minutes at `ms` (east positive). */
const browserOffset = (ms: number) => -new Date(ms).getTimezoneOffset();

/** The viewer's UTC offsets from `fromMs` to `toMs`, for `usage_history`:
 * one entry at the start and one at each change (DST), found to the minute. */
export function utcOffsets(fromMs: number, toMs: number, offsetAt: (ms: number) => number = browserOffset): UtcOffset[] {
  const out: UtcOffset[] = [{ from_ms: fromMs, minutes: offsetAt(fromMs) }];
  const step = 86_400_000;
  for (let at = fromMs; at < toMs; at += step) {
    const next = Math.min(at + step, toMs);
    const before = offsetAt(at);
    if (offsetAt(next) === before) continue;
    // The change lies in (lo, hi]: halve the window down to a minute.
    let lo = at;
    let hi = next;
    while (hi - lo > 60_000) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (offsetAt(mid) === before) lo = mid;
      else hi = mid;
    }
    out.push({ from_ms: hi, minutes: offsetAt(hi) });
  }
  return out;
}

// ---- Accounts and colour -------------------------------------------------------

/** Chart colours per provider, as CSS variables (styles.css): the account with
 * the most tokens ever gets the first. Accounts past the list share "other". */
export const SHADES: Record<string, string[]> = {
  claude: ["claude-1", "claude-2"],
  codex: ["codex-1"],
};
export const OTHER = "other";

const BRAND: Record<string, string> = { claude: "Claude", codex: "Codex" };

export interface AccountView {
  id: string;
  provider: string;
  /** The provider's name, as in the limits popup. */
  name: string;
  /** The preset names that tell accounts of one provider apart; empty alone. */
  suffix: string;
  /** The colour key; `other` for an account folded into Other in the chart. */
  shade: string;
  /** Tokens in the whole history, which orders accounts and colours. */
  lifetime: number;
}

export function rowTokens(r: UsageHistoryRow): number {
  return r.input + r.output + r.cache_write_5m + r.cache_write_1h + r.cache_write_other + r.cache_read;
}

/** The accounts with any tokens, Claude first, each ordered by its tokens
 * ever. Colour follows the account, so a period or a filter never repaints. */
export function accountViews(history: Pick<UsageHistory, "rows" | "accounts">): AccountView[] {
  const lifetime = new Map<string, number>();
  for (const r of history.rows) lifetime.set(r.account, (lifetime.get(r.account) ?? 0) + rowTokens(r));
  const used = history.accounts.filter((a) => (lifetime.get(a.id) ?? 0) > 0);
  const order = (p: string) => (p === "claude" ? 0 : p === "codex" ? 1 : 2);
  used.sort(
    (a, b) =>
      order(a.provider) - order(b.provider) ||
      (lifetime.get(b.id) ?? 0) - (lifetime.get(a.id) ?? 0) ||
      a.id.localeCompare(b.id),
  );
  const seen = new Map<string, number>();
  return used.map((a) => {
    const nth = seen.get(a.provider) ?? 0;
    seen.set(a.provider, nth + 1);
    const several = used.filter((b) => b.provider === a.provider).length > 1;
    // Added up across environments, an account is told apart by where it is.
    const where = a.env ?? "";
    return {
      id: a.id,
      provider: a.provider,
      name: BRAND[a.provider] ?? a.provider,
      suffix: several ? [where, suffixOf(a)].filter(Boolean).join(" ") : "",
      shade: SHADES[a.provider]?.[nth] ?? OTHER,
      lifetime: lifetime.get(a.id) ?? 0,
    };
  });
}

/** An account's preset names as the limits popup shows them ("Work"); the
 * provider's default preset and folder add nothing to its name. */
function suffixOf(a: UsageHistoryAccount): string {
  return a.label
    .split(",")
    .map((name) => presetLabel(a.provider, name.trim()))
    .filter(Boolean)
    .join(", ");
}

// ---- Models -------------------------------------------------------------------

const cap = (s: string) => (/^[a-z]/.test(s) ? s[0].toUpperCase() + s.slice(1) : s);

/** A model's name for people: "Opus 5.5" for `claude-opus-5-5`, one name for
 * dated ids of a model; an id it doesn't know stays as it is. */
export function modelLabel(id: string): string {
  const bare = id.replace(/-\d{8}$/, "");
  const family = (f: string) => cap(f);
  const version = (major: string, minor?: string) => (minor ? `${major}.${minor}` : major);
  let m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/.exec(bare);
  if (m) return `${family(m[1])} ${version(m[2], m[3])}`;
  m = /^claude-(\d+)(?:-(\d{1,2}))?-(opus|sonnet|haiku)$/.exec(bare);
  if (m) return `${family(m[3])} ${version(m[1], m[2])}`;
  m = /^gpt-(.+)$/.exec(bare);
  if (m) return `GPT-${m[1].split("-").map(cap).join("-")}`;
  return bare;
}

// ---- Sums ---------------------------------------------------------------------

export interface Counts {
  input: number;
  output: number;
  cache: number;
  tokens: number;
  /** USD of the priced tokens. */
  cost: number;
  /** Tokens on rows without a price. */
  unpriced: number;
}

export const zero = (): Counts => ({ input: 0, output: 0, cache: 0, tokens: 0, cost: 0, unpriced: 0 });

function add(c: Counts, r: UsageHistoryRow) {
  const tokens = rowTokens(r);
  c.input += r.input;
  c.output += r.output;
  c.cache += r.cache_write_5m + r.cache_write_1h + r.cache_write_other + r.cache_read;
  c.tokens += tokens;
  if (r.cost_usd === null) c.unpriced += tokens;
  else c.cost += r.cost_usd;
}

export interface Range {
  from: string;
  to: string;
}

const inRange = (day: string, range: Range) => day >= range.from && day <= range.to;

/** The days a period sums: today back to its first day, or to the first
 * record for All. */
export function periodRange(period: Period, today: string, since: string | null): Range {
  const days = PERIODS.find((p) => p.id === period)?.days ?? null;
  if (days === null) return { from: since && since < today ? since : today, to: today };
  return { from: addDays(today, 1 - days), to: today };
}

/** The days the chart shows: the period's, and at least a week. */
export function chartRange(period: Range): Range {
  const short = daysBetween(period.from, period.to) + 1 < MIN_CHART_DAYS;
  return short ? { from: addDays(period.to, 1 - MIN_CHART_DAYS), to: period.to } : period;
}

/** The sum over `range`, of one account or of all. */
export function totals(rows: UsageHistoryRow[], range: Range, account: string | null): Counts {
  const c = zero();
  for (const r of rows) if (inRange(r.day, range) && (account === null || r.account === account)) add(c, r);
  return c;
}

export interface ModelLine {
  name: string;
  counts: Counts;
}

export interface AccountLine {
  account: AccountView;
  counts: Counts;
  models: ModelLine[];
}

/** The table: each account with tokens in `range`, its models under it, tiers
 * and dated ids of one model in one line. */
export function tableLines(rows: UsageHistoryRow[], accounts: AccountView[], range: Range): AccountLine[] {
  const lines: AccountLine[] = [];
  for (const account of accounts) {
    const counts = zero();
    const models = new Map<string, Counts>();
    for (const r of rows) {
      if (r.account !== account.id || !inRange(r.day, range) || rowTokens(r) === 0) continue;
      add(counts, r);
      const name = modelLabel(r.model);
      const m = models.get(name) ?? zero();
      add(m, r);
      models.set(name, m);
    }
    if (counts.tokens === 0) continue;
    lines.push({
      account,
      counts,
      models: [...models]
        .map(([name, c]) => ({ name, counts: c }))
        .sort((a, b) => b.counts.tokens - a.counts.tokens || a.name.localeCompare(b.name)),
    });
  }
  return lines;
}

// ---- Chart --------------------------------------------------------------------

export type Grain = "day" | "week" | "month";

/** The finest grain whose bars get at least `slot` px of `width`. */
export function grainFor(range: Range, width: number, slot = 7): Grain {
  const days = daysBetween(range.from, range.to) + 1;
  if (days * slot <= width) return "day";
  if (Math.ceil(days / 7 + 1) * slot <= width) return "week";
  return "month";
}

export interface Bar {
  /** The first and last day of the bar inside the chart's range. */
  from: string;
  to: string;
  /** Tokens per colour key, in account order. */
  parts: { shade: string; tokens: number }[];
  counts: Counts;
  /** The bar lies in the period (Today dims the week before it). */
  inPeriod: boolean;
}

const keyOf = (day: string, grain: Grain) => (grain === "day" ? day : grain === "week" ? weekOf(day) : day.slice(0, 7));

/** The chart's bars over `chart`, of one account or of all, stacked by colour. */
export function chartBars(
  rows: UsageHistoryRow[],
  accounts: AccountView[],
  chart: Range,
  period: Range,
  grain: Grain,
  account: string | null,
): Bar[] {
  const bars: Bar[] = [];
  const at = new Map<string, Bar>();
  for (let day = chart.from; day <= chart.to; day = addDays(day, 1)) {
    const key = keyOf(day, grain);
    const bar = at.get(key);
    if (bar) bar.to = day;
    else {
      const next: Bar = { from: day, to: day, parts: [], counts: zero(), inPeriod: false };
      at.set(key, next);
      bars.push(next);
    }
  }
  for (const bar of bars) bar.inPeriod = bar.to >= period.from && bar.from <= period.to;
  const shades = new Map(accounts.map((a) => [a.id, a.shade]));
  const order = [...new Set(accounts.map((a) => a.shade))];
  for (const r of rows) {
    if (!inRange(r.day, chart) || (account !== null && r.account !== account)) continue;
    const bar = at.get(keyOf(r.day, grain));
    const shade = shades.get(r.account);
    if (!bar || shade === undefined) continue;
    add(bar.counts, r);
    const part = bar.parts.find((p) => p.shade === shade);
    if (part) part.tokens += rowTokens(r);
    else bar.parts.push({ shade, tokens: rowTokens(r) });
  }
  for (const bar of bars) {
    bar.parts = bar.parts.filter((p) => p.tokens > 0).sort((a, b) => order.indexOf(a.shade) - order.indexOf(b.shade));
  }
  return bars;
}

/** The chart's top and its middle gridline: a round step, twice. */
export function scaleTop(max: number): { step: number; top: number } {
  if (max <= 0) return { step: 1, top: 2 };
  const half = max / 2;
  const power = 10 ** Math.floor(Math.log10(half));
  const step = [1, 2, 2.5, 3, 4, 5, 10].map((f) => f * power).find((s) => s >= half) ?? 10 * power;
  return { step, top: step * 2 };
}

// ---- Text ---------------------------------------------------------------------

/** Tokens, short: 512, 4.2k, 616k, 2.4M, 836M, 1.23B. */
export function tokens(n: number): string {
  const short = (v: number, unit: string) => `${v < 10 ? (Math.round(v * 10) / 10).toString() : Math.round(v)}${unit}`;
  if (n < 1000) return String(Math.round(n));
  if (n < 999_500) return short(n / 1000, "k");
  if (n < 999_500_000) return short(n / 1e6, "M");
  return `${(n / 1e9).toFixed(2)}B`;
}

export function usd(v: number): string {
  if (v > 0 && v < 0.005) return "<$0.01";
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A cost cell: "no price" when nothing is priced, "≥ $1.20" when part is. */
export function costText(c: Counts): string {
  if (c.tokens > 0 && c.unpriced === c.tokens) return "no price";
  return c.unpriced > 0 ? `≥ ${usd(c.cost)}` : usd(c.cost);
}

/** The line under the big number. */
export function costLine(c: Counts): string {
  if (c.tokens === 0) return `${usd(0)} at API prices`;
  if (c.unpriced === c.tokens) return "No API price for these models";
  const base = `${usd(c.cost)} at API prices`;
  return c.unpriced > 0 ? `${base}, ${tokens(c.unpriced)} tokens without a price` : base;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "8 Nov", with the year when it is not `today`'s. */
export function shortDate(day: string, today: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}${day.slice(0, 4) === today.slice(0, 4) ? "" : ` ${y}`}`;
}

/** What the big number covers: "in the last 30 days", "on Tue 8 Dec". */
export function caption(period: Period, since: string | null, today: string, bar: Bar | null, grain: Grain): string {
  if (bar) {
    if (grain === "day") {
      if (bar.from === today) return "today";
      return `on ${WEEKDAYS[new Date(dayMs(bar.from)).getUTCDay()]} ${shortDate(bar.from, today)}`;
    }
    if (grain === "week") return `in the week of ${shortDate(bar.from, today)}`;
    const [y, m] = bar.from.split("-").map(Number);
    return `in ${MONTHS[m - 1]}${String(y) === today.slice(0, 4) ? "" : ` ${y}`}`;
  }
  switch (period) {
    case "today":
      return "today";
    case "all":
      return since ? `since ${shortDate(since, today)}` : "so far";
    default:
      return `in the last ${period.slice(0, -1)} days`;
  }
}
