// Toasts (#107): a short word on an action you started, that worked or
// failed. They stack in a corner (on a phone at the top, swiped up to go),
// and leave by themselves while the ring around the X runs down; hover or
// focus holds it. Form input errors stay under their field and lasting
// problems in a banner: toasts are only for what just happened.
//
// `toast` works from anywhere once <Toasts /> is mounted.

import { type PointerEvent, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { explain } from "../error-text.ts";
import { Icon, type IconName } from "../icons.tsx";
import { PHONE_QUERY } from "../viewport.ts";
import { visible } from "../visible.ts";
import { Button, IconButton, Pressable } from "./button.tsx";
import { cx } from "./cx.ts";
import { type ToastAction, type ToastClock, type ToastInput, type ToastItem, ToastQueue, type ToastTone } from "./toast-queue.ts";

export type { ToastAction, ToastTone } from "./toast-queue.ts";

const browserClock: ToastClock = {
  now: () => performance.now(),
  setTimeout: (run, ms) => window.setTimeout(run, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};

const queue = new ToastQueue<ReactNode>(
  typeof window === "undefined" ? { now: () => 0, setTimeout: () => 0, clearTimeout: () => {} } : browserClock,
);

export interface ToastOptions {
  /** The second line: what it was about, or why it failed and what to do. */
  body?: ReactNode;
  actions?: ToastAction[];
  /** A real undo: the quiet last action. */
  undo?: () => unknown;
  /** Showing again with the same id replaces the toast on screen. */
  id?: string;
}

export interface ErrorOptions extends ToastOptions {
  /** What the server said, word for word, behind "Details". */
  details?: string;
}

/** A toast still running, that turns into its outcome in place. */
export interface ToastHandle {
  id: string;
  ok(title: string, options?: Omit<ToastOptions, "id">): void;
  error(title: string, options?: Omit<ErrorOptions, "id">): void;
  /** Turns into an error from the daemon's `raw` text, as `toast.fail`. */
  fail(title: string, raw: string | null | undefined, options?: Omit<ToastOptions, "id">): void;
  update(title: string, body?: ReactNode): void;
  dismiss(): void;
}

function input(tone: ToastTone, title: string, options: ErrorOptions = {}): ToastInput<ReactNode> {
  const actions = [...(options.actions ?? [])];
  if (options.undo) actions.push({ label: "Undo", run: options.undo, quiet: true });
  return { id: options.id, tone, title, body: options.body, actions, details: options.details };
}

export const toast = {
  ok: (title: string, options?: ToastOptions) => queue.show(input("ok", title, options)),
  error: (title: string, options?: ErrorOptions) => queue.show(input("bad", title, options)),
  info: (title: string, options?: ToastOptions) => queue.show(input("info", title, options)),
  /** An action failed with the daemon's `raw` error: the title says what
   *  failed, the body why and what to do (error-text.ts), `raw` goes to Details. */
  fail: (title: string, raw: string | null | undefined, options?: ToastOptions) =>
    queue.show(input("bad", title, { ...explain(raw), ...options })),
  progress(title: string, body?: ReactNode): ToastHandle {
    const id = queue.show({ tone: "work", title, body });
    const settle = (tone: ToastTone, title: string, options: ErrorOptions = {}) => {
      const next = input(tone, title, options);
      if (!queue.all().some((t) => t.id === id)) queue.show({ ...next, id });
      else queue.update(id, { tone: next.tone, title: next.title, body: next.body, actions: next.actions, details: next.details });
    };
    return {
      id,
      ok: (title, options) => settle("ok", title, options),
      error: (title, options) => settle("bad", title, options),
      fail: (title, raw, options) => settle("bad", title, { ...explain(raw), ...options }),
      update: (title, body) => queue.update(id, { title, body }),
      dismiss: () => queue.dismiss(id),
    };
  },
  dismiss: (id: string) => queue.dismiss(id),
};

const ICONS: Record<ToastTone, IconName> = { ok: "check", bad: "bang", work: "arc", info: "info" };

/** The X, with a ring around it that runs down while the toast has time left. */
function Close({ item, onClose }: { item: ToastItem<ReactNode>; onClose(): void }) {
  // Where the countdown stood when this ring was drawn; a pause holds it in CSS.
  const [from] = useState(() => ({ duration: item.duration, left: item.left }));
  const ring = from.duration !== null && from.left !== null;
  return (
    <IconButton size="small" className="k-toast-x" label="Dismiss" onClick={onClose}>
      {ring && (
        <svg
          className="k-toast-ring"
          viewBox="0 0 26 26"
          aria-hidden="true"
        >
          <circle className="k-toast-track" cx="13" cy="13" r="11" />
          <circle className="k-toast-left" cx="13" cy="13" r="11" pathLength="100" style={{ animationDuration: `${from.duration}ms`, animationDelay: `${from.left! - from.duration!}ms` }} />
        </svg>
      )}
      <Icon name="x" />
    </IconButton>
  );
}

/** One toast as drawn; `static` leaves out the timers, for the kit page. */
export function ToastCard({ item, onClose, onPause, onResume, onPin }: {
  item: ToastItem<ReactNode>;
  onClose?(): void;
  onPause?(): void;
  onResume?(): void;
  onPin?(): void;
}) {
  const [open, setOpen] = useState(false);
  const swipe = useSwipeUp(() => onClose?.());
  const urgent = item.tone === "bad";
  return (
    <div
      className={cx("k-toast", `is-${item.tone}`, item.paused && "is-paused")}
      role={urgent ? "alert" : "status"}
      aria-live={urgent ? "assertive" : "polite"}
      aria-atomic="true"
      onPointerEnter={(e) => e.pointerType === "mouse" && onPause?.()}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse" && !e.currentTarget.contains(document.activeElement)) onResume?.();
      }}
      onFocus={() => onPause?.()}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onResume?.();
      }}
      {...swipe}
    >
      <span className="k-toast-ic" aria-hidden="true">
        <Icon name={ICONS[item.tone]} className={item.tone === "work" ? "k-spin" : undefined} />
      </span>
      <div className="k-toast-main">
        <p className="k-toast-t">{item.title}</p>
        {item.body !== undefined && item.body !== null && item.body !== "" && <div className="k-toast-b">{item.body}</div>}
        {(item.actions.length > 0 || item.details) && (
          <div className="k-toast-acts">
            {item.actions.map((action) => (
              <Button
                key={action.label}
                size="small"
                variant={action.primary ? "primary" : action.quiet ? "quiet" : "secondary"}
                onClick={() => {
                  onClose?.();
                  void Promise.resolve().then(() => action.run());
                }}
              >
                {action.label}
              </Button>
            ))}
            {item.details && (
              <Pressable
                className="k-toast-more"
                aria-expanded={open}
                onClick={() => {
                  setOpen(!open);
                  onPin?.();
                }}
              >
                Details
              </Pressable>
            )}
          </div>
        )}
        {open && item.details && <pre className="k-toast-details">{visible(item.details)}</pre>}
      </div>
      {onClose && <Close key={item.version} item={item} onClose={onClose} />}
    </div>
  );
}

/** Swipe up to dismiss, on a phone, where the stack sits at the top. */
function useSwipeUp(onDismiss: () => void) {
  const start = useRef<{ id: number; y: number; el: HTMLElement } | null>(null);
  const reset = (el: HTMLElement) => {
    el.style.translate = "";
    el.style.opacity = "";
    el.classList.remove("is-dragging");
  };
  return {
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      if (e.pointerType === "mouse" || !matchMedia(PHONE_QUERY).matches) return;
      if ((e.target as Element).closest("button, a, pre")) return;
      start.current = { id: e.pointerId, y: e.clientY, el: e.currentTarget };
    },
    onPointerMove(e: PointerEvent<HTMLDivElement>) {
      const s = start.current;
      if (!s || s.id !== e.pointerId) return;
      const dy = Math.min(0, e.clientY - s.y);
      s.el.classList.add("is-dragging");
      s.el.style.translate = `0 ${dy}px`;
      s.el.style.opacity = String(Math.max(0.2, 1 + dy / 120));
    },
    onPointerUp(e: PointerEvent<HTMLDivElement>) {
      const s = start.current;
      if (!s || s.id !== e.pointerId) return;
      start.current = null;
      if (e.clientY - s.y < -40) onDismiss();
      else reset(s.el);
    },
    onPointerCancel() {
      if (start.current) reset(start.current.el);
      start.current = null;
    },
  };
}

/** Where toasts appear: mount it once, at the root of the app. */
export function Toasts() {
  const items = useSyncExternalStore(
    (listener) => queue.subscribe(listener),
    () => queue.visible(),
    () => queue.visible(),
  );
  // The region is a portal: it stays above dialogs and the phone sheets.
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => setHost(document.body), []);
  if (!host) return null;
  return createPortal(
    <section className="k-toasts" aria-label="Notifications">
      {items.map((item) => (
        <ToastCard
          key={item.id}
          item={item}
          onClose={() => queue.dismiss(item.id)}
          onPause={() => queue.pause(item.id)}
          onResume={() => queue.resume(item.id)}
          onPin={() => queue.pin(item.id)}
        />
      ))}
    </section>,
    host,
  );
}

/** A stack of toasts as they look, without timers: for the kit page. */
export function ToastStack({ items, phone }: { items: ToastInput<ReactNode>[]; phone?: boolean }) {
  return (
    <div className={cx("k-toasts", "is-inline", phone && "is-phone")}>
      {items.map((t, i) => (
        <ToastCard
          key={i}
          item={{
            id: `kit${i}`,
            tone: t.tone,
            title: t.title,
            body: t.body,
            actions: t.actions ?? [],
            details: t.details,
            duration: t.duration ?? null,
            left: t.duration ?? null,
            paused: true,
            version: 1,
          }}
          onClose={() => {}}
        />
      ))}
    </div>
  );
}
