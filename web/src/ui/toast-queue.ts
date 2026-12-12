// The toasts on screen and their timers (#107), without React, so tests can
// drive them with a fake clock. toast.tsx draws them.

/** ok: something worked. bad: it failed. work: still running. info: a
 *  neutral word about what just happened. */
export type ToastTone = "ok" | "bad" | "work" | "info";

export interface ToastAction {
  label: string;
  run(): unknown;
  /** The one action the toast is about: drawn solid. */
  primary?: boolean;
  /** A quiet, text-only action, such as Undo. */
  quiet?: boolean;
}

export interface ToastInput<Body = unknown> {
  /** Showing a toast with an id that is on screen replaces it. */
  id?: string;
  tone: ToastTone;
  title: string;
  body?: Body;
  actions?: ToastAction[];
  /** The raw text behind what went wrong, behind "Details". */
  details?: string;
  /** How long it stays, in ms; null stays until closed. Defaults by tone. */
  duration?: number | null;
}

export interface ToastItem<Body = unknown> {
  id: string;
  tone: ToastTone;
  title: string;
  body?: Body;
  actions: ToastAction[];
  details?: string;
  /** null: no timeout. */
  duration: number | null;
  /** The time it has left, in ms, as of the last start or pause. */
  left: number | null;
  paused: boolean;
  /** Counts up whenever its content or countdown starts over, so the ring
   *  can be drawn afresh. */
  version: number;
}

export interface ToastClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const OK_MS = 4000;
export const ERROR_MS = 6000;
export const MAX_VISIBLE = 3;

/** Success and notes leave after 4 s, errors after 6 s. An error with a way
 *  out stays until it is used or closed, and work in progress has no end. */
export function defaultDuration(tone: ToastTone, actions: number): number | null {
  if (tone === "work") return null;
  if (tone === "bad") return actions > 0 ? null : ERROR_MS;
  return OK_MS;
}

export class ToastQueue<Body = unknown> {
  private items: ToastItem<Body>[] = [];
  private timers = new Map<string, { handle: unknown; started: number }>();
  private listeners = new Set<() => void>();
  private seq = 0;
  private clock: ToastClock;
  private max: number;
  /** Replaced on every change, for useSyncExternalStore. */
  private shown: readonly ToastItem<Body>[] = [];

  constructor(clock: ToastClock, max = MAX_VISIBLE) {
    this.clock = clock;
    this.max = max;
  }

  /** Every toast, oldest first. */
  all(): readonly ToastItem<Body>[] {
    return this.items;
  }

  /** The newest few, oldest first: the rest wait their turn with their clock stopped. */
  visible(): readonly ToastItem<Body>[] {
    return this.shown;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  show(input: ToastInput<Body>): string {
    const id = input.id ?? `t${++this.seq}`;
    const before = this.items.find((t) => t.id === id);
    this.stop(id);
    const actions = input.actions ?? [];
    const duration = input.duration !== undefined ? input.duration : defaultDuration(input.tone, actions.length);
    const item: ToastItem<Body> = {
      id,
      tone: input.tone,
      title: input.title,
      body: input.body,
      actions,
      details: input.details,
      duration,
      left: duration,
      paused: false,
      version: (before?.version ?? 0) + 1,
    };
    // Shown again: it is the newest now.
    this.items = [...this.items.filter((t) => t.id !== id), item];
    this.changed();
    return id;
  }

  /** Changes a toast in place, keeping its place in the stack: progress that
   *  turns into success. A new tone or duration starts its countdown over. */
  update(id: string, patch: Partial<Omit<ToastInput<Body>, "id">>): void {
    const at = this.items.findIndex((t) => t.id === id);
    if (at < 0) return;
    const old = this.items[at];
    const tone = patch.tone ?? old.tone;
    const actions = patch.actions ?? old.actions;
    const restart = patch.tone !== undefined || patch.duration !== undefined || patch.actions !== undefined;
    const duration = restart ? (patch.duration !== undefined ? patch.duration : defaultDuration(tone, actions.length)) : old.duration;
    if (restart) this.stop(id);
    const next: ToastItem<Body> = {
      ...old,
      tone,
      title: patch.title ?? old.title,
      body: "body" in patch ? patch.body : old.body,
      details: "details" in patch ? patch.details : old.details,
      actions,
      duration,
      left: restart ? duration : old.left,
      paused: restart ? false : old.paused,
      version: restart ? old.version + 1 : old.version,
    };
    this.items = this.items.map((t, i) => (i === at ? next : t));
    this.changed();
  }

  dismiss(id: string): void {
    if (!this.items.some((t) => t.id === id)) return;
    this.stop(id);
    this.items = this.items.filter((t) => t.id !== id);
    this.changed();
  }

  /** Hover or focus holds the countdown where it is. */
  pause(id: string): void {
    const item = this.items.find((t) => t.id === id);
    if (!item || item.paused) return;
    const left = this.stop(id);
    this.replace(id, { paused: true, left: left ?? item.left });
  }

  resume(id: string): void {
    const item = this.items.find((t) => t.id === id);
    if (!item?.paused) return;
    this.replace(id, { paused: false });
  }

  /** Keeps it until it is closed: someone is reading its details. */
  pin(id: string): void {
    const item = this.items.find((t) => t.id === id);
    if (!item || item.duration === null) return;
    this.stop(id);
    this.replace(id, { duration: null, left: null, version: item.version + 1 });
  }

  private replace(id: string, patch: Partial<ToastItem<Body>>) {
    this.items = this.items.map((t) => (t.id === id ? { ...t, ...patch } : t));
    this.changed();
  }

  /** Stops a running countdown; returns the time it had left. */
  private stop(id: string): number | null {
    const timer = this.timers.get(id);
    if (!timer) return null;
    this.clock.clearTimeout(timer.handle);
    this.timers.delete(id);
    const item = this.items.find((t) => t.id === id);
    const left = (item?.left ?? 0) - (this.clock.now() - timer.started);
    return Math.max(0, left);
  }

  private changed() {
    const shown = this.items.slice(-this.max);
    const ids = new Set(shown.map((t) => t.id));
    // Pushed out of view: its clock waits with the time it had left.
    for (const id of [...this.timers.keys()]) {
      if (ids.has(id)) continue;
      const left = this.stop(id);
      this.items = this.items.map((t) => (t.id === id ? { ...t, left } : t));
    }
    for (const item of shown) {
      if (item.paused || item.left === null || this.timers.has(item.id)) continue;
      const handle = this.clock.setTimeout(() => {
        this.timers.delete(item.id);
        this.dismiss(item.id);
      }, item.left);
      this.timers.set(item.id, { handle, started: this.clock.now() });
    }
    this.shown = this.items.slice(-this.max);
    for (const listener of this.listeners) listener();
  }
}
