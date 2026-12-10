// node --test test/  (Node 22.6+ strips the types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The renderer shows an image only through the download endpoint, as a blob
// in <img>; it never gives agent text to an element's src.
const md = readFileSync(new URL("../src/md.tsx", import.meta.url), "utf8");

test("inline images load only through the folder check and the download endpoint", () => {
  assert.ok(md.includes("inFolder("));
  assert.ok(md.includes('format?.kind !== "image"'));
  assert.ok(md.includes("<FileThumbnail"));
  assert.ok(!/<img\b/.test(md), "md.tsx never writes an <img> from agent text");
  assert.ok(!md.includes("dangerouslySetInnerHTML"));
});
