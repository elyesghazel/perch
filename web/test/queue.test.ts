// node --test test/  (Node 22.6+ strips the types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { composerQueues, queueHead, sendNowLabel, steerQueued, steers, stepTo, stops } from "../src/queue.ts";

const q = [
  { id: 4, text: "a" },
  { id: 7, text: "b" },
  { id: 9, text: "c" },
];

test("the composer queues while a turn runs or prompts wait", () => {
  assert.equal(composerQueues({ busy: true }), true);
  assert.equal(composerQueues({ busy: false, queue: q }), true);
  assert.equal(composerQueues({ busy: false, queue: [] }), false);
  assert.equal(composerQueues({ busy: false }), false);
});

test("moving stops at both ends", () => {
  assert.equal(stepTo(q, 4, -1), null);
  assert.equal(stepTo(q, 4, 1), 1);
  assert.equal(stepTo(q, 9, 1), null);
  assert.equal(stepTo(q, 9, -1), 1);
  assert.equal(stepTo(q, 99, 1), null);
});

test("send now steers only a running turn of a provider that can", () => {
  assert.equal(sendNowLabel({ busy: false, provider: "claude" }).label, "Send now");
  assert.equal(sendNowLabel({ busy: true, provider: "codex" }).title, "Add it to the running turn now");
  assert.match(sendNowLabel({ busy: true, provider: "acp" }).title, /takes no message/);
  // A Codex pet takes nothing into a running turn: Send puts it next.
  const pet = { busy: true, provider: "codex", profile: { handle: "ada" } as never };
  assert.equal(sendNowLabel(pet).label, "Next");
  assert.match(sendNowLabel(pet).title, /once the turn ends/);
  assert.equal(sendNowLabel({ ...pet, busy: false }).label, "Send now");
  assert.equal(steers("claude"), true);
  assert.equal(steers("other"), false);
});

test("Stop shows while a Codex pet's thread opens, not only in a turn", () => {
  assert.equal(stops({ busy: true }), true);
  assert.equal(stops({ busy: false, starting: true }), true);
  assert.equal(stops({ busy: false }), false);
});

test("the steer key only adds to a running turn, never starts one (#122)", () => {
  const on = { busy: true, provider: "claude", queue: q };
  assert.deepEqual(steerQueued(on), { item: 4 });
  assert.deepEqual(steerQueued({ ...on, provider: "codex" }), { item: 4 });
  assert.ok("notice" in steerQueued({ ...on, busy: false }));
  assert.ok("notice" in steerQueued({ ...on, provider: "acp" }));
  assert.ok("notice" in steerQueued({ ...on, provider: "codex", profile: { handle: "ada" } as never }));
  assert.ok("notice" in steerQueued({ ...on, queue: [] }));
  assert.ok("notice" in steerQueued(undefined));
  assert.ok("notice" in steerQueued({ ...on, brief: { state: "writing" } as never }));
});

test("the queue says when its prompts go out, and why they wait", () => {
  const queue = [{ id: 1, text: "next" }];
  assert.equal(queueHead({ queue }), "1 queued, sent when this turn ends");
  assert.equal(queueHead({ queue: [...queue, ...queue] }), "2 queued, sent one per turn");
  assert.equal(queueHead({ queue, queue_held: true }), "Queue held after Stop: send one to go on");
  assert.equal(
    queueHead({ queue, queue_held: true, queue_held_restart: true }),
    "Queue held after a perch restart: send one to go on",
  );
});
