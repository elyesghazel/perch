import assert from "node:assert/strict";
import { test } from "node:test";

import {
  defaultChoices,
  defaultProvider,
  loginOpen,
  parseLogin,
  primaryCard,
  summarise,
} from "../src/provider-cards.ts";
import type { ProviderCard } from "../src/protocol.ts";

function card(over: Partial<ProviderCard>): ProviderCard {
  return {
    preset: "claude-agent",
    provider: "claude",
    name: "Claude Code",
    enabled: true,
    default: false,
    program: "claude",
    args: [],
    env: [],
    model: null,
    models: [],
    permission_mode: null,
    own_account: false,
    installed: true,
    version: "2.1.4 (Claude Code)",
    signed_in: true,
    plan: "max",
    error: null,
    install_command: "curl -fsSL https://claude.ai/install.sh | bash",
    ...over,
  };
}

test("a signed-in provider says so with its version and plan, and offers Manage", () => {
  const s = summarise([card({})], "claude")!;
  assert.equal(s.name, "Claude");
  assert.equal(s.status, "Signed in");
  assert.equal(s.action, "manage");
  assert.equal(s.detail, "Version 2.1.4 (Claude Code) · max plan");
});

test("not installed offers Install with the command; signed out offers Sign in", () => {
  const missing = summarise([card({ installed: false, signed_in: null, version: null })], "claude")!;
  assert.deepEqual([missing.state, missing.action, missing.actionLabel], ["missing", "install", "Install"]);
  assert.ok(missing.installCommand?.includes("install.sh"));
  const out = summarise([card({ signed_in: false, preset: "codex-agent", provider: "codex" })], "codex")!;
  assert.deepEqual([out.state, out.action, out.status], ["signed-out", "sign-in", "Installed, not signed in"]);
});

test("an unknown sign-in state and a switched-off account stay honest", () => {
  assert.equal(summarise([card({ signed_in: null })], "claude")!.status, "Installed");
  const off = summarise([card({ enabled: false })], "claude")!;
  assert.deepEqual([off.state, off.action], ["off", "manage"]);
  assert.equal(summarise([card({})], "codex"), null);
});

test("the card stands for the default, then an enabled, account of its provider", () => {
  const cards = [
    card({ preset: "claude-off", enabled: false }),
    card({ preset: "claude-work" }),
    card({ preset: "claude-main", default: true }),
  ];
  assert.equal(primaryCard(cards, "claude")?.preset, "claude-main");
  assert.equal(primaryCard(cards.slice(0, 2), "claude")?.preset, "claude-work");
});

test("the default agent is chosen among the providers that can start", () => {
  const cards = [
    card({ preset: "claude-agent", default: true }),
    card({ preset: "codex-agent", provider: "codex", installed: false }),
  ];
  assert.deepEqual(defaultChoices(cards).map((c) => c.provider), ["claude"]);
  assert.equal(defaultProvider(cards), "claude");
  // A plain terminal as the default selects neither.
  const terminal = [card({ preset: "shell", provider: "", default: true }), card({})];
  assert.equal(defaultProvider(terminal), null);
});

test("a sign-in reply is checked: unknown states and non-https pages are refused", () => {
  const ok = parseLogin({ ok: true, state: "waiting", url: "https://auth.example.com/device", code: "AB12-CD34", paste: false, error: null });
  assert.equal(ok?.code, "AB12-CD34");
  assert.equal(loginOpen(ok), true);
  assert.equal(parseLogin({ ok: true, state: "waiting", url: "javascript:alert(1)" })?.url, null);
  assert.equal(parseLogin({ ok: true, state: "waiting", url: "https://u:p@x.com/" })?.url, null);
  assert.equal(parseLogin({ ok: true, state: "weird" }), null);
  assert.equal(parseLogin({ ok: false, error: "no" }), null);
  assert.equal(loginOpen(parseLogin({ ok: true, state: "done" })), false);
});
