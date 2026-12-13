// A pet as it is drawn: its bird on a canvas, one grid pixel to a whole
// number of device pixels, or its own picture with its state as a badge. All
// birds on screen step on one shared timer; with reduced motion each shows one
// still frame.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { birdFrame, type BirdKind, FRAME_H, FRAME_W, type Frame, moodSteps, type PetMood } from "./birds";
import { MOOD_LABEL } from "./pets";

const STEP_MS = 260;

let tick = 0;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

const ticker = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    if (!timer) {
      timer = setInterval(() => {
        tick++;
        listeners.forEach((l) => l());
      }, STEP_MS);
    }
    return () => {
      listeners.delete(listener);
      if (!listeners.size && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  },
  get: () => tick,
};

const still = {
  query: typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null,
  subscribe(listener: () => void) {
    still.query?.addEventListener("change", listener);
    return () => still.query?.removeEventListener("change", listener);
  },
  get: () => !!still.query?.matches,
};

const frames = new Map<string, Frame>();
function frameOf(kind: BirdKind, mood: PetMood, step: number, calm: boolean): Frame {
  const key = `${kind}:${mood}:${calm ? "s" : step}`;
  let frame = frames.get(key);
  if (!frame) frames.set(key, (frame = birdFrame(kind, mood, step, calm)));
  return frame;
}

/** Where a pet's own picture comes from: set once by the app. */
let pictureSource: ((handle: string) => Promise<string | null>) | null = null;
const pictures = new Map<string, Promise<string | null>>();

export function setPictureSource(source: (handle: string) => Promise<string | null>) {
  pictureSource = source;
  pictures.clear();
}

/** The picture of `handle` as a data URL, fetched once per `tag`. */
function pictureOf(handle: string, tag: string): Promise<string | null> {
  const key = `${handle}:${tag}`;
  let found = pictures.get(key);
  if (!found) {
    found = pictureSource ? pictureSource(handle).catch(() => null) : Promise.resolve(null);
    pictures.set(key, found);
  }
  return found;
}

export interface PetSpriteProps {
  bird: BirdKind;
  mood?: PetMood;
  /** CSS pixels per grid pixel: a whole number. */
  scale?: 1 | 2 | 3 | 4 | 5 | 6;
  /** Its own picture's tag and handle; drawn instead of the bird once loaded. */
  picture?: { handle: string; tag: string } | null;
  /** Read out as "<label>, <state>"; without one the sprite is decoration. */
  label?: string;
  /** One standing frame, whatever the motion setting: a pet in the chat. */
  still?: boolean;
  /** Leave the state badge off a picture: a pet in a list, not in a thread. */
  plain?: boolean;
  className?: string;
}

export function PetSprite({ bird, mood = "sleep", scale = 2, picture, label, still: fixed, plain, className }: PetSpriteProps) {
  const [src, setSrc] = useState<string | null>(null);
  const handle = picture?.handle;
  const tag = picture?.tag;
  useEffect(() => {
    setSrc(null);
    if (!handle || !tag) return;
    let live = true;
    void pictureOf(handle, tag).then((url) => live && setSrc(url));
    return () => {
      live = false;
    };
  }, [handle, tag]);
  const a11y = label ? { role: "img", "aria-label": `${label}, ${MOOD_LABEL[mood]}` } : { "aria-hidden": true as const };
  const side = FRAME_H * scale;
  if (src) {
    return (
      <span className={`pet-pic ${className ?? ""}`} data-mood={mood} style={{ width: side, height: side }} {...a11y}>
        <img src={src} alt="" draggable={false} />
        {!plain && <span className={`pet-badge ${mood}`}>{BADGE[mood]}</span>}
      </span>
    );
  }
  return <BirdCanvas bird={bird} mood={mood} scale={scale} fixed={!!fixed} className={className} a11y={a11y} />;
}

const BADGE: Record<PetMood, string> = { sleep: "z", work: "...", need: "!", hot: "~" };

function BirdCanvas({
  bird,
  mood,
  scale,
  fixed,
  className,
  a11y,
}: {
  bird: BirdKind;
  mood: PetMood;
  scale: number;
  fixed: boolean;
  className?: string;
  a11y: object;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const calm = useSyncExternalStore(still.subscribe, still.get, () => true) || fixed;
  const step = useSyncExternalStore(calm ? noop : ticker.subscribe, ticker.get, () => 0);
  const ratio = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  // Whole device pixels per grid pixel, so every pixel stays crisp.
  const dev = Math.max(1, Math.round(scale * ratio));
  const frame = frameOf(bird, mood, step % moodSteps(mood), calm);
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    frame.forEach((row, y) =>
      row.forEach((colour, x) => {
        if (!colour) return;
        ctx.fillStyle = colour;
        ctx.fillRect(x * dev, y * dev, dev, dev);
      }),
    );
  }, [frame, dev]);
  return (
    <canvas
      ref={canvas}
      className={`pet-bird ${className ?? ""}`}
      data-bird={bird}
      data-mood={mood}
      width={FRAME_W * dev}
      height={FRAME_H * dev}
      style={{ width: (FRAME_W * dev) / ratio, height: (FRAME_H * dev) / ratio }}
      {...a11y}
    />
  );
}

function noop() {
  return () => {};
}
