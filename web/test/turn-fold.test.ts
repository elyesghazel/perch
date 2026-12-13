import { test } from "node:test";
import assert from "node:assert/strict";
import { type Item, LIVE_TAIL, groupSteps, readImages, transcriptRows, userItem } from "../src/turn-fold.ts";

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

test("a short running turn is not folded", () => {
  const rows = transcriptRows([user(), tool("Bash"), tool("Bash"), tool("Bash", {}, false, false)], none, true);
  assert.ok(!rows.some((r) => r.type === "worked"));
});

test("a running turn folds steps before its latest note (#308)", () => {
  const latest = note("now the web part");
  const running = tool("Read", { file_path: "b" }, false, false);
  const rows = transcriptRows([
    user(), note("first"), tool("Bash"), tool("Bash"), note("second"), tool("Read", { file_path: "a" }),
    latest, tool("Bash"), running,
  ], none, true);
  assert.deepEqual(rows.map((r) => r.type), ["user", "worked", "note", "tool", "tool"]);
  const worked = rows[1]!;
  assert.equal(worked.type === "worked" && worked.label, "3 earlier steps");
  assert.equal(rows[2]!.type === "note" && rows[2].text, "now the web part");
  assert.equal(rows[4], running);
});

test("a long tool burst after the latest note still folds", () => {
  const items = [user(), note("go")];
  for (let i = 0; i < 6; i++) items.push(i % 2 ? tool("Bash") : tool("Read", { file_path: `f${i}` }));
  const rows = transcriptRows(items, none, true);
  assert.equal(rows[1]!.type, "worked");
  assert.equal(rows.length, 2 + LIVE_TAIL);
});

test("a running turn keeps failures and pending requests out of the fold", () => {
  const failed = tool("Bash", {}, true);
  const pending: Item = { type: "permission", id: 901, event: {} as never };
  const rows = transcriptRows([
    user(), tool("Bash"), failed, tool("Read", { file_path: "a" }), tool("Bash"), pending, note("wait"), tool("Bash"),
  ], new Set([901]), true);
  assert.ok(rows.includes(failed) && rows.includes(pending));
  assert.equal(rows.find((r) => r.type === "worked")?.type, "worked");
});

test("reads of raster images inside the folder give thumbnails", () => {
  const read = tool("Read", { file_path: "/w/shot.png" }) as Extract<Item, { type: "tool" }>;
  assert.deepEqual(readImages(read, "/w"), ["shot.png"]);
  assert.deepEqual(readImages(read, "/other"), []);
  const text = tool("Read", { file_path: "/w/a.ts" }) as Extract<Item, { type: "tool" }>;
  assert.deepEqual(readImages(text, "/w"), []);
});

test("a room's prompt shows its words without the marks, and who handed it over", () => {
  const raw = '@ada mentioned you.\n\n<agent-message id="n1">\nrun the tests\n</agent-message id="n1">\n\n(perch room: also here: @bob.)';
  const passed = userItem({ id: 4, ts: 1, kind: "user", text: raw, shown: "run the tests", handover: { from: { handle: "ada", name: "Ada", bird: "owl" }, agent: "a-1" } });
  assert.equal(passed.text, "run the tests");
  assert.equal(passed.handover?.from?.handle, "ada");
  assert.equal(passed.handover?.agent, "a-1");
  // The thread's main agent has no profile.
  const main = userItem({ id: 5, ts: 1, kind: "user", text: raw, shown: "go", handover: { from: null, agent: "a-0" } });
  assert.equal(main.handover?.from, null);
  // The user's own words to a member: shown without the note, as the user's.
  const asked = userItem({ id: 6, ts: 1, kind: "user", text: "hi\n\n(perch room: also here: @bob.)", shown: "hi" });
  assert.equal(asked.text, "hi");
  assert.equal(asked.handover, undefined);
});

test("a user event from an older daemon shows its text as sent", () => {
  const old = userItem({ id: 7, ts: 1, kind: "user", text: "fix it", room_replies: 2, steer: true });
  assert.deepEqual(
    { text: old.text, replies: old.replies, steer: old.steer, handover: old.handover },
    { text: "fix it", replies: 2, steer: true, handover: undefined },
  );
});
