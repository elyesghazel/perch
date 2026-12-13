import type { AgentEvent } from "./protocol.ts";

/** One short, whole utterance. Additional words or punctuation are speech. */
export function voiceDecision(text: string): "allow" | "deny" | null {
  switch (text.trim().toLowerCase()) {
    case "yes": case "allow": case "ja": return "allow";
    case "no": case "deny": case "nein": return "deny";
    default: return null;
  }
}

/** Home's reply as something worth hearing: no markdown, code blocks and
 * links named rather than read out, paths shortened to their file name. */
export function spokenText(markdown: string): string {
  return markdown
    .replace(/(?:\x60{3}|~{3})[^\n]*\n[\s\S]*?(?:\n(?:\x60{3}|~{3})[^\n]*|$)/g, " (code) ")
    .replace(/<[^>\n]+>/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "a link")
    .replace(PATH, (path) => path.replace(/\/+$/, "").split("/").pop() || "a folder")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-*:?\s*$/gm, "")
    .replace(/\s*\|\s*/g, ", ")
    .replace(/[*_\x60~]+/g, "")
    .replace(/(?:,\s*){2,}/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/^[,\s]+|[,\s]+$/g, "");
}
/** Spoken text in playback order, cut at sentence ends so the first clip
 * is short and plays while the next ones are made. Tiny sentences ride with
 * the next one; an overlong one is cut at a comma or space. */
export function speechChunks(text: string, min = 40, max = 280): string[] {
  // A sentence ends at . ! or ? before a capital or a digit: "e.g. this" and "3.5" stay whole.
  const sentences = text.split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}"'(])/u);
  const chunks: string[] = [];
  let current = "";
  const push = (piece: string) => {
    current = current ? current + " " + piece : piece;
    if (current.length >= min) { chunks.push(current); current = ""; }
  };
  for (let sentence of sentences.map(x => x.trim()).filter(Boolean)) {
    while (sentence.length > max) {
      const head = sentence.slice(0, max);
      const cut = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "));
      const at = cut > max / 2 ? cut + 1 : head.lastIndexOf(" ") > max / 2 ? head.lastIndexOf(" ") : max;
      if (current) { chunks.push(current); current = ""; }
      chunks.push(sentence.slice(0, at).trim());
      sentence = sentence.slice(at).trim();
    }
    if (sentence) push(sentence);
  }
  if (current) {
    if (chunks.length && current.length < min / 2) chunks[chunks.length - 1] += " " + current;
    else chunks.push(current);
  }
  return chunks;
}

/** Absolute, home or relative paths, and nested ones with an extension. A
 * single slash between words ("yes/no") stays. */
const PATH = /(?<![\w/])(?:(?:~|\.{1,2})?\/[\w.@+-]+(?:\/[\w.@+-]+)*\/?|[\w.@+-]+(?:\/[\w.@+-]+)+\.\w+|[\w.@+-]+(?:\/[\w.@+-]+){2,})/g;

export const SILENCE_MS = 700;
const MIN_VOICE_MS = 100;
const RMS_FLOOR = 0.015;

/** Buffers only one utterance and a short lead-in. Duration follows the
 * sample clock even when the browser's main thread is briefly busy. */
export class VoiceSegmenter {
  private frames: Float32Array[] = [];
  private lead: Float32Array[] = [];
  private count = 0;
  private quiet = 0;
  private voiced = 0;
  constructor(rate: number, maxSeconds: number) {
    this.rate = rate;
    this.limit = Math.floor(maxSeconds * rate);
  }
  private readonly rate: number;
  private readonly limit: number;
  reset() {
    this.frames = [];
    this.lead = [];
    this.count = this.quiet = this.voiced = 0;
  }
  /** `ended` marks the end of a voiced stretch; `utterance` is set when it
   * was long enough to transcribe. */
  push(frame: Float32Array): { began?: boolean; ended?: boolean; utterance?: Float32Array } {
    let energy = 0;
    for (const sample of frame) energy += sample * sample;
    const loud = energy > frame.length * RMS_FLOOR ** 2;
    if (!this.frames.length && !loud) {
      this.lead = [...this.lead.slice(-1), frame.slice()];
      return {};
    }
    const began = this.frames.length === 0;
    if (began) {
      this.frames = this.lead;
      this.count = this.frames.reduce((n, f) => n + f.length, 0);
    }
    const next = frame.slice(0, this.limit - this.count);
    this.frames.push(next);
    this.count += next.length;
    this.quiet = loud ? 0 : this.quiet + next.length;
    if (loud) this.voiced += next.length;
    if (this.quiet * 1000 < SILENCE_MS * this.rate && this.count < this.limit) return { began };
    let utterance: Float32Array | undefined;
    if (this.voiced * 1000 >= MIN_VOICE_MS * this.rate) {
      utterance = new Float32Array(this.count);
      let offset = 0;
      for (const f of this.frames) { utterance.set(f, offset); offset += f.length; }
    }
    this.reset();
    return { began, ended: true, utterance };
  }
}

export const JOIN_MS = 1200;

interface Timer {
  now(): number;
  set(run: () => void, ms: number): unknown;
  clear(id: unknown): void;
}
const realTimer: Timer = {now: () => Date.now(), set: (run, ms) => setTimeout(run, ms), clear: id => clearTimeout(id as ReturnType<typeof setTimeout>)};

/** One spoken turn = one prompt. Utterances split by a short pause, or heard
 * while an earlier one is still being transcribed, are joined in order and
 * sent once the speaker has been quiet for JOIN_MS and nothing is pending.
 *
 * Each utterance carries a tag (the permission card it may answer); the turn
 * keeps it only when every utterance agreed, so one heard during playback
 * (tag undefined) can never let the joined turn answer a card. */
export class TurnJoiner<Tag> {
  private parts: string[] = [];
  private tag: { value: Tag | undefined } | null = null;
  private pending = 0;
  private voiced = false;
  private lastEnd = 0;
  private timer: unknown;
  private readonly send: (text: string, tag: Tag | undefined) => void;
  private readonly clock: Timer;
  constructor(send: (text: string, tag: Tag | undefined) => void, clock: Timer = realTimer) {
    this.send = send;
    this.clock = clock;
  }
  /** The speaker started an utterance. */
  began(tag: Tag | undefined) {
    this.voiced = true;
    this.stop();
    this.tag = this.tag === null || this.tag.value === tag ? {value: tag} : {value: undefined};
  }
  /** An utterance ended; `heard` when it was queued for transcription. */
  ended(heard: boolean) {
    this.voiced = false;
    this.lastEnd = this.clock.now();
    if (heard) this.pending++;
    this.arm();
  }
  /** A queued utterance came back; empty or failed ones pass "". */
  transcribed(text: string) {
    this.pending = Math.max(0, this.pending - 1);
    const words = text.trim();
    if (words) this.parts.push(words);
    this.arm();
  }
  /** Drop everything heard so far (mute, end of call). */
  clear() {
    this.stop();
    this.parts = [];
    this.tag = null;
    this.pending = 0;
    this.voiced = false;
  }
  private stop() {
    if (this.timer !== undefined) this.clock.clear(this.timer);
    this.timer = undefined;
  }
  private arm() {
    this.stop();
    if (this.voiced || this.pending) return;
    if (!this.parts.length) { this.tag = null; return; }
    this.timer = this.clock.set(() => this.flush(), Math.max(0, this.lastEnd + JOIN_MS - this.clock.now()));
  }
  private flush() {
    this.timer = undefined;
    if (this.voiced || this.pending || !this.parts.length) return;
    const text = this.parts.join(" ");
    const tag = this.tag?.value;
    this.parts = [];
    this.tag = null;
    this.send(text, tag);
  }
}

export interface CallLine {
  id: number;
  who: "You" | "Home" | "Action";
  /** What was said, or for an action its verb ("Started"). */
  text: string;
  /** An action's object: the thread or tool it acted on. */
  title?: string;
  /** Where it acted: a folder, or the thread a request came from. */
  where?: string;
  started?: { pane: number; agent: string };
}

/** Keep just the turns this call actually submitted. An intervening prompt
 * (including a wake or another device) ends the current selection. */
export function callTranscript(events: readonly AgentEvent[], turns: ReadonlySet<number>) {
  const lines: CallLine[] = [];
  const replies: { id: number; text: string }[] = [];
  let active = false;
  let final = "";
  for (const event of events) {
    if (event.kind === "user" || event.kind === "room_user") {
      active = turns.has(event.id) && event.kind === "user";
      final = "";
    }
    if (!active) continue;
    if ((event.kind === "user" || event.kind === "text") && typeof event.text === "string") {
      lines.push({ id: event.id, who: event.kind === "user" ? "You" : "Home", text: event.text });
      if (event.kind === "text") final = final ? final + "\n" + event.text : event.text;
    } else if (event.kind === "home_action") {
      const title = String(event.title);
      if (event.action === "started" && typeof event.agent === "string" && typeof event.pane === "number") {
        const where = typeof event.folder === "string" ? event.folder : undefined;
        lines.push({ id: event.id, who: "Action", text: "Started", title, where, started: { pane: event.pane, agent: event.agent } });
      } else if (event.action === "answered") {
        const where = typeof event.thread === "string" ? event.thread : undefined;
        lines.push({ id: event.id, who: "Action", text: event.allow === false ? "Denied" : "Allowed", title, where });
      }
      final = "";
    } else if (event.kind === "tool_use") final = "";
    else if (event.kind === "turn_end") {
      if (final) replies.push({id: event.id, text: final});
      active = false;
    }
  }
  return {lines, replies};
}

