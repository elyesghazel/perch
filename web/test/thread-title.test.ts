import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentEvent, AgentMeta, PaneMeta } from "../src/protocol.ts";
import { firstPrompt, firstWords, hasOwnTitle, searchHitTitle, threadTitle } from "../src/thread-title.ts";

const pane = (over: Partial<PaneMeta> = {}, agent: Partial<AgentMeta> = {}): PaneMeta => ({
  id: 1, title: "claude", name: null, cwd: "/src/ai", branch: null, fg: "claude", ring: null, working: false,
  exited: null, last_message: null, parent: null, state: "done", size: [80, 24],
  agent: { id: "a", provider: "claude", permission_mode: "default", last_event: 0, busy: false, running: true, pending: [], ...agent },
  ...over,
});
const ev = (id: number, kind: string, text?: string): AgentEvent => ({ id, ts: 0, kind, ...(text === undefined ? {} : { text }) });

test("the first words of a message, cut with an ellipsis", () => {
  assert.equal(firstWords("Explain the traefik setup"), "Explain the traefik setup");
  assert.equal(firstWords("  please explain\nthe traefik setup on the vps today "), "please explain the traefik setup on…");
  assert.equal(firstWords("a".repeat(80)).length, 49);
});

test("the first prompt only from a log that starts at the thread's first event", () => {
  assert.equal(firstPrompt([ev(1, "system"), ev(2, "user", "Fix the tree"), ev(3, "user", "and more")]), "Fix the tree");
  assert.equal(firstPrompt([ev(40, "user", "a later prompt")]), null);
  assert.equal(firstPrompt([ev(1, "assistant", "hi")]), null);
  assert.equal(firstPrompt(undefined), null);
});

test("a generated title, a rename or a spawn name wins over the first prompt (#150)", () => {
  assert.equal(threadTitle(pane({ title: "Explain traefik setup" }, { generated_title: "Explain traefik setup" }), "say hi"), "Explain traefik setup");
  assert.equal(threadTitle(pane({ title: "reviewer", name: "reviewer" }), "Review the PR"), "reviewer");
  // A rename sets the title the daemon sends: anything but a preset's name.
  assert.equal(threadTitle(pane({ title: "tests" }), "Write the tests", new Set(["claude", "fake-agent"])), "tests");
});

test("until then, the first words of the first prompt, else the preset's name", () => {
  assert.equal(threadTitle(pane(), "Explain the traefik setup on the server please"), "Explain the traefik setup on the…");
  assert.equal(threadTitle(pane({ title: "fake-agent", fg: "" }), "Fix it", new Set(["fake-agent"])), "Fix it");
  assert.equal(threadTitle(pane(), null), "claude");
  assert.equal(hasOwnTitle(pane({ agent: null })), true);
});

test("a search hit takes the stored title when its pane has none of its own", () => {
  const titleOf = (p: PaneMeta) => p.title;
  const hit = { label: "claude-agent", title: "Deploy the web app" };
  // A live thread with its own title goes by it.
  assert.equal(searchHitTitle(hit, pane({ title: "Fix the tree" }, { generated_title: "Fix the tree" }), titleOf), "Fix the tree");
  // An archived thread that shows only "claude", and a closed one.
  assert.equal(searchHitTitle(hit, pane({}, { archived: true }), titleOf), "Deploy the web app");
  assert.equal(searchHitTitle(hit, undefined, titleOf), "Deploy the web app");
  // An older daemon sends no title.
  assert.equal(searchHitTitle({ label: "claude-agent" }, undefined, titleOf), "claude-agent");
  assert.equal(searchHitTitle({ label: "claude-agent", title: null }, pane(), titleOf), "claude");
});
