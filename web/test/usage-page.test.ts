import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { accountLines } from "../src/account-lines.ts";
import type { Account } from "../src/model-choice.ts";
import type { PaneMeta } from "../src/protocol.ts";

const src = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");

const account = (preset: string, provider: string, model: string | null = null): Account => ({
  preset, provider, color: null, model, extra: [], models: [], fallback: true,
});
const pane = (id: number, provider: string, preset: string, more: Partial<PaneMeta> = {}) =>
  ({ id, parent: null, agent: { provider, preset, archived: false }, ...more }) as unknown as PaneMeta;

test("the Accounts card names each account, its default model and its open threads", () => {
  const accounts = [account("claude-work", "claude", "claude-opus-4-1"), account("codex-agent", "codex")];
  const panes = [
    pane(1, "claude", "claude-work"),
    pane(2, "claude", "claude-work"),
    // A helper thread and an archived one are not counted.
    pane(3, "claude", "claude-work", { parent: 1 } as Partial<PaneMeta>),
    { ...pane(4, "claude", "claude-work"), agent: { provider: "claude", preset: "claude-work", archived: true } } as unknown as PaneMeta,
    pane(5, "codex", "codex-agent"),
  ];
  const lines = accountLines(accounts, panes);
  assert.deepEqual(lines.map((l) => [l.title, l.open]), [["Claude · Work", 2], ["Codex", 1]]);
  assert.match(lines[0].note ?? "", / by default$/);
  assert.equal(lines[1].note, null);
});

test("an account without a preset shows only while a thread uses it", () => {
  const accounts = [account("", "claude"), account("", "codex")];
  assert.deepEqual(accountLines(accounts, [pane(1, "codex", "")]).map((l) => l.title), ["Codex"]);
});

test("the Usage page puts Limits and Accounts above the history, and keeps the quiet line", () => {
  const page = src("usage-page.tsx");
  const top = page.indexOf('<div className="uh-top">');
  assert.ok(top > 0 && top < page.indexOf("<Body"), "limits and accounts come before the history");
  assert.ok(page.indexOf("{head}") < top, "under the page header");
  assert.match(page, /keeps no usage history/, "a daemon without history still gets one line");
  const app = src("App.tsx");
  assert.match(app, /<LimitsCard[\s\S]*?onRefresh=/);
  assert.match(app, /<AccountsCard[\s\S]*?setSettingsAt\("providers"\);\s*setDialog\("settings"\)/, "Manage opens Settings, Accounts");
  assert.ok(src("styles.css").includes(".phone .uh-top {\n  grid-template-columns: minmax(0, 1fr);"), "one column on a phone");
});

test("the limits live on the Usage page only: no pill, and the tray's reset opens the page", () => {
  const app = src("App.tsx");
  assert.doesNotMatch(app, /usageOpen|usagePill/);
  assert.doesNotMatch(src("usage-view.tsx"), /u-pill|u-pop"/);
  assert.match(app, /case "reset":[\s\S]*?show\("usage"\);\s*setResetAsk\(action\.account\);/);
  // Opening the page reads the idle accounts again.
  assert.match(app, /const usageShown = phone \? phoneView === "usage" : deskView === "usage";/);
});
