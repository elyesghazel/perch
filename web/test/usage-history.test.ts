// node --test test/  (Node 22.6+ strips the types)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  accountViews,
  addDays,
  caption,
  chartBars,
  chartRange,
  costLine,
  costText,
  daysBetween,
  grainFor,
  modelLabel,
  periodRange,
  scaleTop,
  tableLines,
  tokens,
  totals,
  utcOffsets,
  weekOf,
} from "../src/usage-history.ts";
import type { UsageHistory, UsageHistoryAccount, UsageHistoryRow } from "../src/protocol.ts";

const TODAY = "2026-12-08";

const row = (day: string, account: string, model: string, over: Partial<UsageHistoryRow> = {}): UsageHistoryRow => ({
  day,
  account,
  model,
  tier: "standard",
  input: 100,
  output: 10,
  cache_write_5m: 0,
  cache_write_1h: 0,
  cache_write_other: 0,
  cache_read: 0,
  web_searches: 0,
  cost_usd: 1,
  ...over,
});

const acct = (id: string, provider: "claude" | "codex", label: string): UsageHistoryAccount => ({
  id,
  provider,
  label,
  configured: true,
});

const history = (rows: UsageHistoryRow[], accounts: UsageHistoryAccount[]): Pick<UsageHistory, "rows" | "accounts"> => ({
  rows,
  accounts,
});

test("days step over month ends and DST without drifting", () => {
  assert.equal(addDays("2026-03-28", 2), "2026-03-30");
  assert.equal(addDays("2026-10-24", 2), "2026-10-26");
  assert.equal(addDays("2026-01-01", -1), "2025-12-31");
  assert.equal(daysBetween("2026-03-01", "2026-04-01"), 31);
  assert.equal(weekOf("2026-12-08"), "2026-12-07"); // a Tuesday's Monday
  assert.equal(weekOf("2026-12-06"), "2026-11-30"); // Sunday belongs to the week before
});

test("offsets mark each change of the viewer's zone, to the minute", () => {
  // A zone at +60, and +120 from a moment in the middle of a day.
  const change = Date.UTC(2026, 2, 29, 1, 0);
  const at = (ms: number) => (ms >= change ? 120 : 60);
  const from = Date.UTC(2026, 2, 1);
  const out = utcOffsets(from, Date.UTC(2026, 3, 30), at);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { from_ms: from, minutes: 60 });
  assert.equal(out[1].minutes, 120);
  assert.ok(out[1].from_ms >= change && out[1].from_ms - change <= 60_000, `${out[1].from_ms - change}`);
  // No change: one entry.
  assert.equal(utcOffsets(from, from + 90 * 86_400_000, () => -300).length, 1);
});

test("periods count back from today in the viewer's days", () => {
  assert.deepEqual(periodRange("today", TODAY, "2026-01-01"), { from: TODAY, to: TODAY });
  assert.deepEqual(periodRange("7d", TODAY, null), { from: "2026-12-02", to: TODAY });
  assert.deepEqual(periodRange("30d", TODAY, null), { from: "2026-11-09", to: TODAY });
  assert.deepEqual(periodRange("90d", TODAY, null), { from: "2026-09-10", to: TODAY });
  assert.deepEqual(periodRange("all", TODAY, "2026-10-01"), { from: "2026-10-01", to: TODAY });
  assert.deepEqual(periodRange("all", TODAY, null), { from: TODAY, to: TODAY });
});

test("the chart shows at least a week, so Today and one day of history keep context", () => {
  assert.deepEqual(chartRange({ from: TODAY, to: TODAY }), { from: "2026-12-02", to: TODAY });
  assert.deepEqual(chartRange({ from: "2026-11-09", to: TODAY }), { from: "2026-11-09", to: TODAY });
  const accounts = accountViews(history([row(TODAY, "a", "claude-opus-5-5")], [acct("a", "claude", "Claude")]));
  const period = periodRange("all", TODAY, TODAY);
  const bars = chartBars([row(TODAY, "a", "claude-opus-5-5")], accounts, chartRange(period), period, "day", null);
  assert.equal(bars.length, 7);
  assert.deepEqual(bars.map((b) => b.inPeriod), [false, false, false, false, false, false, true]);
  assert.equal(bars[6].counts.tokens, 110);
});

test("totals sum a period: day boundaries are the rows' own days", () => {
  const rows = [
    row("2026-12-01", "a", "m", { input: 1 }), // outside 7d
    row("2026-12-02", "a", "m", { input: 2, output: 0 }),
    row(TODAY, "a", "m", { input: 3, output: 0, cache_read: 5, cache_write_5m: 1, cache_write_1h: 1, cache_write_other: 1 }),
  ];
  const week = totals(rows, periodRange("7d", TODAY, null), null);
  assert.equal(week.tokens, 2 + 3 + 5 + 3);
  assert.equal(week.cache, 8);
  assert.equal(week.cost, 2);
  assert.equal(totals(rows, periodRange("today", TODAY, null), null).tokens, 11);
});

test("an unpriced row keeps its tokens and never adds a guessed cost", () => {
  const rows = [row(TODAY, "a", "claude-opus-5-5", { cost_usd: 2.5 }), row(TODAY, "a", "mystery", { cost_usd: null })];
  const c = totals(rows, { from: TODAY, to: TODAY }, null);
  assert.equal(c.tokens, 220);
  assert.equal(c.cost, 2.5);
  assert.equal(c.unpriced, 110);
  assert.equal(costText(c), "≥ $2.50");
  assert.equal(costLine(c), "$2.50 at API prices, 110 tokens without a price");
  const none = totals([rows[1]], { from: TODAY, to: TODAY }, null);
  assert.equal(costText(none), "no price");
  assert.equal(costLine(none), "No API price for these models");
  assert.equal(costLine(totals(rows.slice(0, 1), { from: TODAY, to: TODAY }, null)), "$2.50 at API prices");
});

test("tiers and dated ids of one model are one table line", () => {
  const accounts = accountViews(history([row(TODAY, "a", "x")], [acct("a", "claude", "Claude")]));
  const rows = [
    row(TODAY, "a", "claude-opus-5-5", { cost_usd: 1 }),
    row(TODAY, "a", "claude-opus-5-5", { tier: "fast", cost_usd: 6 }),
    row(TODAY, "a", "claude-opus-5-5", { tier: "fast+us", cost_usd: null }),
    row(TODAY, "a", "claude-sonnet-4-5-20250929", { cost_usd: 0.5 }),
    row(TODAY, "a", "claude-sonnet-4-5", { cost_usd: 0.5 }),
  ];
  const [line] = tableLines(rows, accounts, { from: TODAY, to: TODAY });
  assert.deepEqual(line.models.map((m) => m.name), ["Opus 5.5", "Sonnet 4.5"]);
  assert.equal(line.models[0].counts.tokens, 330);
  assert.equal(line.models[0].counts.cost, 7);
  assert.equal(line.models[0].counts.unpriced, 110);
  assert.equal(line.models[1].counts.cost, 1);
  assert.equal(line.counts.cost, 8);
});

test("model names read like the providers write them", () => {
  assert.equal(modelLabel("claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelLabel("claude-haiku-4-5-20251001"), "Haiku 4.5");
  assert.equal(modelLabel("claude-3-5-haiku-20241022"), "Haiku 3.5");
  assert.equal(modelLabel("claude-opus-4"), "Opus 4");
  assert.equal(modelLabel("claude-fable-5-2"), "Fable 5.2");
  assert.equal(modelLabel("gpt-6.2-sol"), "GPT-6.2-Sol");
  assert.equal(modelLabel("codex-auto-review"), "codex-auto-review");
});

test("colour follows the account, ordered by tokens ever; extras fold into Other", () => {
  const rows = [
    row("2026-10-01", "small", "m", { input: 10 }),
    row("2026-10-01", "big", "m", { input: 1000 }),
    row("2026-10-01", "third", "m", { input: 5 }),
    row("2026-10-01", "cx", "m", { input: 1 }),
    row("2026-10-01", "cx2", "m", { input: 1 }),
  ];
  const accounts = accountViews(
    history(rows, [
      acct("small", "claude", "work"),
      acct("big", "claude", "personal, opus-fast, review"),
      acct("third", "claude", "Claude"),
      acct("cx", "codex", "Codex"),
      acct("cx2", "codex", "codex-b"),
      acct("idle", "claude", "never used"),
    ]),
  );
  assert.deepEqual(
    accounts.map((a) => [a.id, a.shade, a.suffix]),
    [
      ["big", "claude-1", "personal, opus-fast, review"],
      ["small", "claude-2", "work"],
      ["third", "other", "default"],
      ["cx", "codex-1", "default"],
      ["cx2", "other", "codex-b"],
    ],
  );
  // One account of a provider has no suffix.
  const alone = accountViews(history([row(TODAY, "a", "m")], [acct("a", "codex", "Codex")]));
  assert.equal(alone[0].suffix, "");
});

test("a filter keeps the survivors' colours and shows only that account", () => {
  const rows = [row(TODAY, "a", "m"), row(TODAY, "b", "m", { input: 500 }), row("2026-12-07", "a", "m")];
  const accounts = accountViews(history(rows, [acct("a", "claude", "one"), acct("b", "claude", "two")]));
  const range = { from: "2026-12-02", to: TODAY };
  const all = chartBars(rows, accounts, range, range, "day", null);
  assert.deepEqual(all[6].parts, [
    { shade: "claude-1", tokens: 510 },
    { shade: "claude-2", tokens: 110 },
  ]);
  const onlyA = chartBars(rows, accounts, range, range, "day", "a");
  assert.deepEqual(onlyA[6].parts, [{ shade: "claude-2", tokens: 110 }]);
  assert.equal(totals(rows, range, "a").tokens, 220);
  // The table still lists both; the page dims the others.
  assert.equal(tableLines(rows, accounts, range).length, 2);
});

test("long ranges group by week, then by month, when bars get too thin", () => {
  const year = { from: "2025-12-09", to: TODAY };
  assert.equal(grainFor({ from: "2026-11-09", to: TODAY }, 600), "day");
  assert.equal(grainFor({ from: "2026-09-10", to: TODAY }, 300), "week");
  assert.equal(grainFor(year, 900), "week");
  assert.equal(grainFor(year, 300), "month");
  const rows = [row("2026-11-30", "a", "m"), row("2026-12-06", "a", "m"), row("2026-12-07", "a", "m")];
  const accounts = accountViews(history(rows, [acct("a", "claude", "x")]));
  const range = { from: "2026-11-25", to: TODAY };
  const weeks = chartBars(rows, accounts, range, range, "week", null);
  assert.deepEqual(
    weeks.map((b) => [b.from, b.to, b.counts.tokens]),
    [
      ["2026-11-25", "2026-11-29", 0],
      ["2026-11-30", "2026-12-06", 220],
      ["2026-12-07", TODAY, 110],
    ],
  );
  const months = chartBars(rows, accounts, range, range, "month", null);
  assert.deepEqual(months.map((b) => b.counts.tokens), [110, 220]);
  assert.equal(caption("90d", null, TODAY, weeks[1], "week"), "in the week of 30 Nov");
  assert.equal(caption("all", null, TODAY, months[0], "month"), "in Nov");
});

test("captions and short numbers", () => {
  assert.equal(caption("30d", null, TODAY, null, "day"), "in the last 30 days");
  assert.equal(caption("all", "2025-11-08", TODAY, null, "day"), "since 8 Nov 2025");
  assert.equal(caption("today", null, TODAY, null, "day"), "today");
  const bar = { from: "2026-12-07", to: "2026-12-07", parts: [], counts: totals([], { from: TODAY, to: TODAY }, null), inPeriod: true };
  assert.equal(caption("7d", null, TODAY, bar, "day"), "on Mon 7 Dec");
  assert.deepEqual(
    [512, 4200, 616_000, 2_400_000, 836_000_000, 1_234_000_000].map(tokens),
    ["512", "4.2k", "616k", "2.4M", "836M", "1.23B"],
  );
  assert.deepEqual(scaleTop(33e6), { step: 20e6, top: 40e6 });
  assert.deepEqual(scaleTop(0), { step: 1, top: 2 });
});
