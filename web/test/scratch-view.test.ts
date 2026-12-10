import assert from "node:assert/strict";
import { test } from "node:test";
import { fileUrl } from "../src/files.ts";
import type { PaneMeta } from "../src/protocol.ts";
import {
  deleteError, formatSize, modifiedText, parseListing, scratchSources, splitPath, usageText, usageTone,
} from "../src/scratch-view.ts";

const reply = (ok: Record<string, unknown>) => ({ Ok: { ok: true, ...ok } });

test("a listing keeps the files the daemon names and drops malformed ones", () => {
  const listing = parseListing(reply({
    files: [
      { path: "sub/a.png", bytes: 2048, modified_ms: 5 },
      { path: "", bytes: 1 },
      { bytes: 1 },
      { path: "b.txt", bytes: -3, modified_ms: "x" },
    ],
    more: true, used_bytes: 10, max_bytes: 100, full: false, keep_days: 30,
  }));
  assert.ok(!("error" in listing));
  assert.deepEqual(listing.files, [
    { path: "sub/a.png", bytes: 2048, modified_ms: 5 },
    { path: "b.txt", bytes: 0, modified_ms: 0 },
  ]);
  assert.deepEqual([listing.more, listing.used_bytes, listing.max_bytes, listing.keep_days], [true, 10, 100, 30]);
});

test("a refused list or an error reply becomes a message", () => {
  assert.deepEqual(parseListing({ Err: "no" }), { error: "no" });
  assert.deepEqual(parseListing({ Ok: { ok: false, error: "pane 3 is not an agent pane" } }), { error: "pane 3 is not an agent pane" });
  assert.deepEqual(parseListing({ Ok: null }), { error: "no answer" });
});

test("delete reports null on success and the reason otherwise", () => {
  assert.equal(deleteError({ Ok: { ok: true, used_bytes: 0 } }), null);
  assert.equal(deleteError({ Ok: { ok: false, error: "only plain files can be deleted" } }), "only plain files can be deleted");
  assert.equal(deleteError({ Err: "view-only device" }), "view-only device");
  assert.equal(deleteError({ Ok: {} }), "could not delete the file");
});

test("sizes use 1024 steps like the daemon's max_mb", () => {
  assert.equal(formatSize(0), "0 B");
  assert.equal(formatSize(1023), "1023 B");
  assert.equal(formatSize(1024), "1 KB");
  assert.equal(formatSize(1536), "1.5 KB");
  assert.equal(formatSize(1024 * 1024 * 12), "12 MB");
  assert.equal(formatSize(1024 ** 3), "1 GB");
  assert.equal(formatSize(300 * 1024 * 1024), "300 MB");
});

test("usage text and tone follow how full the area is", () => {
  const mb = 1024 * 1024;
  assert.equal(usageText({ used_bytes: 12 * mb, max_bytes: 1024 * mb, full: false }), "12 MB of 1 GB used");
  assert.equal(usageText({ used_bytes: 1024 * mb, max_bytes: 1024 * mb, full: true }), "Scratch space is full: 1 GB of 1 GB used");
  assert.equal(usageTone({ used_bytes: 10, max_bytes: 100, full: false }), undefined);
  assert.equal(usageTone({ used_bytes: 80, max_bytes: 100, full: false }), "warn");
  assert.equal(usageTone({ used_bytes: 100, max_bytes: 100, full: true }), "bad");
  assert.equal(usageTone({ used_bytes: 0, max_bytes: 0, full: false }), undefined);
});

test("modified times read as relative text", () => {
  const now = 1_000_000_000_000;
  assert.equal(modifiedText(0, now), "");
  assert.equal(modifiedText(now - 5_000, now), "just now");
  assert.equal(modifiedText(now - 5 * 60_000, now), "5 min ago");
  assert.equal(modifiedText(now - 3 * 3_600_000, now), "3 h ago");
  assert.equal(modifiedText(now - 36 * 3_600_000, now), "yesterday");
  assert.equal(modifiedText(now - 5 * 86_400_000, now), "5 days ago");
  assert.equal(modifiedText(now + 60_000, now), "just now");
});

test("a listed path splits into folder and name", () => {
  assert.deepEqual(splitPath("a.txt"), { dir: "", name: "a.txt" });
  assert.deepEqual(splitPath("out/img/a.png"), { dir: "out/img/", name: "a.png" });
});

test("the thread comes first, then only its own agent delegates", () => {
  const pane = (id: number, parent: number | null, agent: boolean) =>
    ({ id, parent, agent: agent ? {} : null }) as unknown as PaneMeta;
  const panes = [pane(1, null, true), pane(2, 1, true), pane(3, 1, false), pane(4, 2, true), pane(5, 1, true)];
  assert.deepEqual(scratchSources(1, panes), [
    { pane: 1, own: true }, { pane: 2, own: false }, { pane: 5, own: false },
  ]);
  assert.deepEqual(scratchSources(9, panes), [{ pane: 9, own: true }]);
});

test("scratch downloads name the area, project downloads do not", () => {
  assert.equal(fileUrl(7, "a b.png", "scratch"), "/files/7?area=scratch&path=a%20b.png");
  assert.equal(fileUrl(7, "a b.png"), "/files/7?path=a%20b.png");
});

test("plain text kinds preview as text and never as markup", async (t) => {
  const { fetchPreview, previewFormat, previewText, TEXT_LIMIT } = await import("../src/files.ts");
  for (const path of ["notes.txt", "README.MD", "run.log", "data.json", "a/b.yaml"]) {
    assert.deepEqual(previewFormat(path), { kind: "text", mime: "text/plain" }, path);
  }
  assert.equal(previewFormat("page.html")?.kind, "html");
  assert.equal(previewText(new TextEncoder().encode("<script>alert(1)</script>")), "<script>alert(1)</script>");
  const big = "x".repeat(TEXT_LIMIT + 1000);
  t.mock.method(globalThis, "fetch", async () => new Response(big));
  const { blob, truncated } = await fetchPreview(3, "big.log", previewFormat("big.log")!, new AbortController().signal, "scratch");
  assert.equal(truncated, true);
  assert.equal(blob.size, TEXT_LIMIT);
  t.mock.method(globalThis, "fetch", async () => new Response("small"));
  const small = await fetchPreview(3, "a.txt", previewFormat("a.txt")!, new AbortController().signal);
  assert.equal(small.truncated, undefined);
  assert.equal(await small.blob.text(), "small");
});
