// node --test test/  (Node 22.6+ strips the types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { accountViews } from "../src/usage-history.ts";
import { choices, envNotes, sameChoice, sharedHistory, viewOf } from "../src/usage-envs.ts";

const row = (account: string, input: number) => ({
  day: "2026-12-01", account, model: "claude-opus-5-5", tier: "standard", input, output: 0,
  cache_write_5m: 0, cache_write_1h: 0, cache_write_other: 0, cache_read: 0, web_searches: 0, cost_usd: 1,
});
const slice = (env: string, account: string, input: number) => ({
  rows: [row(account, input)],
  accounts: [{ id: account, provider: "claude", label: "claude", env }],
  since: "2026-12-01",
});
const note = (name: string, over = {}) => ({ name, here: false, loaded: true, state: "online", reported_at: 100, checked: true, ...over });
const raw = {
  envs: [note("pc", { here: true }), note("vps", { state: "offline" }), note("spare", { loaded: false, state: "unknown", reported_at: 0 })],
  all: { rows: [row("h1", 100), row("h2", 50)], accounts: [...slice("pc", "h1", 0).accounts, ...slice("vps", "h2", 0).accounts], since: "2026-12-01" },
  each: [{ name: "pc", ...slice("pc", "h1", 100) }, { name: "vps", ...slice("vps", "h2", 50) }],
};

test("the shell's answer is taken apart field by field", () => {
  const shared = sharedHistory(raw)!;
  assert.deepEqual(shared.envs.map((e) => [e.name, e.loaded, e.state]), [["pc", true, "online"], ["vps", true, "offline"], ["spare", false, "unknown"]]);
  assert.equal(shared.each.vps.rows[0].input, 50);
  for (const bad of [null, undefined, {}, "x", { envs: "pc" }]) assert.equal(sharedHistory(bad), null);
  const odd = sharedHistory({ envs: [{ name: "x", state: "pwned" }, null, { name: "" }], all: { accounts: [{ id: "a", provider: "gemini" }], rows: [3, null] }, each: [] })!;
  assert.deepEqual(odd.envs.map((e) => [e.name, e.state]), [["x", "unknown"]]);
  assert.equal(odd.all.accounts.length + odd.all.rows.length, 0);
});

test("one environment shows alone, all of them add up with where each account is", () => {
  const shared = sharedHistory(raw)!;
  const all = viewOf(shared, { all: true });
  assert.equal(all.rows.reduce((n, r) => n + r.input, 0), 150);
  // Two accounts of one provider: told apart by their environment.
  assert.deepEqual(accountViews(all).map((a) => a.suffix), ["pc", "vps"]);
  const one = viewOf(shared, { env: "vps" });
  assert.deepEqual(one.rows.map((r) => r.account), ["h2"]);
  assert.ok(one.accounts.every((a) => a.env === undefined), "no environment name on a single environment");
  assert.deepEqual(viewOf(shared, { env: "gone" }), { rows: [], accounts: [], since: null });
});

test("a page asks for no other environment's real ids: it only ever reads what the shell gives", () => {
  const shared = sharedHistory(raw)!;
  const text = JSON.stringify(viewOf(shared, { env: "pc" }));
  assert.ok(!text.includes("h2") && !text.includes("vps"), text);
});

test("an offline environment and one never opened are named", () => {
  const shared = sharedHistory(raw)!;
  const when = (s: number) => `t${s}`;
  const all = envNotes(shared, { all: true }, when);
  assert.deepEqual(all, [
    "vps is offline: its numbers are from t100.",
    "spare has not been opened in this run of the app, so its tokens are not in these numbers.",
  ]);
  assert.deepEqual(envNotes(shared, { env: "pc" }, when), []);
  assert.deepEqual(envNotes(shared, { env: "vps" }, when), ["vps is offline: its numbers are from t100."]);
});

test("an environment whose daemon cannot split by session says so", () => {
  const shared = sharedHistory({ ...raw, envs: [note("pc", { here: true }), note("vps", { checked: false })] })!;
  const notes = envNotes(shared, { all: true }, String);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^vps cannot tell its sessions apart/);
});

test("the choice appears with a second environment, in a browser never", () => {
  assert.deepEqual(choices(null), []);
  assert.deepEqual(choices(sharedHistory({ ...raw, envs: [note("pc", { here: true })] })), []);
  const shared = sharedHistory(raw)!;
  assert.deepEqual(choices(shared), [{ all: true }, { env: "pc" }, { env: "vps" }]);
  assert.ok(sameChoice({ all: true }, { all: true }) && !sameChoice({ all: true }, { env: "pc" }) && sameChoice({ env: "pc" }, { env: "pc" }));
});
