import { SAMPLE_RATE, encodeWav } from "./dictation";
import { VoiceSegmenter, spokenText } from "./call-turn";

export async function listen(maxSeconds: number, signal: AbortSignal, began: () => void, utterance: (wav: ArrayBuffer) => void, lost: () => void) {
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
      if (result.utterance) utterance(encodeWav(result.utterance));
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

/** A playback owns its fetch, media element, object URL and fallback voice.
 * Aborting it also stops a fallback that is already speaking. */
export async function speak(markdown: string, daemon: boolean, signal: AbortSignal): Promise<boolean> {
  const text = spokenText(markdown);
  if (!text || signal.aborted) return true;
  if (daemon && new TextEncoder().encode(text).length <= 8192) {
    let url: string | undefined;
    let element: HTMLAudioElement | undefined;
    let stop: (() => void) | undefined;
    try {
      const response = await fetch("/speak", {method:"POST", body:text, signal, cache:"no-store"});
      if (!response.ok) throw new Error("Speech unavailable");
      url = URL.createObjectURL(await response.blob());
      if (signal.aborted) return true;
      element = new Audio(url);
      await new Promise<void>((resolve, reject) => {
        stop = resolve;
        signal.addEventListener("abort", stop, {once:true});
        element!.onended = () => resolve();
        element!.onerror = reject;
        element!.play().catch(reject);
      });
      return true;
    } catch { /* The browser voice can still speak this reply. */ }
    finally {
      if (stop) signal.removeEventListener("abort",stop);
      element?.pause();
      if (url) URL.revokeObjectURL(url);
    }
  }
  if (signal.aborted) return true;
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return false;
  return new Promise(resolve => {
    const voice = new SpeechSynthesisUtterance(text);
    const finish = (ok: boolean) => {
      signal.removeEventListener("abort", cancel);
      resolve(ok);
    };
    const cancel = () => { window.speechSynthesis.cancel(); finish(true); };
    signal.addEventListener("abort", cancel, {once:true});
    voice.onend = () => finish(true);
    voice.onerror = () => finish(false);
    window.speechSynthesis.speak(voice);
  });
}

