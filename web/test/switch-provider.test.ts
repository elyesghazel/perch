import assert from "node:assert/strict";
import { test } from "node:test";
import { canSwitchProvider, changesVendor, switchTargets, vendorOf } from "../src/switch-provider.ts";
import type { AgentMeta } from "../src/protocol.ts";

const agent = (over: Partial<AgentMeta> = {}): AgentMeta => ({
  id: "a1",
  provider: "claude",
  permission_mode: "default",
  last_event: 0,
  busy: false,
  running: true,
  pending: [],
  ...over,
});

test("a vendor change is detected between providers, not within one", () => {
  assert.equal(changesVendor("claude", "codex"), true);
  assert.equal(changesVendor("codex", "claude"), true);
  assert.equal(changesVendor("claude", "claude"), false);
  assert.equal(changesVendor("claude", "acp"), true);
  assert.equal(vendorOf("claude"), "Anthropic");
  assert.equal(vendorOf("codex"), "OpenAI");
});

test("only an idle thread can be moved", () => {
  assert.equal(canSwitchProvider(agent(), true), true);
  assert.equal(canSwitchProvider(agent(), false), false);
  assert.equal(canSwitchProvider(agent({ busy: true }), true), false);
  const pending = [{ event: 1 }] as unknown as AgentMeta["pending"];
  assert.equal(canSwitchProvider(agent({ pending }), true), false);
  assert.equal(canSwitchProvider(agent({ settled: true }), true), false);
  assert.equal(canSwitchProvider(agent({ profile: { handle: "x", name: "X" } }), true), false);
  const brief = { state: "writing" } as unknown as AgentMeta["brief"];
  assert.equal(canSwitchProvider(agent({ brief }), true), false);
  const wait = { } as unknown as AgentMeta["waiting_for"];
  assert.equal(canSwitchProvider(agent({ waiting_for: wait }), true), false);
});

test("the targets are the accounts of other providers", () => {
  const accounts = [
    { preset: "claude-agent", provider: "claude" },
    { preset: "codex-agent", provider: "codex" },
    { preset: "codex-work", provider: "codex" },
  ];
  assert.deepEqual(switchTargets(accounts, "claude").map((a) => a.preset), ["codex-agent", "codex-work"]);
  assert.deepEqual(switchTargets(accounts, "codex").map((a) => a.preset), ["claude-agent"]);
});
