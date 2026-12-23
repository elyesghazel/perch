import assert from "node:assert/strict";
import { test } from "node:test";
import { agentSuggestions, brokenOf, complete, mentionAt, mentionedHandles, pointAt, profilesOf, routeMessage, runningAgents, suggestions, without } from "../src/mentions.ts";

const profiles = [
  { handle: "ada", name: "Ada" },
  { handle: "bob", name: "Robert" },
  { handle: "rev", name: "Reviewer" },
];

test("known names at the start of a line address those profiles", () => {
  assert.deepEqual(mentionedHandles("@ada look\n  @rev: go\n@ada again\n@bob", profiles), ["ada", "rev", "bob"]);
  assert.deepEqual(mentionedHandles("@bob, and you", profiles), ["bob"]);
});

test("a name further into a line leaves the message for the thread", () => {
  assert.deepEqual(mentionedHandles("don't ask @ada yet, (@bob) and @rev: go", profiles), []);
  assert.deepEqual(mentionedHandles("log:\nERROR @bob? failed", profiles), []);
});

test("addresses, packages and unknown names are text", () => {
  assert.deepEqual(mentionedHandles("mail x@ada.dev, add @ada/ui, ask @eve and @Bob and @bobby", profiles), []);
});

test("the name being typed is found at the caret and completed", () => {
  assert.deepEqual(mentionAt("hi @a", 5), { start: 3, query: "a" });
  assert.deepEqual(mentionAt("@", 1), { start: 0, query: "" });
  assert.equal(mentionAt("x@a", 3), null);
  assert.equal(mentionAt("@a done", 7), null);
  assert.deepEqual(complete("hi @a there", 3, 5, "ada"), { text: "hi @ada there", caret: 8 });
});

test("suggestions match handles first, then names", () => {
  assert.deepEqual(suggestions(profiles, "r").map((p) => p.handle), ["rev", "bob"]);
});

test("a reply that is not a profile list gives nothing", () => {
  assert.deepEqual(profilesOf({ profiles: [{ handle: 1 }, { handle: "a", name: "A" }] }), [
    { handle: "a", name: "A", avatar: null, role: null, bird: null, picture: null, provider: null },
  ]);
  assert.deepEqual(profilesOf(null), []);
});

test("other running agents are offered, never profile sessions or put-aside threads", () => {
  const pane = (id: number, agent: object | null, more = {}) => ({
    id,
    title: `t${id}`,
    name: null,
    exited: null,
    agent: agent && { running: true, ...agent },
    ...more,
  });
  const found = runningAgents(
    [
      pane(1, {}),
      pane(2, {}, { name: "Docs" }),
      pane(3, { profile: { handle: "ada" } }),
      pane(4, { settled: true }),
      pane(5, { archived: true }),
      pane(6, { running: false }),
      pane(7, null),
      pane(8, {}, { exited: 0 }),
    ],
    1,
  );
  assert.deepEqual(found, [{ pane: 2, title: "Docs", mood: "sleep" }]);
  assert.equal(agentSuggestions(found, "do").length, 1);
  assert.equal(agentSuggestions(found, "2").length, 1);
  assert.equal(agentSuggestions(found, "x").length, 0);
});

test("pointing at an agent puts only its pane number into the text", () => {
  assert.deepEqual(pointAt("ask @do about it", 4, 7, 2), { text: "ask perch pane 2 about it", caret: 17 });
  assert.deepEqual(without("hi @ne", 3, 6), { text: "hi ", caret: 3 });
});

test("a typed @handle of a pet goes to the pet, not the thread's agent", () => {
  const known = { profiles: [...profiles, { handle: "tester", name: "Tock" }], broken: [] };
  assert.deepEqual(routeMessage("@tester run npm test", known), { to: "room", handles: ["tester"] });
  assert.deepEqual(routeMessage("please run npm test", known), { to: "thread" });
  assert.deepEqual(routeMessage("@nobody run npm test", known), { to: "thread" });
});

test("a pet whose file the daemon refuses is named, not handed to the thread's agent", () => {
  const reply = { profiles: [], broken: [{ handle: "tester", error: "profile @tester must be mode 0600" }, { handle: 3 }] };
  const known = { profiles: profilesOf(reply), broken: brokenOf(reply) };
  assert.deepEqual(known.broken, [{ handle: "tester", error: "profile @tester must be mode 0600" }]);
  assert.deepEqual(routeMessage("@tester run npm test", known), {
    to: "refused",
    error: "@tester can't be asked: profile @tester must be mode 0600",
  });
  // A loadable pet named with it still goes out.
  const both = { profiles: [{ handle: "ada", name: "Ada" }], broken: known.broken };
  assert.deepEqual(routeMessage("@ada look\n@tester run", both), { to: "room", handles: ["ada"] });
});
