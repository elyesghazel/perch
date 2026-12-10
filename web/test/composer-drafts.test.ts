import assert from "node:assert/strict";
import { test } from "node:test";
import { ComposerDrafts } from "../src/composer-drafts.ts";

test("a successful send clears the draft even after leaving the thread", async () => {
  const drafts = new ComposerDrafts();
  drafts.edit("first", "send this");
  drafts.edit("second", "keep this");

  const seen: string[] = [];
  const unmount = drafts.subscribe(() => seen.push(drafts.get("first").text));
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const sent = drafts.send("first", (text) => {
    assert.equal(text, "send this");
    return promise;
  });
  assert.equal(drafts.get("first").text, "send this");
  await drafts.send("first", () => assert.fail("send already in flight"));

  // The original view is gone when the reply arrives.
  unmount();
  resolve(null);
  assert.equal(await sent, null);
  assert.deepEqual(seen, ["send this"]);
  assert.deepEqual(drafts.get("first"), { text: "", sending: false });
  assert.equal(drafts.get("second").text, "keep this");
});

test("a failed send leaves the draft available for retry", async () => {
  const drafts = new ComposerDrafts();
  drafts.edit("thread", "try again");
  const error = await drafts.send("thread", async () => "not connected");
  assert.equal(error, "not connected");
  assert.deepEqual(drafts.get("thread"), { text: "try again", sending: false });
});

test("accepting a queued prompt preserves edits made before the reply", async () => {
  const drafts = new ComposerDrafts();
  drafts.edit("thread", "queue this");
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const queued = drafts.send("thread", (text) => {
    assert.equal(text, "queue this");
    return promise;
  });

  // Even retyping the original text starts a new draft.
  drafts.edit("thread", "");
  drafts.edit("thread", "queue this");
  resolve(null);
  await queued;
  assert.deepEqual(drafts.get("thread"), { text: "queue this", sending: false });
});
