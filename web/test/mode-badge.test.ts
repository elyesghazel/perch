import assert from "node:assert/strict";
import { test } from "node:test";
import { threadModeBadge } from "../src/mode-badge.ts";

const BYPASS = "bypassPermissions";

test("a thread in the Bypass default carries no badge", () => {
  assert.equal(threadModeBadge("claude", BYPASS, { claude: BYPASS }), null);
});

test("a thread that left a Bypass default is marked with its own mode", () => {
  assert.equal(threadModeBadge("claude", "default", { claude: BYPASS }), "other");
  assert.equal(threadModeBadge("claude", "plan", { claude: BYPASS }), "other");
});

test("a Bypass thread keeps the warning badge when the default asks", () => {
  assert.equal(threadModeBadge("claude", BYPASS, {}), "bypass");
  assert.equal(threadModeBadge("claude", BYPASS, undefined), "bypass");
  assert.equal(threadModeBadge("claude", BYPASS, { claude: "auto" }), "bypass");
});

test("a thread in the asking default carries no badge", () => {
  assert.equal(threadModeBadge("claude", "default", {}), null);
  assert.equal(threadModeBadge("claude", "auto", { claude: "auto" }), null);
});

test("the default is per provider, and terminals carry none", () => {
  assert.equal(threadModeBadge("codex", "default", { claude: BYPASS }), null);
  assert.equal(threadModeBadge(undefined, undefined, { claude: BYPASS }), null);
});

test("a Codex pet shows its thread's mode instead of a picker the daemon refuses", async () => {
  const { inheritsMode } = await import("../src/mode-badge.ts");
  assert.equal(inheritsMode("codex", { handle: "reviewer" }), true);
  assert.equal(inheritsMode("claude", { handle: "reviewer" }), false);
  assert.equal(inheritsMode("codex", null), false);
  const { readFileSync } = await import("node:fs");
  const agent = readFileSync(new URL("../src/agent.tsx", import.meta.url), "utf8");
  assert.match(agent, /inheritsMode\(agent\.provider, agent\.profile\) \? \(/);
  // The words around the mode are their own spans: a phone shows the mode only.
  assert.match(agent, />Mode: as thread \(<\/span>\s*\{modeLabel\(agent\.provider, agent\.permission_mode\)\}/);
  // Nor does Shift+Tab try to cycle it.
  assert.match(agent, /event\.shiftKey && host\.live && !inheritsMode\(agent\.provider, agent\.profile\)/);
});
