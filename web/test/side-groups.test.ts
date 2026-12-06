import assert from "node:assert/strict";
import { test } from "node:test";
import { CHATS_KEY } from "../src/chats.ts";
import { groupOf, readClosed, toggleGroup } from "../src/side-groups.ts";

test("closed groups are read back, and nonsense means all open", () => {
  assert.deepEqual(readClosed('["watchers","chats","nope",3]'), ["chats", "watchers"]);
  for (const raw of [null, "", "{", '"chats"', "{}", "null"]) assert.deepEqual(readClosed(raw), []);
});

test("toggling closes and opens one group", () => {
  assert.deepEqual(toggleGroup([], "rooms"), ["rooms"]);
  assert.deepEqual(toggleGroup(["rooms", "other"], "rooms"), ["other"]);
});

test("no-folder chats and folders outside a repository are listed apart", () => {
  assert.equal(groupOf({ key: "/src/perch" }), "workspaces");
  assert.equal(groupOf({ key: "" }), "other");
  assert.equal(groupOf({ key: CHATS_KEY }), "chats");
});
