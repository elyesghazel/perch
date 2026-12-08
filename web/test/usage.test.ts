// node --test test/  (Node 22.6+ strips the types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { ago, confirmText, providerShare, ringShare, rowName, shareRows, sharedUsage, unmatched, usageRows, withEnvironments } from "../src/usage.ts";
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
  assert.equal(rowName(rows[1], "Codex"), "Codex (own)");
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
    "Open inbox (1)",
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

const shared = (here: string, ...others: { name: string; state?: string; rows: unknown[] }[]) =>
  sharedUsage({ here, others: others.map((o) => ({ state: "online", ...o })) });
const report = (provider: string, account: string, used: number, updated_at: number, label = provider) => ({
  provider,
  account,
  label,
  windows: [{ kind: "five_hour", used, resets_at: NOW + 3600 }],
  updated_at,
});

test("another environment's accounts get rows of their own, named by environment", () => {
  const own = usageRows([usage("claude"), usage("codex")], [], NOW);
  const rows = withEnvironments(
    own,
    shared("pc", { name: "vps", state: "offline", rows: [report("claude", "00000000000000cc", 80, NOW - 600)] }),
    NOW,
  );
  assert.deepEqual(
    rows.map((r) => rowName(r, r.provider)),
    ["claude · pc", "claude · vps", "codex · pc"],
  );
  const vps = rows[1];
  assert.equal(vps.remote, true);
  assert.equal(vps.offline, true);
  assert.equal(vps.updatedAt, NOW - 600);
  assert.equal(vps.resets, 0);
  assert.equal(ringShare(vps), 80);
  assert.equal(providerShare(rows, "claude"), 80);
  // Only this environment's rows go back to the shell.
  assert.deepEqual(shareRows(rows).map((r) => r.account), [ACCOUNT.claude, ACCOUNT.codex]);
});

test("the same daemon under two names is one account, its newest read shown with its age", () => {
  const own = usageRows([usage("codex", { resets: 2, updated_at: NOW - 300 })], [parked(1, "codex")], NOW);
  const newer = withEnvironments(own, shared("local", { name: "vps", rows: [report("codex", ACCOUNT.codex, 12, NOW - 30)] }), NOW);
  assert.equal(newer.length, 1);
  assert.deepEqual(newer[0].envs, ["local", "vps"]);
  assert.equal(newer[0].from, "vps");
  assert.equal(newer[0].remote, false);
  assert.equal(newer[0].fiveHour?.used, 12);
  assert.equal(newer[0].updatedAt, NOW - 30);
  // Agents and resets stay this window's own.
  assert.equal(newer[0].resets, 2);
  assert.equal(newer[0].paused.length, 1);
  const older = withEnvironments(own, shared("local", { name: "vps", rows: [report("codex", ACCOUNT.codex, 12, NOW - 900)] }), NOW);
  assert.equal(older[0].fiveHour?.used, 42);
  assert.equal(older[0].updatedAt, NOW - 300);
  assert.equal(older[0].from, null);
});

const ME = "ab".repeat(32);
const WORK = "cd".repeat(32);

test("one sign-in in several environments is one row, the newest read shown with its age", () => {
  const own = usageRows([usage("claude", { identity: ME, updated_at: NOW - 300 }), usage("codex")], [], NOW);
  const rows = withEnvironments(
    own,
    shared(
      "pc",
      { name: "vps", rows: [{ ...report("claude", "00000000000000c1", 70, NOW - 60), identity: ME }] },
      { name: "laptop", state: "offline", rows: [{ ...report("claude", "00000000000000c2", 10, NOW - 900), identity: ME }] },
    ),
    NOW,
  );
  assert.deepEqual(rows.map((r) => rowName(r, r.provider)), ["claude · pc, vps, laptop", "codex · pc"]);
  const [claude] = rows;
  assert.equal(claude.remote, false, "this environment can still act on it");
  assert.equal(claude.fiveHour?.used, 70);
  assert.equal(claude.updatedAt, NOW - 60);
  assert.equal(claude.from, "vps");
  assert.equal(claude.offline, false);
  // Only other environments have it: still one row.
  const away = withEnvironments(
    usageRows([usage("codex")], [], NOW),
    shared(
      "pc",
      { name: "vps", rows: [{ ...report("claude", "00000000000000c1", 70, NOW - 600), identity: ME }] },
      { name: "laptop", state: "offline", rows: [{ ...report("claude", "00000000000000c2", 20, NOW - 60), identity: ME }] },
    ),
    NOW,
  );
  assert.deepEqual(away.map((r) => rowName(r, r.provider)), ["claude · vps, laptop", "codex · pc"]);
  assert.equal(away[0].from, "laptop");
  assert.equal(away[0].offline, true);
  assert.equal(away[0].remote, true);
  assert.equal(unmatched(away), true, "this environment's codex has no sign-in");
});

test("two sign-ins, or rows without one, stay apart", () => {
  const own = usageRows([usage("claude", { identity: ME })], [], NOW);
  const rows = withEnvironments(
    own,
    shared("pc", {
      name: "vps",
      rows: [
        { ...report("claude", "00000000000000c1", 5, NOW, "work"), identity: WORK },
        report("claude", "00000000000000c3", 5, NOW, "key"),
        { ...report("codex", "00000000000000c4", 5, NOW), identity: ME },
      ],
    }),
    NOW,
  );
  assert.deepEqual(rows.map((r) => rowName(r, r.provider)), ["claude · pc", "claude (work) · vps", "claude (key) · vps", "codex · vps"]);
  assert.equal(unmatched(rows), true, "the API key row");
  const known = rows.filter((r) => r.label !== "key");
  assert.equal(unmatched(known), false);
  // Only a sign-in hash is taken from the shell.
  const odd = shared("pc", { name: "vps", rows: [{ ...report("claude", "00000000000000c5", 5, NOW), identity: "someone@example.com" }] });
  assert.equal(odd?.others[0].rows[0].identity, undefined);
});

test("equal preset names or numbers in two environments are not taken for one account", () => {
  const own = usageRows([usage("claude", { label: "work" })], [], NOW);
  const twin = { ...report("claude", "00000000000000dd", 42, NOW, "work"), windows: own[0].fiveHour ? [own[0].fiveHour] : [] };
  const rows = withEnvironments(own, shared("pc", { name: "laptop", rows: [twin] }), NOW);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.envs), [["pc"], ["laptop"]]);
  // Two accounts of a provider in one environment still tell their presets.
  const two = withEnvironments(
    own,
    shared("pc", { name: "vps", rows: [report("claude", "00000000000000e1", 1, NOW, "a"), report("claude", "00000000000000e2", 1, NOW, "b")] }),
    NOW,
  );
  assert.deepEqual(two.map((r) => rowName(r, "Claude")), ["Claude · pc", "Claude (a) · vps", "Claude (b) · vps"]);
});

test("a bad, empty or missing answer from the shell leaves this environment's rows alone", () => {
  const own = usageRows([usage("claude")], [], NOW);
  for (const reply of [undefined, null, 7, "x", {}, { here: "" }, { here: "pc", others: "no" }]) {
    assert.equal(withEnvironments(own, sharedUsage(reply), NOW), own);
  }
  const odd = sharedUsage({
    here: "pc",
    others: [
      { name: "pc", rows: [report("claude", "00000000000000f1", 1, NOW)] },
      { name: "vps", state: "weird", rows: [
        { provider: "claude", account: "../x" },
        { provider: "claude", account: "00000000000000f2", windows: [{ kind: "monthly", used: 5 }, { kind: "weekly", used: 250, resets_at: -1 }], updated_at: "soon" },
      ] },
      null,
    ],
  });
  assert.deepEqual(odd, {
    here: "pc",
    others: [{ name: "vps", state: "unknown", rows: [{ provider: "claude", account: "00000000000000f2", label: "", windows: [{ kind: "weekly", used: 100 }], updated_at: 0 }] }],
  });
});

test("a window of another environment past its reset is left out", () => {
  const stale = { ...report("codex", "00000000000000aa", 100, NOW - 9000), windows: [{ kind: "five_hour", used: 100, resets_at: NOW - 1 }] };
  const [, row] = withEnvironments(usageRows([usage("claude")], [], NOW), shared("pc", { name: "vps", rows: [stale] }), NOW);
  assert.equal(row.provider, "codex");
  assert.equal(row.fiveHour, null);
  assert.equal(row.atLimit, false);
});
