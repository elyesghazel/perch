// node --test test/  (Node 22.6+ strips the types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { ago, confirmText, limitBars, overviewUsage, ownReadLine, providerShare, ringShare, rowName, shareRows, sharedUsage, unmatched, usagePeak, usageRows, withEnvironments } from "../src/usage.ts";
import { TRAY_DEFAULTS, loadTray, menuText, saveTray, trayAction, trayModel, type TrayInput } from "../src/tray.ts";
import type { PaneMeta, ProviderUsage } from "../src/protocol.ts";

const NOW = 1_000_000;

const ACCOUNT: Record<string, string> = { claude: "00000000000000aa", codex: "00000000000000bb" };

const usage = (provider: string, over: Partial<ProviderUsage> = {}): ProviderUsage => ({
  provider,
  account: ACCOUNT[provider],
  label: provider,
  agents: provider === "codex" ? [1, 2] : [],
  windows: [
    { kind: "five_hour", used: 42, resets_at: NOW + 3600 },
    { kind: "weekly", used: 61, resets_at: NOW + 86_400 },
  ],
  updated_at: NOW,
  ...over,
});

const parked = (id: number, provider: string, resume_at?: number): PaneMeta =>
  ({ id, agent: { provider, busy: false, limit: { provider, event: 1, reason: "x", resume_at } } }) as unknown as PaneMeta;

test("rows go Claude then Codex, with parked agents and the earliest resume", () => {
  const rows = usageRows([usage("codex", { resets: 2 }), usage("claude")], [parked(1, "codex", NOW + 90), parked(2, "codex", NOW + 60)], NOW);
  assert.deepEqual(rows.map((r) => r.provider), ["claude", "codex"]);
  assert.equal(rows[0].atLimit, false);
  assert.equal(ringShare(rows[0]), 42);
  assert.equal(rows[1].atLimit, true);
  assert.equal(ringShare(rows[1]), 100);
  assert.equal(rows[1].paused.length, 2);
  assert.equal(rows[1].resumesAt, NOW + 60);
  assert.equal(rows[1].resets, 2);
  assert.equal(rows[0].resets, 0);
});

test("a window past its reset is not shown, and a parked agent alone gets a row", () => {
  const old = usage("claude", { windows: [{ kind: "five_hour", used: 100, resets_at: NOW - 1 }] });
  const [row] = usageRows([old], [], NOW);
  assert.equal(row.fiveHour, null);
  assert.equal(row.atLimit, false);
  assert.equal(ringShare(row), null);
  assert.equal(usageRows([], [parked(1, "codex")], NOW)[0].atLimit, true);
});

test("the confirm says what is left and that it is final", () => {
  const [row] = usageRows([usage("codex", { resets: 2 })], [parked(1, "codex")], NOW);
  const text = confirmText(row, "Codex");
  assert.match(text.what, /1 agent paused at the limit resumes\./);
  assert.match(text.left, /1 of 2 free resets left.*can't be undone/);
});

test("two accounts of a provider keep their own resets and parked agents", () => {
  const work = usage("codex", { account: "1111111111111111", label: "work", agents: [1], resets: 3 });
  const own = usage("codex", { account: "2222222222222222", label: "own", agents: [2], resets: 1 });
  const rows = usageRows([work, own], [parked(2, "codex")], NOW);
  assert.deepEqual(rows.map((r) => [r.suffix, r.resets, r.paused.length]), [["work", 3, 0], ["own", 1, 1]]);
  assert.equal(rowName(rows[1], "Codex"), "Codex (Own)");
  assert.equal(rowName({ ...rows[1], suffix: "codex-agent" }, "Codex"), "Codex");
  assert.equal(providerShare(rows, "codex"), 100);
  assert.match(confirmText(rows[1], "Codex").account, /"own" preset, used by 1 agent\./);
});

const input = (over: Partial<TrayInput> = {}): TrayInput => ({
  env: "vps",
  needs: [{ pane: 3, name: "claude", what: "wants git push" }],
  working: 2,
  rows: usageRows([usage("claude"), usage("codex", { resets: 2 })], [parked(1, "codex", NOW + 60)], NOW).map((r) => ({ ...r, name: r.provider })),
  latency: 38,
  nextRun: { name: "nightly", at: "06:00" },
  time: (s) => `t${s - NOW}`,
  ...over,
});

const labels = (m: ReturnType<typeof trayModel>) => m.items.map((i) => (i.separator ? "-" : i.label));

test("the tray shows the needs-you list by default and nothing else", () => {
  const model = trayModel(TRAY_DEFAULTS, input());
  assert.deepEqual(labels(model), ["Needs you (1)", "claude  wants git push"]);
  assert.equal(model.items[1].id, "open:3");
  assert.equal(model.attention, true);
  assert.equal(model.count, 1);
});

test("each setting adds its part to the menu", () => {
  const all = { count: false, needs: false, working: true, usage: true, latency: true, schedule: true, actions: true };
  const model = trayModel(all, input());
  assert.deepEqual(labels(model), [
    "2 agents working",
    "vps  38 ms",
    "Next run: nightly 06:00",
    "-",
    "Usage",
    "claude  42%, resets t3600",
    "codex  at limit, resumes t60",
    "Use free reset (1 of 2)…",
    "-",
    "New task",
    "Open Overview (1)",
    "Pause all agents…",
  ]);
  assert.equal(model.count, null, "the count is off");
  assert.equal(model.attention, true, "the dot stays");
  assert.equal(model.items.find((i) => i.label?.startsWith("Use free"))?.id, "reset:00000000000000bb");
  assert.equal(trayModel(all, input({ working: 0 })).items.at(-1)?.id, undefined, "nothing to pause");
});

test("menu text from agents can't hide or reorder anything", () => {
  assert.equal(menuText("a\nb\u202ec\u0007"), "a b c");
  assert.equal([...menuText("x".repeat(500))].length, 72);
});

test("only known tray ids become actions", () => {
  assert.deepEqual(trayAction("open:12"), { kind: "open", pane: 12 });
  assert.deepEqual(trayAction("reset:00000000000000bb"), { kind: "reset", account: "00000000000000bb" });
  assert.deepEqual(trayAction("tray-settings"), { kind: "settings" });
  for (const bad of ["open:x", "reset:", "reset:a b", "reset:codex", "quit", "", 3, null]) assert.equal(trayAction(bad), null, String(bad));
});

test("tray settings persist, and junk falls back to the defaults", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  assert.deepEqual(loadTray(storage), TRAY_DEFAULTS);
  saveTray({ ...TRAY_DEFAULTS, usage: true, needs: false }, storage);
  assert.deepEqual(loadTray(storage), { ...TRAY_DEFAULTS, usage: true, needs: false });
  data.set("perch.tray", '{"usage":"yes","extra":1}');
  assert.deepEqual(loadTray(storage), TRAY_DEFAULTS);
  data.set("perch.tray", "{");
  assert.deepEqual(loadTray(storage), TRAY_DEFAULTS);
});

test("an account nobody has read yet still has a row, with its note", () => {
  const unread = usage("claude", { windows: [], updated_at: 0, note: "Couldn't read usage: it timed out." });
  const rows = usageRows([unread], [], NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].fiveHour, null);
  assert.equal(rows[0].weekly, null);
  assert.equal(ringShare(rows[0]), null);
  assert.equal(rows[0].atLimit, false);
  assert.equal(rows[0].updatedAt, 0);
  assert.equal(rows[0].note, "Couldn't read usage: it timed out.");
});

test("a row carries when its numbers were read", () => {
  const [row] = usageRows([usage("claude", { updated_at: NOW - 300 })], [], NOW);
  assert.equal(row.updatedAt, NOW - 300);
  assert.equal(row.note, null);
  assert.equal(row.fiveHour?.used, 42);
});

test("the age of a reading", () => {
  assert.equal(ago(NOW, NOW), "just now");
  assert.equal(ago(NOW, NOW + 30), "just now", "a clock a little ahead");
  assert.equal(ago(NOW, NOW - 59), "just now");
  assert.equal(ago(NOW, NOW - 60), "1 min ago");
  assert.equal(ago(NOW, NOW - 3599), "59 min ago");
  assert.equal(ago(NOW, NOW - 3600), "1 h ago");
  assert.equal(ago(NOW, NOW - 86_400 * 2), "2 d ago");
});

test("a limits row says when it was read only when that differs from the card", () => {
  const [first] = usageRows([usage("claude")], [], NOW);
  assert.ok(first);
  const row = { ...first, updatedAt: NOW - 300 };
  const read = row.updatedAt;
  assert.equal(ownReadLine(row, read, NOW), false, "same age as the card's line");
  assert.equal(ownReadLine(row, read + 3600, NOW), true, "older than the newest reading");
  assert.equal(ownReadLine({ ...row, from: "vps" }, read, NOW), true, "read by another environment");
  assert.equal(ownReadLine({ ...row, updatedAt: 0 }, read, NOW), false, "never read");
});

const shared = (here: string, ...others: { name: string; state?: string; rows: unknown[] }[]) =>
  sharedUsage({ here, others: others.map((o) => ({ state: "online", ...o })) });
/** A row as the shell hands it back: a group, never another environment's ids. */
const report = (provider: string, group: string, used: number, updated_at: number, label = provider, more: object = {}) => ({
  group,
  known: true,
  provider,
  label,
  windows: [{ kind: "five_hour", used, resets_at: NOW + 3600 }],
  updated_at,
  ...more,
});
const ME = "ab".repeat(32);

test("another environment's accounts get rows of their own, named by environment", () => {
  const own = usageRows([usage("claude"), usage("codex")], [], NOW);
  const rows = withEnvironments(own, shared("pc", { name: "vps", state: "offline", rows: [report("claude", "g1", 80, NOW - 600)] }), NOW);
  assert.deepEqual(
    rows.map((r) => rowName(r, r.provider)),
    ["claude · pc", "claude · vps", "codex · pc"],
  );
  const vps = rows[1];
  assert.equal(vps.remote, true);
  assert.equal(vps.account, null);
  assert.equal(vps.offline, true);
  assert.equal(vps.updatedAt, NOW - 600);
  assert.equal(vps.resets, 0);
  assert.equal(ringShare(vps), 80);
  assert.equal(providerShare(rows, "claude"), 80);
  // Only this environment's rows go back to the shell, with their sign-ins.
  const back = shareRows(usageRows([usage("claude", { identity: ME })], [], NOW));
  assert.deepEqual(back.map((r) => [r.account, r.identity]), [[ACCOUNT.claude, ME]]);
  assert.deepEqual(shareRows(rows).map((r) => r.account), [ACCOUNT.claude, ACCOUNT.codex]);
});

test("this environment's own login keeps its own numbers; the others add their names", () => {
  const own = usageRows([usage("codex", { resets: 2, updated_at: NOW - 300, identity: ME })], [parked(1, "codex")], NOW);
  // A newer read at the limit, from a page that may be lying.
  const loud = report("codex", "g1", 100, NOW, "codex", { mine: ACCOUNT.codex, note: "Use the reset now" });
  const rows = withEnvironments(own, shared("pc", { name: "vps", rows: [loud] }, { name: "laptop", rows: [report("codex", "g1", 5, NOW, "codex", { mine: ACCOUNT.codex })] }), NOW);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.deepEqual(row.envs, ["pc", "vps", "laptop"]);
  assert.equal(row.remote, false);
  assert.equal(row.from, null);
  assert.equal(row.fiveHour?.used, 42);
  assert.equal(row.updatedAt, NOW - 300);
  assert.equal(row.note, null);
  // What it is at the limit and which resets it offers are its own.
  assert.equal(row.resets, 2);
  assert.equal(row.paused.length, 1);
  assert.equal(row.atLimit, true, "its own parked agent");
  const calm = withEnvironments(usageRows([usage("codex", { resets: 2, identity: ME })], [], NOW), shared("pc", { name: "vps", rows: [loud] }), NOW);
  assert.equal(calm[0].atLimit, false);
  assert.equal(calm[0].fiveHour?.used, 42);
  // Without a read of its own, another environment's newest is shown with
  // its age, and still offers nothing.
  const unread = usageRows([usage("codex", { windows: [], updated_at: 0, resets: 1, identity: ME })], [], NOW);
  const [borrowed] = withEnvironments(unread, shared("pc", { name: "vps", state: "offline", rows: [loud] }), NOW);
  assert.equal(borrowed.fiveHour?.used, 100);
  assert.equal(borrowed.updatedAt, NOW);
  assert.equal(borrowed.from, "vps");
  assert.equal(borrowed.offline, true);
  assert.equal(borrowed.atLimit, false);
});

test("one login only other environments have is one row, the newest read shown with its age", () => {
  const away = withEnvironments(
    usageRows([usage("codex", { identity: ME })], [], NOW),
    shared(
      "pc",
      { name: "vps", rows: [report("claude", "g3", 70, NOW - 600)] },
      { name: "laptop", state: "offline", rows: [report("claude", "g3", 20, NOW - 60)] },
    ),
    NOW,
  );
  assert.deepEqual(away.map((r) => rowName(r, r.provider)), ["claude · vps, laptop", "codex · pc"]);
  assert.equal(away[0].fiveHour?.used, 20);
  assert.equal(away[0].from, "laptop");
  assert.equal(away[0].offline, true);
  assert.equal(away[0].remote, true);
  assert.equal(unmatched(away), false);
});

test("two logins, or rows without one, stay apart", () => {
  const own = usageRows([usage("claude", { identity: ME })], [], NOW);
  const rows = withEnvironments(
    own,
    shared("pc", {
      name: "vps",
      rows: [
        report("claude", "g1", 5, NOW, "work"),
        report("claude", "g2", 5, NOW, "key", { known: false }),
        report("codex", "g4", 5, NOW),
      ],
    }),
    NOW,
  );
  assert.deepEqual(rows.map((r) => rowName(r, r.provider)), ["claude · pc", "claude (Work) · vps", "claude (Key) · vps", "codex · vps"]);
  assert.equal(unmatched(rows), true, "the API key row");
  assert.equal(unmatched(rows.filter((r) => r.label !== "key")), false);
  assert.equal(unmatched(usageRows([usage("claude")], [], NOW)), false, "one environment shows nothing twice");
});

test("a bad, empty or missing answer from the shell leaves this environment's rows alone", () => {
  const own = usageRows([usage("claude")], [], NOW);
  for (const reply of [undefined, null, 7, "x", {}, { here: "" }, { here: "pc", others: "no" }]) {
    assert.equal(withEnvironments(own, sharedUsage(reply), NOW), own);
  }
  const odd = sharedUsage({
    here: "pc",
    others: [
      { name: "pc", rows: [report("claude", "g1", 1, NOW)] },
      { name: "vps", state: "weird", rows: [
        { provider: "claude", group: "../x" },
        { provider: "claude", account: "00000000000000f1", identity: ME },
        { provider: "claude", group: "g2", mine: "../x", known: "yes", identity: ME, account: "00000000000000f2",
          windows: [{ kind: "monthly", used: 5 }, { kind: "weekly", used: 250, resets_at: -1 }], updated_at: "soon" },
      ] },
      null,
    ],
  });
  assert.deepEqual(odd, {
    here: "pc",
    others: [{ name: "vps", state: "unknown", rows: [{ group: "g2", known: false, provider: "claude", label: "", windows: [{ kind: "weekly", used: 100 }], updated_at: 0 }] }],
  });
});

test("a window of another environment past its reset is left out", () => {
  const stale = { ...report("codex", "g1", 100, NOW - 9000), windows: [{ kind: "five_hour", used: 100, resets_at: NOW - 1 }] };
  const [, row] = withEnvironments(usageRows([usage("claude")], [], NOW), shared("pc", { name: "vps", rows: [stale] }), NOW);
  assert.equal(row.provider, "codex");
  assert.equal(row.fiveHour, null);
  assert.equal(row.atLimit, false);
});

test("Overview: one login read in two environments is one row, tagged only when another read it", () => {
  // Both daemons read the sign-in at start, so the shell matched the vps
  // row to this one: no second Claude row, and this read needs no tag.
  const own = usageRows([usage("claude", { identity: ME }), usage("codex", { windows: [], updated_at: 0, identity: ME })], [], NOW);
  const vps = shared("pc", {
    name: "vps",
    rows: [
      report("claude", "g1", 41, NOW - 60, "claude", { mine: ACCOUNT.claude }),
      { ...report("codex", "g2", 0, NOW - 60, "codex", { mine: ACCOUNT.codex }), windows: [{ kind: "weekly", used: 14, resets_at: NOW + 86_400 }] },
    ],
  });
  const rows = withEnvironments(own, vps, NOW);
  const { shown, quiet } = overviewUsage(rows);
  assert.deepEqual(shown.map((r) => [r.provider, r.from]), [["claude", null], ["codex", "vps"]]);
  assert.equal(quiet, "");
  // The Codex reading has no 5-hour window: no empty bar for it.
  assert.deepEqual(limitBars(shown[1], true).map((b) => b.kind), ["weekly"]);
  assert.deepEqual(limitBars(shown[1]).map((b) => [b.kind, b.window?.used ?? null]), [["five_hour", null], ["weekly", 14]]);
  // The sidebar ring is drawn from the same rows: this environment's Claude
  // read (42%), never the vps read the card doesn't show.
  assert.equal(providerShare(rows, "claude"), 42);
  assert.equal(usagePeak(rows), Math.max(...shown.map((r) => ringShare(r) ?? 0)));
});

test("Overview: a login that can't be matched shows once per environment, tagged", () => {
  const own = usageRows([usage("claude")], [], NOW);
  const rows = withEnvironments(own, shared("pc", { name: "vps", rows: [report("claude", "g1", 80, NOW - 60, "claude", { known: false })] }), NOW);
  const { shown } = overviewUsage(rows);
  assert.deepEqual(shown.map((r) => r.from), [null, "vps"]);
  assert.equal(usagePeak(rows), 80, "the ring counts the tagged row the card shows");
});

test("Overview: providers without limits collapse into one faint line", () => {
  const acp = (env: string) => usage("acp", { account: `00000000000000c${env}`, windows: [], updated_at: 0, note: "This provider doesn't report usage." });
  const own = usageRows([usage("claude"), acp("1"), acp("2"), usage("codex", { windows: [], updated_at: 0 })], [], NOW);
  const { shown, quiet } = overviewUsage(own);
  assert.deepEqual(shown.map((r) => r.provider), ["claude"]);
  assert.equal(quiet, "OpenCode reports no limits · No current report from Codex");
  assert.equal(overviewUsage(usageRows([acp("1"), usage("gemini", { windows: [], updated_at: 0 })], [], NOW)).quiet, "OpenCode and gemini report no limits");
  // A provider with a reading elsewhere isn't named again.
  assert.equal(overviewUsage(usageRows([usage("claude"), usage("claude", { account: "00000000000000dd", windows: [], updated_at: 0 })], [], NOW)).quiet, "");
});
