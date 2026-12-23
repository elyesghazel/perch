import { test } from "node:test";
import assert from "node:assert/strict";
import { cardSqueezed, decisionBadge, foldApprovals, moreBelow, otherFields, planOutcome, planParts } from "../src/approvals.ts";
import { toolView } from "../src/tool-view.ts";

type Item =
  | { type: "tool"; id: number; name: string; useId: string | null; approval?: { id: number; decision?: string } }
  | { type: "permission"; id: number; event: Record<string, unknown>; decision?: string }
  | { type: "text"; id: number };

const tool = (id: number, name: string, useId: string | null): Item => ({ type: "tool", id, name, useId });
const ask = (id: number, event: Record<string, unknown>, decision?: string): Item => ({ type: "permission", id, event, decision });

test("an answered request becomes its tool row's badge, not a second line (#148)", () => {
  const items = foldApprovals<Item>([
    tool(1, "Bash", "t1"),
    ask(2, { tool_name: "Bash", tool_use_id: "t1" }, "allow"),
    { type: "text", id: 3 },
    tool(4, "Write", "t2"),
    ask(5, { tool_name: "Write", tool_use_id: "t2" }, "deny"),
  ]);
  assert.deepEqual(items.map((i) => i.type), ["tool", "text", "tool"]);
  const [bash, , write] = items as Extract<Item, { type: "tool" }>[];
  assert.equal(bash!.approval?.id, 2);
  assert.equal(decisionBadge(bash!.approval?.decision)?.label, "Allowed");
  assert.equal(decisionBadge(write!.approval?.decision)?.label, "Denied");
  assert.equal(decisionBadge(write!.approval?.decision)?.tone, "bad");
});

test("an open request is the tool row itself: one place per tool", () => {
  const items = foldApprovals<Item>([tool(1, "Bash", "t1"), ask(2, { tool_name: "Bash", tool_use_id: "t1" })]);
  assert.equal(items.length, 1);
  const only = items[0] as Extract<Item, { type: "tool" }>;
  assert.equal(only.approval?.id, 2);
  assert.equal(only.approval?.decision, undefined);
});

test("requests without their tool call, questions and mismatches keep their own row", () => {
  const items = foldApprovals<Item>([
    tool(1, "Bash", "t1"),
    ask(2, { tool_name: "shell", tool_use_id: null }),
    ask(3, { tool_name: "Write", tool_use_id: "t1" }),
    ask(4, { tool_name: "AskUserQuestion", tool_use_id: "t1", questions: [{ question: "?" }] }),
    ask(5, { tool_name: "Bash", tool_use_id: "gone" }),
  ]);
  assert.deepEqual(items.map((i) => i.id), [1, 2, 3, 4, 5]);
  assert.equal((items[0] as Extract<Item, { type: "tool" }>).approval, undefined);
});

test("a second request for the same call keeps its own row", () => {
  const items = foldApprovals<Item>([
    tool(1, "Bash", "t1"),
    ask(2, { tool_name: "Bash", tool_use_id: "t1" }, "deny"),
    ask(3, { tool_name: "Bash", tool_use_id: "t1" }),
  ]);
  assert.deepEqual(items.map((i) => i.id), [1, 3]);
});

test("a plan request shows its markdown and every other field it carries", () => {
  const input = { plan: "# Add dark mode\n\n1. tokens", allowedPrompts: [{ tool: "Bash", prompt: "run tests" }] };
  const { plan, rest } = planParts(input);
  assert.equal(plan, input.plan);
  assert.deepEqual(rest, [["allowedPrompts", input.allowedPrompts]]);
  // A plan that is not text is shown as a field, not dropped.
  assert.deepEqual(planParts({ plan: 3 }).rest, [["plan", 3]]);
  assert.equal(planOutcome("allow"), "Plan approved");
  assert.equal(planOutcome("always"), "Plan approved");
  assert.equal(planOutcome("deny"), "Kept planning");
  const view = toolView("ExitPlanMode", input, "");
  assert.equal(view.label, "Plan");
  assert.equal(view.what, "Add dark mode");
});

test("the open card shows every field besides the command it already shows", () => {
  const input = { command: "ls", description: "List files", timeout: 5000, run_in_background: false, extra: null };
  assert.deepEqual(otherFields(input, "command", "List files"), [["timeout", 5000], ["run_in_background", false]]);
  // A description other than the one shown under the command is a field too.
  assert.deepEqual(otherFields(input, "command", "Something else").map(([k]) => k), ["description", "timeout", "run_in_background"]);
  assert.deepEqual(otherFields({ file_path: "a.ts", content: "x\ny" }, "file_path", "").map(([k]) => k), ["content"]);
  assert.deepEqual(otherFields("text", null, ""), []);
});

test("a command box says when there is more under its edge", () => {
  assert.equal(moreBelow(0, 60, 200), true);
  assert.equal(moreBelow(140, 60, 200), false);
  assert.equal(moreBelow(0, 60, 60), false);
});

test("a card too low for its command and answers is squeezed", () => {
  // 300 of content with a 200 command box: 100 of chrome, 60 of command.
  assert.equal(cardSqueezed(111, 300, 200, 200), true);
  assert.equal(cardSqueezed(215, 300, 200, 200), false);
  // A one-line command needs only its own height.
  assert.equal(cardSqueezed(125, 120, 20, 20), false);
});
