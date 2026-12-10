import { test } from "node:test";
import assert from "node:assert/strict";
import { runTitle, shortPath, thoughtLine, toolLabel, toolView } from "../src/tool-view.ts";

test("a web search shows its query, not its JSON", () => {
  const v = toolView("WebSearch", { query: "stealth-model Qwen4 hugging face" }, '{"query":"stealth-model Qwen4 hugging face"}');
  assert.equal(v.label, "Searched the web");
  assert.equal(v.what, "stealth-model Qwen4 hugging face");
  assert.equal(v.icon, "globe");
  assert.equal(toolView("web_search", { query: "x" }, "").label, "Searched the web");
});

test("files show their last parts, commands their summary", () => {
  assert.equal(toolView("Read", { file_path: "/home/a/src/web/src/agent.tsx" }, "").what, "agent.tsx");
  const two = toolView("Read", { locations: ["/a/b/one.ts", "/a/c/two.ts"] }, "");
  assert.equal(two.what, "one.ts, two.ts");
  assert.equal(two.full, "/a/b/one.ts\n/a/c/two.ts");
  assert.equal(toolView("Bash", { command: "ls" }, "ls").label, "Ran");
  assert.equal(toolView("Edit", { file_path: "a.ts" }, "edit a.ts").what, "a.ts");
  assert.equal(toolView("apply_patch", {}, "edit b.ts (+1 more file)").what, "b.ts (+1 more file)");
  assert.equal(toolView("Grep", { pattern: "foo", path: "/x/y/z" }, "").what, "foo in …/y/z");
  assert.equal(toolView("WebFetch", { url: "https://huggingface.co/x/" }, "").what, "huggingface.co/x");
});

test("a helper agent is named by its description", () => {
  const v = toolView("Agent", { description: "Inspect Hugging Face repo page", subagent_type: "web-fetch", prompt: "..." }, "");
  assert.deepEqual(v.helper, { title: "Inspect Hugging Face repo page", kind: "web-fetch" });
  assert.equal(toolView("Task", { description: "x", subagent_type: "general-purpose" }, "").helper?.kind, "");
});

test("MCP and unknown tools keep a readable name", () => {
  assert.equal(toolView("mcp__claude_ai_Gmail__search_threads", {}, "{}").label, "Gmail: search threads");
  assert.equal(toolView("mcp__claude_ai_Gmail__search_threads", {}, "{}").what, "");
  assert.equal(toolView("Frobnicate", {}, '{"a":1}').label, "Frobnicate");
});

test("a helper's handback shows its message's first line", () => {
  const v = toolView("SubagentHandback", { message: "Traefik setup in /opt/docker/traefik\nmore" }, "");
  assert.equal(v.label, "Handed back");
  assert.equal(v.what, "Traefik setup in /opt/docker/traefik");
});

test("short paths and thought lines", () => {
  assert.equal(shortPath("a/b"), "a/b");
  assert.equal(thoughtLine("\n\n**Checking the page**\nmore"), "Checking the page");
});

test("a folded run is named by what its calls did", () => {
  assert.equal(runTitle(["Ran", "Ran", "Ran"]), "Ran 3 commands");
  assert.equal(runTitle(["Searched the web", "Searched the web", "Searched the web"]), "Ran 3 web searches");
  assert.equal(runTitle(["Read", "Read", "Read", "Read"]), "Read 4 files");
  assert.equal(runTitle(["Ran", "Read", "Ran"]), "Used 3 tools");
});

test("a call says whether it ran, runs or never ran", () => {
  assert.equal(toolLabel("Ran", "running"), "Running");
  assert.equal(toolLabel("Ran", "done"), "Ran");
  assert.equal(toolLabel("Wrote", "unrun"), "Write");
  assert.equal(toolLabel("Searched the web", "running"), "Searching the web");
  assert.equal(toolLabel("Todo", "unrun"), "Todo");
});
