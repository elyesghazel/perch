import { test } from "node:test";
import assert from "node:assert/strict";
import { type Item, groupSteps, readImages, transcriptRows } from "../src/turn-fold.ts";

const none = new Set<number>();
let n = 0;
const user = (): Item => ({ type: "user", id: ++n, ts: 0, steer: false, text: "go" });
const note = (text = "ok"): Item => ({ type: "text", id: ++n, ts: 0, text, inherited: false });
const tool = (name: string, input: unknown = {}, error = false, done = true): Item => ({
  type: "tool", id: ++n, ts: 0, name, input, useId: null,
  result: done ? { ts: 1, text: "", error } : undefined,
});
const turn = (ms = 58_000): Item => ({ type: "turn", id: ++n, event: { id: n, ts: 0, type: "turn", duration_ms: ms } as never, files: 0 });

test("groups consecutive same-kind tools", () => {
  const rows = groupSteps([tool("Bash"), tool("Bash"), tool("Bash"), tool("Read", { file_path: "a" })], none);
  assert.deepEqual(rows.map((r) => r.type), ["group", "tool"]);
  assert.equal(rows[0]!.type === "group" && rows[0].tools.length, 3);
});

test("a finished turn folds into one worked row before the answer", () => {
  const rows = transcriptRows([user(), tool("Bash"), note("step"), tool("Bash"), note("answer"), turn()], none, false);
  assert.deepEqual(rows.map((r) => r.type), ["user", "worked", "text", "completion"]);
  const worked = rows[1]!;
  assert.equal(worked.type === "worked" && worked.label, "Worked for 58s");
});

test("failed and pending steps stay outside the fold", () => {
  const failed = tool("Bash", {}, true);
  const rows = transcriptRows([user(), tool("Bash"), failed, note("done"), turn()], none, false);
  assert.ok(rows.some((r) => r === failed));
  const pending: Item = { type: "permission", id: 900, event: {} as never };
  const open = transcriptRows([user(), tool("Bash"), pending], new Set([900]), true);
  assert.ok(open.some((r) => r === pending));
});

test("a running turn is not folded", () => {
  const rows = transcriptRows([user(), tool("Bash"), tool("Bash"), tool("Bash", {}, false, false)], none, true);
  assert.ok(!rows.some((r) => r.type === "worked"));
});

test("reads of raster images inside the folder give thumbnails", () => {
  const read = tool("Read", { file_path: "/w/shot.png" }) as Extract<Item, { type: "tool" }>;
  assert.deepEqual(readImages(read, "/w"), ["shot.png"]);
  assert.deepEqual(readImages(read, "/other"), []);
  const text = tool("Read", { file_path: "/w/a.ts" }) as Extract<Item, { type: "tool" }>;
  assert.deepEqual(readImages(text, "/w"), []);
});
