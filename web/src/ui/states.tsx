// What a screen says when something is missing, failed or on its way (#107):
// EmptyState (display.tsx) for nothing there, Loading for work in progress,
// ErrorText for what went wrong, Note for a neutral line that can be pressed
// away, Banner for a problem that lasts. Screens add layout (a margin) through className, never a look.

import type { ComponentPropsWithRef } from "react";
import { Icon } from "../icons.tsx";
import { cx } from "./cx.ts";

type As = "p" | "span" | "div";

/** One line or paragraph saying what failed. `box` sets it on a red tint, for
 *  an error that sits between panels. Give it `role="alert"` when it appears
 *  after an action, `role="status"` when it replaces content. */
export function ErrorText({ as: Tag = "p", box, className, ...rest }: Omit<ComponentPropsWithRef<"p">, "ref"> & { as?: As; box?: boolean }) {
  return <Tag {...rest} className={cx("k-errtext", box && "is-box", className)} />;
}

/** A neutral line under a form or list: what just happened. Pressing it
 *  (with `onClick`) dismisses it. */
export function Note({ as: Tag = "p", className, ...rest }: Omit<ComponentPropsWithRef<"p">, "ref"> & { as?: As }) {
  return <Tag {...rest} className={cx("k-note", rest.onClick && "is-press", className)} />;
}

/** Work that has begun and has no end in sight: a line of quiet text. */
export function Loading({ className, children = "Loading…", ...rest }: Omit<ComponentPropsWithRef<"p">, "ref">) {
  return <p role="status" {...rest} className={cx("k-loading", className)}>{children}</p>;
}

/** A problem that lasts, such as a lost connection: a bar across the top
 *  that stays until it is over. `busy` spins while perch is already fixing
 *  it. What just happened after a press goes to a toast instead. */
export function Banner({ tone, busy, className, children, ...rest }: Omit<ComponentPropsWithRef<"div">, "ref"> & { tone?: "bad"; busy?: boolean }) {
  return (
    <div role="status" {...rest} className={cx("k-banner", tone && `is-${tone}`, className)}>
      {busy && <Icon name="arc" className="k-spin" />}
      <span>{children}</span>
    </div>
  );
}
