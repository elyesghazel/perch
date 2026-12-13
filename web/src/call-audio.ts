import { SAMPLE_RATE, encodeWav } from "./dictation";
import { VoiceSegmenter, spokenText } from "./call-turn";

/** `ended` follows every `began`; `wav` is missing when the sound was too
 * short to be speech. */
export async function listen(maxSeconds: number, signal: AbortSignal, began: () => void, ended: (wav?: ArrayBuffer) => void, lost: () => void) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const tracks = stream.getTracks();
  let context: AudioContext | undefined;
  const close = () => {
    tracks.forEach(t => t.stop());
    if (context && context.state !== "closed") void context.close().catch(() => {});
  };
  if (signal.aborted) { close(); throw new Error("Call ended"); }
  signal.addEventListener("abort", close, {once: true});
  try {
    context = new AudioContext({ sampleRate: SAMPLE_RATE });
    const segmenter = new VoiceSegmenter(context.sampleRate, maxSeconds);
    const input = context.createMediaStreamSource(stream);
    // One mono input and a silent output. The sample buffer, unlike analyser
    // snapshots, includes every sample between successive callbacks.
    const node = context.createScriptProcessor(1024, 1, 1);
    let muted = false;
    node.onaudioprocess = e => {
      if (muted || signal.aborted) return;
      const result = segmenter.push(e.inputBuffer.getChannelData(0));
      if (result.began) began();
      if (result.ended) ended(result.utterance && encodeWav(result.utterance));
    };
    input.connect(node);
    node.connect(context.destination);
    tracks.forEach(t => t.addEventListener("ended", () => { if (!signal.aborted) lost(); }, { once: true }));
    await context.resume();
    return (value: boolean) => {
      muted = value;
      segmenter.reset();
      tracks.forEach(t => { t.enabled = !value; });
    };
  } catch (e) { close(); throw e; }
}

/** Speech output for one call. iOS lets media start only from a user gesture,
 * and a reply arrives seconds after the tap, so the call primes one element
 * (and the browser voice) inside the tap and reuses it for every reply. */
export interface Voice {
  element?: HTMLAudioElement;
}

/** Call this synchronously inside the click that starts the call (no await
 * before it), and again from any later tap that should re-allow audio. */
export function unlockVoice(voice: Voice = {}): Voice {
  try {
    const element = voice.element ?? new Audio();
    element.setAttribute("playsinline", "");
    element.preload = "auto";
    const url = URL.createObjectURL(new Blob([encodeWav(new Float32Array(SAMPLE_RATE / 20))], {type: "audio/wav"}));
    element.src = url;
    void element.play().catch(() => {}).finally(() => URL.revokeObjectURL(url));
    voice.element = element;
  } catch { /* No media element: the browser voice is the fallback. */ }
  try {
    if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
      const silent = new SpeechSynthesisUtterance(" ");
      silent.volume = 0;
      window.speechSynthesis.speak(silent);
    }
  } catch { /* Captions still show the reply. */ }
  return voice;
}

/** "blocked": the browser refused to start audio outside a tap. */
export type Spoken = "ok" | "blocked" | "failed";

const blocked = (e: unknown) => e instanceof DOMException && e.name === "NotAllowedError";

/** Play one clip on the call's element; aborting stops it at once. */
function play(element: HTMLAudioElement, url: string, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const done = (error?: unknown) => {
      signal.removeEventListener("abort", stop);
      element.onended = element.onerror = null;
      if (error === undefined) resolve(); else reject(error);
    };
    const stop = () => { element.pause(); done(); };
    if (signal.aborted) { resolve(); return; }
    signal.addEventListener("abort", stop, {once: true});
    element.onended = () => done();
    element.onerror = () => done(new Error("Audio could not play"));
    element.src = url;
    element.play().catch(done);
  });
}

/** The browser voice. iOS drops an utterance that is not allowed to start
 * without firing any event, so one that never starts counts as failed. */
function browserVoice(text: string, signal: AbortSignal): Promise<Spoken> {
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return Promise.resolve("failed");
  return new Promise(resolve => {
    const voice = new SpeechSynthesisUtterance(text);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: Spoken) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      voice.onstart = voice.onend = voice.onerror = null;
      resolve(result);
    };
    const cancel = () => { window.speechSynthesis.cancel(); finish("ok"); };
    signal.addEventListener("abort", cancel, {once: true});
    voice.onstart = () => clearTimeout(timer);
    voice.onend = () => finish("ok");
    voice.onerror = e => finish(e.error === "not-allowed" ? "blocked" : "failed");
    timer = setTimeout(() => { window.speechSynthesis.cancel(); finish("failed"); }, 5000);
    window.speechSynthesis.speak(voice);
  });
}

/** A playback owns its fetch and object URL; the element belongs to the call.
 * Aborting it also stops a fallback that is already speaking. */
export async function speak(markdown: string, daemon: boolean, signal: AbortSignal, voice: Voice = {}): Promise<Spoken> {
  const text = spokenText(markdown);
  if (!text || signal.aborted) return "ok";
  if (daemon && new TextEncoder().encode(text).length <= 8192) {
    let url: string | undefined;
    try {
      const response = await fetch("/speak", {method:"POST", body:text, signal, cache:"no-store"});
      if (!response.ok) throw new Error("Speech unavailable");
      url = URL.createObjectURL(await response.blob());
      if (signal.aborted) return "ok";
      await play(voice.element ?? new Audio(), url, signal);
      return "ok";
    } catch (e) {
      if (signal.aborted) return "ok";
      // A refused start would refuse the browser voice too.
      if (blocked(e)) return "blocked";
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }
  if (signal.aborted) return "ok";
  return browserVoice(text, signal);
}
