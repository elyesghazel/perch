// Every button in perch goes through here (#109); test/kit-lint.test.ts fails
// on a raw <button> anywhere else. `Pressable` is the bare one for rows, tabs
// and other things that are pressed but don't look like a button.

import type { ComponentPropsWithRef, CSSProperties } from "react";
import { cx } from "./cx.ts";

export interface PressProps extends ComponentPropsWithRef<"button"> {
  /** Working on it: spins, can't be pressed again. */
  loading?: boolean;
  /** Why it can't be used right now. Disables it and says so on hover. */
  disabledReason?: string | null | false;
}

export function Pressable({ loading, disabledReason, disabled, title, type = "button", className, ...rest }: PressProps) {
  return (
    <button
      {...rest}
      type={type}
      className={cx(className, loading && "is-loading")}
      disabled={disabled || loading || !!disabledReason}
      title={disabledReason || title}
      aria-busy={loading || undefined}
    />
  );
}

export type ButtonVariant = "primary" | "secondary" | "quiet" | "deny" | "danger";
/** Heights --h-sm, --h and --h-lg; in the phone layout every size is at least a touch target. */
export type ControlSize = "small" | "medium" | "large";

const sized = (size: ControlSize) => size !== "medium" && `is-${size}`;
const button = (variant: ButtonVariant, size: ControlSize, className?: string) =>
  cx("button", variant !== "secondary" && variant, sized(size), className);

export interface ButtonProps extends PressProps {
  /** `quiet` is the ghost button, `deny` a ghost one that refuses something. */
  variant?: ButtonVariant;
  size?: ControlSize;
}

export function Button({ variant = "secondary", size = "medium", className, ...rest }: ButtonProps) {
  return <Pressable {...rest} className={button(variant, size, className)} />;
}

/** A square button holding one icon; `label` names it for screen readers and the tooltip.
 * `primary` fills it (Send), `round` makes it a circle (Stop). */
export function IconButton({ label, size = "medium", variant = "quiet", round, className, title, ...rest }: PressProps & {
  label?: string;
  size?: ControlSize;
  variant?: "quiet" | "primary";
  round?: boolean;
}) {
  return (
    <Pressable
      {...rest}
      aria-label={label ?? rest["aria-label"]}
      title={title ?? label}
      className={cx("icon-btn", sized(size), variant === "primary" && "is-primary", round && "is-round", className)}
    />
  );
}

/** A Pressable that reads as a link inside a sentence: "open its pane".
 *  `quiet` is a smaller, muted link beside a heading or in a footer. */
export function LinkButton({ quiet, className, ...rest }: PressProps & { quiet?: boolean }) {
  return <Pressable {...rest} className={cx("link-btn", quiet && "is-quiet", className)} />;
}

/** A key on an on-screen keyboard row (the phone's terminal keys). A
 * modifier that stays on until the next key passes `aria-pressed`. */
export function KeyButton({ className, ...rest }: PressProps) {
  return <Pressable {...rest} className={cx("k-key", className)} />;
}

/** One colour to choose, as a round swatch; `color` null is "no colour".
 * `aria-pressed` marks the chosen one. */
export function Swatch({ color, label, className, style, ...rest }: Omit<PressProps, "children" | "color"> & { color: string | null; label: string }) {
  return (
    <Pressable
      {...rest}
      aria-label={label}
      title={rest.title ?? label}
      className={cx("k-swatch", color === null && "is-none", className)}
      style={color === null ? style : ({ ...style, "--sw": color } as CSSProperties)}
    />
  );
}

/** A whole row that is pressed: a file in a list, a run, a search hit, a
 * count that opens more. The screen lays out what is inside; the row draws
 * its hover, selection and focus. `small` is a dense one-line row, `large` a
 * roomy one for a few lines. `selected` marks the one that is open. */
export function RowButton({ size = "medium", selected, className, ...rest }: PressProps & { size?: ControlSize; selected?: boolean }) {
  return <Pressable {...rest} className={cx("k-rowbtn", sized(size), selected && "is-on", className)} />;
}

/** A pill that opens a picker or states a choice; `small` is the badge in a pane header. */
export function Chip({ size = "medium", tone, className, ...rest }: PressProps & { size?: "small" | "medium"; tone?: "bad" }) {
  return <Pressable {...rest} className={cx("chip", sized(size), tone && `is-${tone}`, className)} />;
}

/** A link that looks like a button: a download, or somewhere else to go. */
export function ButtonLink({ variant = "secondary", size = "medium", className, ...rest }: ComponentPropsWithRef<"a"> & {
  variant?: ButtonVariant;
  size?: ControlSize;
}) {
  return <a {...rest} className={button(variant, size, className)} />;
}
