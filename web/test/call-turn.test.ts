// node --test test/  (Node 22.6+ strips the types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { JOIN_MS, SILENCE_MS, TurnJoiner, VoiceSegmenter, callTranscript, speechChunks, spokenText, voiceDecision } from "../src/call-turn.ts";
import type { AgentEvent } from "../src/protocol.ts";

const RATE = 16000;
const FRAME = 160; // 10 ms
const loud = () => Float32Array.from({ length: FRAME }, (_, i) => (i % 2 ? 0.3 : -0.3));
const quiet = () => new Float32Array(FRAME);

function feed(segmenter: VoiceSegmenter, frames: Float32Array[]) {
  const out: { at: number; began?: boolean; ended?: boolean; utterance?: Float32Array }[] = [];
  frames.forEach((frame, at) => {
    const result = segmenter.push(frame);
    if (result.began || result.ended) out.push({ at, ...result });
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

test("the segmenter marks every end, with or without speech", () => {
  const s = new VoiceSegmenter(RATE, 30);
  const click = feed(s, [...repeat(5, loud), ...repeat(70, quiet)]);
  assert.deepEqual(click.map((e) => [e.began ?? false, e.ended ?? false, !!e.utterance]), [[true, false, false], [false, true, false]]);
  const words = feed(s, [...repeat(30, loud), ...repeat(70, quiet)]);
  assert.deepEqual(words.map((e) => [e.began ?? false, e.ended ?? false, !!e.utterance]), [[true, false, false], [false, true, true]]);
});

/** A hand-driven clock: `advance` runs timers that come due. */
function fakeClock() {
  let now = 0;
  let next = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    set: (run: () => void, ms: number) => { timers.set(++next, { at: now + ms, run }); return next; },
    clear: (id: unknown) => { timers.delete(id as number); },
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now && timers.delete(id)) t.run();
      }
    },
    get armed() { return timers.size; },
  };
}
function joiner<T = string>() {
  const clock = fakeClock();
  const sent: [string, T | undefined][] = [];
  const j = new TurnJoiner<T>((text, tag) => sent.push([text, tag]), clock);
  return { j, clock, sent };
}

test("utterances split by a short pause become one prompt", () => {
  const { j, clock, sent } = joiner();
  j.began("card"); j.ended(true);
  clock.advance(400);
  j.began("card"); j.ended(true);
  clock.advance(1500);
  j.transcribed("Open the");
  clock.advance(1500);
  j.transcribed("settings page please");
  assert.deepEqual(sent, [], "nothing is sent while the pause window is open");
  clock.advance(0);
  assert.deepEqual(sent, [["Open the settings page please", "card"]], "the window had passed when the last part arrived");
});

test("the turn waits out the join window after the last utterance ends", () => {
  const { j, clock, sent } = joiner();
  j.began(undefined); j.ended(true);
  clock.advance(300);
  j.transcribed("Hello");
  clock.advance(JOIN_MS - 301);
  assert.deepEqual(sent, []);
  clock.advance(1);
  assert.deepEqual(sent, [["Hello", undefined]]);
});

test("speech during a pending transcription holds the turn", () => {
  const { j, clock, sent } = joiner();
  j.began(undefined); j.ended(true);
  clock.advance(1000);
  j.began(undefined);
  clock.advance(500);
  j.transcribed("first part");
  clock.advance(5000);
  assert.deepEqual(sent, [], "still speaking");
  j.ended(true);
  j.transcribed("second part");
  clock.advance(JOIN_MS);
  assert.deepEqual(sent, [["first part second part", undefined]]);
});

test("a pause longer than the window starts a new turn", () => {
  const { j, clock, sent } = joiner();
  j.began(undefined); j.ended(true); j.transcribed("one");
  clock.advance(JOIN_MS);
  j.began(undefined); j.ended(true); j.transcribed("two");
  clock.advance(JOIN_MS);
  assert.deepEqual(sent.map((s) => s[0]), ["one", "two"]);
});

test("a click or an empty transcript never sends and never blocks", () => {
  const { j, clock, sent } = joiner();
  j.began(undefined); j.ended(false);
  j.began(undefined); j.ended(true); j.transcribed("  ");
  clock.advance(JOIN_MS * 3);
  assert.deepEqual(sent, []);
  assert.equal(clock.armed, 0);
  j.began(undefined); j.ended(true); j.transcribed("hi");
  clock.advance(JOIN_MS);
  assert.deepEqual(sent, [["hi", undefined]]);
});

test("a joined turn answers a card only when every part could", () => {
  const { j, clock, sent } = joiner();
  // The first part began while a reply was playing: no card.
  j.began(undefined); j.ended(true);
  j.began("card"); j.ended(true);
  j.transcribed("yes"); j.transcribed("");
  clock.advance(JOIN_MS);
  assert.deepEqual(sent, [["yes", undefined]]);
  j.began("card"); j.ended(true); j.transcribed("yes");
  clock.advance(JOIN_MS);
  assert.deepEqual(sent.at(-1), ["yes", "card"], "a fresh turn starts with a fresh tag");
  j.began("card"); j.ended(true);
  j.began("other"); j.ended(true);
  j.transcribed("no"); j.transcribed("thanks");
  clock.advance(JOIN_MS);
  assert.deepEqual(sent.at(-1), ["no thanks", undefined]);
});

test("clear drops what was heard (mute, end)", () => {
  const { j, clock, sent } = joiner();
  j.began("card"); j.ended(true); j.transcribed("half a");
  j.clear();
  clock.advance(JOIN_MS * 2);
  assert.deepEqual(sent, []);
  j.began(undefined); j.ended(true); j.transcribed("fresh");
  clock.advance(JOIN_MS);
  assert.deepEqual(sent, [["fresh", undefined]]);
});

test("a reply is spoken in sentence chunks, in order", () => {
  const text = "Sure. I opened the settings page for you. It has three sections: Account, Dictation and Speech. Say which one you want.";
  const chunks = speechChunks(text);
  assert.deepEqual(chunks, [
    "Sure. I opened the settings page for you.",
    "It has three sections: Account, Dictation and Speech.",
    "Say which one you want.",
  ]);
  assert.equal(chunks.join(" "), text, "nothing is lost or reordered");
});

test("abbreviations, decimals and lower case keep a sentence whole", () => {
  assert.deepEqual(speechChunks("Use version 3.5, e.g. the one on the main branch. That fixes the crash for good."), [
    "Use version 3.5, e.g. the one on the main branch.",
    "That fixes the crash for good.",
  ]);
});

test("a short tail rides with the last chunk, a long sentence is cut", () => {
  assert.deepEqual(speechChunks("The build passed and all tests are green now. Done."), ["The build passed and all tests are green now. Done."]);
  assert.deepEqual(speechChunks(""), []);
  const long = Array.from({ length: 60 }, (_, i) => `item ${i}`).join(", ") + ".";
  const chunks = speechChunks(long);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.length <= 280));
  assert.equal(chunks.join(" "), long);
});
