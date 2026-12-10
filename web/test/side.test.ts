// node --test test/  (Node 22.6+ strips the types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { SIDE_COMMAND, draftWithAnswer, parseSide, withSideCommand } from "../src/side.ts";

test("/side alone opens an empty side chat, with a question it asks it", () => {
  assert.deepEqual(parseSide("/side"), { question: "" });
  assert.deepEqual(parseSide("  /side  "), { question: "" });
  assert.deepEqual(parseSide("/side what file are you editing?"), { question: "what file are you editing?" });
  assert.deepEqual(parseSide("/side one\ntwo"), { question: "one\ntwo" });
});

test("other messages and other commands are not side chats", () => {
  assert.equal(parseSide("/sidebar"), null);
  assert.equal(parseSide("/sides now"), null);
  assert.equal(parseSide("tell me /side"), null);
  assert.equal(parseSide(""), null);
});

test("/side is listed once next to the agent's commands", () => {
  const agent = [{ name: "compact", description: "", hint: "" }];
  assert.deepEqual(withSideCommand(agent), [...agent, SIDE_COMMAND]);
  assert.deepEqual(withSideCommand(null), [SIDE_COMMAND]);
  const own = [{ name: "side", description: "the agent's own", hint: "" }];
  assert.deepEqual(withSideCommand(own), own);
});

test("an answer goes into the draft as a quote under what is typed", () => {
  assert.equal(draftWithAnswer("", "It is src/a.rs.\n\nLine 40."), "From a side chat:\n> It is src/a.rs.\n>\n> Line 40.\n");
  assert.equal(draftWithAnswer("fix it  \n", "yes"), "fix it\n\nFrom a side chat:\n> yes\n");
});
