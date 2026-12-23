import assert from "node:assert/strict";
import { test } from "node:test";
import { agoWords, excerpt, folderName, petRows, sectionStarts, shortPath, standing } from "../src/mention-rows.ts";
import type { PaneMeta } from "../src/protocol.ts";

test("a file shows its name and at most two parent folders", () => {
  assert.deepEqual(shortPath("prices.py"), { name: "prices.py", dir: "" });
  assert.deepEqual(shortPath("src/prices.py"), { name: "prices.py", dir: "src" });
  assert.deepEqual(shortPath("src/utils/prices.py"), { name: "prices.py", dir: "src/utils" });
  assert.deepEqual(shortPath("a/server/utils/prices.py"), { name: "prices.py", dir: "…/server/utils" });
  assert.deepEqual(shortPath("a/b/c/d/x.rs"), { name: "x.rs", dir: "…/c/d" });
});

test("a reply is cut to one line with an ellipsis", () => {
  assert.equal(excerpt("needs changes"), "needs changes");
  assert.equal(excerpt("  two\n\nlines\there "), "two lines here");
  const cut = excerpt("x".repeat(100), 10);
  assert.equal(cut.length, 10);
  assert.ok(cut.endsWith("…"));
  assert.equal(excerpt("y".repeat(10), 10), "y".repeat(10));
});

test("states, times and the folder name read plainly", () => {
  assert.deepEqual(standing("need"), { tone: "need", word: "needs you" });
  assert.equal(standing("work").tone, "work");
  assert.equal(standing("sleep", 5).tone, "done");
  assert.deepEqual(standing("sleep"), { tone: "idle", word: "asleep" });
  assert.equal(agoWords(1000, 1000 + 2 * 60_000), "2 min ago");
  assert.equal(agoWords(1000, 1000 + 30_000), "just now");
  assert.equal(agoWords(0, 3 * 3_600_000), "3 h ago");
  assert.equal(folderName("/home/x/shop/"), "shop");
  assert.equal(folderName(null), "");
});

function pane(id: number, handle: string, agent: object = {}, more: object = {}): PaneMeta {
  return {
    id,
    last_message: null,
    ring: null,
    state: "idle",
    agent: { running: true, busy: false, pending: [], provider: "claude", profile: { handle, name: handle }, ...agent },
    ...more,
  } as unknown as PaneMeta;
}

test("pets already in the thread come first, the others after, in their own order", () => {
  const profiles = [
    { handle: "ada", name: "Ada" },
    { handle: "hoot", name: "Hoot" },
    { handle: "tock", name: "Tock" },
  ];
  const now = 10 * 60_000;
  const rows = petRows(
    profiles,
    [pane(5, "tock", { finished_ms: now - 2 * 60_000, model_name: "Sonnet 5.5" }, { last_message: "needs changes" })],
    now,
  );
  assert.deepEqual(rows.map((r) => r.profile.handle), ["tock", "ada", "hoot"]);
  assert.deepEqual(rows.map((r) => r.inThread), [true, false, false]);
  assert.equal(rows[0]!.when, "done 2 min ago");
  assert.equal(rows[0]!.last, "needs changes");
  assert.equal(rows[0]!.model, "Sonnet 5.5");
  assert.equal(rows[1]!.when, "not in this thread yet");
  assert.equal(rows[1]!.model, null);
});

test("a working pet names its state, a waiting one needs you", () => {
  const [work] = petRows([{ handle: "a", name: "A" }], [pane(1, "a", { busy: true })], 0);
  assert.equal(work!.when, "working");
  const [need] = petRows([{ handle: "a", name: "A" }], [pane(1, "a", { busy: true, pending: [{}] })], 0);
  assert.equal(need!.standing.tone, "need");
});

test("sections start where their first row is, in menu order", () => {
  assert.deepEqual(sectionStarts(["pets", "pets", "threads", "files", "files", null]), [
    { section: "pets", at: 0 },
    { section: "threads", at: 2 },
    { section: "files", at: 3 },
  ]);
  assert.deepEqual(sectionStarts(["files", null]), [{ section: "files", at: 0 }]);
});
