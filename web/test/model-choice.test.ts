import assert from "node:assert/strict";
import { test } from "node:test";
import { choiceLabel, cleanChoice, effortOptions, lastChoice, rememberChoice } from "../src/model-choice.ts";

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  };
}

test("the last model and effort are remembered per provider", () => {
  const store = memory();
  assert.deepEqual(lastChoice("claude", store), { model: null, effort: null });
  rememberChoice("claude", { model: "opus", effort: "high" }, store);
  rememberChoice("codex", { model: "gpt-x", effort: "minimal" }, store);
  assert.deepEqual(lastChoice("claude", store), { model: "opus", effort: "high" });
  assert.deepEqual(lastChoice("codex", store), { model: "gpt-x", effort: "minimal" });
  rememberChoice("claude", { model: null, effort: null }, store);
  assert.deepEqual(lastChoice("claude", store), { model: null, effort: null });
  assert.deepEqual(lastChoice("codex", store), { model: "gpt-x", effort: "minimal" });
});

test("efforts and models the provider doesn't take are dropped", () => {
  assert.deepEqual(cleanChoice("claude", { model: "opus", effort: "minimal" }), { model: "opus", effort: null });
  assert.deepEqual(cleanChoice("codex", { model: "a b", effort: "max" }), { model: null, effort: null });
  assert.deepEqual(cleanChoice("claude", { model: "--settings=x" }), { model: null, effort: null });
  assert.deepEqual(cleanChoice("claude", { model: "-x" }), { model: null, effort: null });
  assert.ok(effortOptions("claude").includes("max"));
  assert.ok(!effortOptions("codex").includes("max"));
  assert.deepEqual(effortOptions("__proto__"), []);
});

test("broken or hostile storage falls back to the defaults", () => {
  const store = memory();
  store.data.set("perch.models", "{not json");
  assert.deepEqual(lastChoice("claude", store), { model: null, effort: null });
  store.data.set("perch.models", JSON.stringify({ claude: { model: 5, effort: "rm -rf" } }));
  assert.deepEqual(lastChoice("claude", store), { model: null, effort: null });
  rememberChoice("__proto__", { model: "opus", effort: null }, store);
  assert.equal(({} as Record<string, unknown>).model, undefined);
  assert.deepEqual(lastChoice("toString", store), { model: null, effort: null });
  const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.deepEqual(lastChoice("claude", throwing), { model: null, effort: null });
  rememberChoice("claude", { model: "opus", effort: null }, throwing);
});

test("the chip names the model and effort", () => {
  assert.equal(choiceLabel({ model: null, effort: null }), "Default");
  assert.equal(choiceLabel({ model: "opus", effort: "high" }), "opus · high");
});

import { accountName, accountsOf, defaultName, isModel, listedModels, modelEfforts, modelName, presetLabel } from "../src/model-choice.ts";
import type { Presets } from "../src/protocol.ts";

const reported: Presets = {
  default: "claude",
  presets: [
    { name: "shell", command: [] },
    {
      name: "claude",
      command: ["claude"],
      agent: "claude",
      models: ["claude-opus-5", "--bad"],
      color: "#0090ff",
      catalog: {
        source: "reported",
        models: [
          { id: "opus", name: "Opus 5.5", resolved: "claude-opus-5-5", efforts: ["low", "max", "turbo"], default: true },
          { id: "haiku", name: "Haiku 5.5", resolved: "claude-haiku-5-5" },
          { id: "claude-opus-5", name: "Opus 5", more: true },
        ],
      },
    },
    {
      name: "claude-work",
      command: ["claude"],
      agent: "claude",
      color: "url(x)",
      catalog: { source: "fallback", models: [{ id: "claude-opus-5-5", name: "Opus 5.5" }] },
    },
    { name: "opencode", command: ["opencode", "acp"], agent: "acp" },
  ],
};

test("agent presets become accounts with the daemon's names and checked colours", () => {
  const accounts = accountsOf(reported);
  assert.deepEqual(accounts.map((a) => a.preset), ["claude", "claude-work", "opencode"]);
  const [main, work, acp] = accounts;
  assert.equal(main.color, "#0090ff");
  assert.equal(work.color, null, "anything but #rrggbb is dropped");
  assert.deepEqual(main.extra, ["claude-opus-5"]);
  assert.equal(accountName(main), "Claude");
  assert.equal(accountName(work), "Claude · work");
  assert.equal(accountName(acp), "OpenCode");
  // Names come from the report, by id or by the full id an alias stands for.
  assert.equal(modelName(main, "opus"), "Opus 5.5");
  assert.equal(modelName(main, "claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelName(main, "opus[1m]"), "Opus 5.5 (1M)");
  assert.equal(modelName(main, "some-new-model"), "some-new-model");
  assert.equal(defaultName(main), "Opus 5.5");
  assert.equal(defaultName(work), null, "a fallback list names no default");
  // Older models wait behind "Other model id"; the preset's extra ids show.
  assert.deepEqual(listedModels(main).map((m) => [m.id, m.name]), [
    ["opus", "Opus 5.5"],
    ["haiku", "Haiku 5.5"],
    ["claude-opus-5", "Opus 5"],
  ]);
  assert.deepEqual(listedModels(acp), [], "an ACP agent's model is its own config's");
  // Efforts follow the model where reported, always within perch's levels.
  assert.deepEqual(modelEfforts(main, "claude", "opus"), ["low", "max"]);
  assert.deepEqual(modelEfforts(main, "claude", null), ["low", "max"]);
  assert.deepEqual(modelEfforts(main, "claude", "haiku"), effortOptions("claude"));
  assert.deepEqual(modelEfforts(acp, "acp", null), []);
});

test("until Claude reports its list, a bare alias is the fallback's model of its family (#227)", () => {
  const fallback = [
    { id: "claude-opus-5-5", name: "Opus 5.5" },
    { id: "claude-haiku-5-5", name: "Haiku 5.5" },
  ];
  const [claude] = accountsOf({
    default: "claude",
    presets: [{ name: "claude", command: ["claude"], agent: "claude", model: "haiku", models: ["opus", "claude-opus-5"], catalog: { source: "fallback", models: fallback } }],
  });
  assert.equal(modelName(claude, "haiku"), "Haiku 5.5");
  assert.ok(isModel(claude, fallback[1], "haiku"));
  assert.ok(!isModel(claude, fallback[0], "haiku"));
  assert.ok(!isModel(claude, fallback[1], "claude-haiku"), "only a bare alias");
  // No raw "haiku" or "opus" next to the named rows; an unknown id still shows.
  assert.deepEqual(listedModels(claude).map((m) => m.name), ["Opus 5.5", "Haiku 5.5", "claude-opus-5"]);
  // A reported list names aliases itself: no guessing there.
  const [main] = accountsOf(reported);
  assert.ok(!isModel(main, { id: "claude-haiku-6", name: "Haiku 6" }, "haiku"));
});

test("an agent preset whose CLI is not installed is not offered (#227)", () => {
  const presets: Presets = {
    default: "claude",
    presets: [
      { name: "claude", command: ["claude"], agent: "claude", installed: true },
      { name: "codex", command: ["codex"], agent: "codex", installed: false },
      { name: "older", command: ["claude"], agent: "claude" },
    ],
  };
  assert.deepEqual(accountsOf(presets).map((a) => a.preset), ["claude", "older"]);
});

test("without a presets reply each provider is one account with no names", () => {
  const accounts = accountsOf(null);
  assert.deepEqual(accounts.map((a) => a.provider), ["claude", "codex", "acp"]);
  assert.equal(modelName(accounts[0], "opus"), "opus");
});

test("a default preset goes by the provider's name, other accounts keep theirs", () => {
  assert.equal(presetLabel("claude", "claude-agent"), "");
  assert.equal(presetLabel("codex", "codex-agent"), "");
  assert.equal(presetLabel("acp", "opencode-agent"), "");
  assert.equal(presetLabel("claude", "claude"), "");
  assert.equal(presetLabel("claude", "Claude"), "");
  assert.equal(presetLabel("claude", "claude-work"), "Work");
  assert.equal(presetLabel("acp", "opencode-local"), "Local");
  assert.equal(presetLabel("claude", "review"), "Review");
  assert.equal(accountName({ provider: "claude", preset: "claude-agent" }), "Claude");
  assert.equal(accountName({ provider: "acp", preset: "opencode-agent" }), "OpenCode");
});
