// node --test test/  (Node 22.6+ strips the types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { SILENCE_MS, VoiceSegmenter, callTranscript, spokenText, voiceDecision } from "../src/call-turn.ts";
import type { AgentEvent } from "../src/protocol.ts";

const RATE = 16000;
const FRAME = 160; // 10 ms
const loud = () => Float32Array.from({ length: FRAME }, (_, i) => (i % 2 ? 0.3 : -0.3));
const quiet = () => new Float32Array(FRAME);

function feed(segmenter: VoiceSegmenter, frames: Float32Array[]) {
  const out: { at: number; began?: boolean; utterance?: Float32Array }[] = [];
  frames.forEach((frame, at) => {
    const result = segmenter.push(frame);
    if (result.began || result.utterance) out.push({ at, ...result });
  });
  return out;
}
const repeat = (n: number, f: () => Float32Array) => Array.from({ length: n }, f);

test("an utterance ends after the silence constant, not before", () => {
  assert.equal(SILENCE_MS, 700);
  const s = new VoiceSegmenter(RATE, 30);
  const silenceFrames = SILENCE_MS / 10;
  const events = feed(s, [...repeat(5, quiet), ...repeat(50, loud), ...repeat(silenceFrames - 1, quiet)]);
  assert.equal(events.length, 1);
  assert.equal(events[0].began, true);
  assert.equal(events[0].utterance, undefined);
  const end = s.push(quiet());
  assert.ok(end.utterance, "the 700th ms of silence ends it");
  // Two frames of lead-in, the speech and the silence that ended it.
  assert.equal(end.utterance.length, FRAME * (2 + 50 + silenceFrames));
});

test("a short pause inside a sentence keeps one utterance", () => {
  const s = new VoiceSegmenter(RATE, 30);
  const events = feed(s, [...repeat(30, loud), ...repeat(40, quiet), ...repeat(30, loud), ...repeat(70, quiet)]);
  assert.deepEqual(events.map((e) => [e.began ?? false, !!e.utterance]), [[true, false], [false, true]]);
});

test("a click is not an utterance, and silence alone never starts one", () => {
  const s = new VoiceSegmenter(RATE, 30);
  const events = feed(s, [...repeat(200, quiet), ...repeat(5, loud), ...repeat(70, quiet)]);
  assert.equal(events.filter((e) => e.utterance).length, 0);
  assert.deepEqual(feed(s, repeat(300, quiet)), []);
});

test("an utterance never grows past the dictation limit", () => {
  const s = new VoiceSegmenter(RATE, 1);
  const events = feed(s, repeat(150, loud)).filter((e) => e.utterance);
  assert.equal(events[0].utterance!.length, RATE);
  assert.equal(events[0].at, 99);
});

test("reset drops a half heard utterance (mute)", () => {
  const s = new VoiceSegmenter(RATE, 30);
  feed(s, repeat(40, loud));
  s.reset();
  assert.equal(feed(s, repeat(80, quiet)).filter((e) => e.utterance).length, 0);
});

test("a reply is spoken as plain text", () => {
  assert.equal(spokenText("## Done\n\n**Both** tests _passed_ in `server::queue`."), "Done Both tests passed in server::queue.");
  assert.equal(spokenText("- one\n- two\n1. three"), "one two three");
  assert.equal(spokenText("See [the PR](https://example.com/pr/1) or https://example.com/x"), "See the PR or a link");
  assert.equal(spokenText("Run this:\n```sh\ncargo test\nnpm test\n```\nthen tell me."), "Run this: (code) then tell me.");
  assert.equal(spokenText("Fixed src/server/home.rs and ~/notes/today.md, see /var/log/x/"), "Fixed home.rs and today.md, see x");
  assert.equal(spokenText("Want yes/no or either/or?"), "Want yes/no or either/or?");
  assert.equal(spokenText("| a | b |\n|---|---|\n| 1 | 2 |"), "a, b, 1, 2");
  assert.equal(spokenText("```\nonly code"), "(code)");
});

test("only a whole short answer decides a prompt", () => {
  for (const words of ["yes", "Yes", " ALLOW ", "ja", "Ja"]) assert.equal(voiceDecision(words), "allow", words);
  for (const words of ["no", "No", "deny", "nein", "NEIN"]) assert.equal(voiceDecision(words), "deny", words);
  for (const words of ["yes.", "Yes, but wait", "no idea", "yeah", "allow it", "I said yes", "nö", "", "nein!"]) {
    assert.equal(voiceDecision(words), null, words);
  }
});

const ev = (id: number, kind: string, extra: Record<string, unknown> = {}) => ({ id, kind, ...extra }) as unknown as AgentEvent;

test("only the turns this call sent are captioned and spoken", () => {
  const events = [
    ev(1, "user", { text: "from the keyboard" }),
    ev(2, "text", { text: "typed reply" }),
    ev(3, "turn_end"),
    ev(4, "user", { text: "What broke?" }),
    ev(5, "text", { text: "Checking." }),
    ev(6, "tool_use", { name: "list" }),
    ev(7, "home_action", { action: "started", pane: 9, agent: "a1", title: "Fix queue tests", folder: "app" }),
    ev(71, "home_action", { action: "answered", allow: false, title: "Bash", thread: "Review" }),
    ev(8, "text", { text: "Started a fix." }),
    ev(9, "turn_end"),
    ev(10, "user", { text: "another device" }),
    ev(11, "text", { text: "not ours" }),
    ev(12, "turn_end"),
    ev(13, "room_user", { text: "a wake" }),
    ev(14, "text", { text: "not ours either" }),
    ev(15, "turn_end"),
  ];
  const { lines, replies } = callTranscript(events, new Set([4]));
  assert.deepEqual(lines.map((l) => [l.id, l.who, l.text]), [
    [4, "You", "What broke?"],
    [5, "Home", "Checking."],
    [7, "Action", "Started"],
    [71, "Action", "Denied"],
    [8, "Home", "Started a fix."],
  ]);
  assert.deepEqual([lines[2].title, lines[2].where], ["Fix queue tests", "app"]);
  assert.deepEqual([lines[3].title, lines[3].where, lines[3].started], ["Bash", "Review", undefined]);
  assert.deepEqual(lines[2].started, { pane: 9, agent: "a1" });
  // The final reply only: what came after the last tool call.
  assert.deepEqual(replies, [{ id: 9, text: "Started a fix." }]);
  // A wake that reuses an id the call knows is still not the call's turn.
  assert.deepEqual(callTranscript(events, new Set([13])).lines, []);
});

test("an unfinished turn is captioned but not spoken yet", () => {
  const { lines, replies } = callTranscript([ev(1, "user", { text: "hi" }), ev(2, "text", { text: "Hello" })], new Set([1]));
  assert.equal(lines.length, 2);
  assert.deepEqual(replies, []);
});
