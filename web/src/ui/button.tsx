// Every button in perch goes through here (#109); test/kit-lint.test.ts fails
// on a raw <button> anywhere else. `Pressable` is the bare one for rows, tabs
// and other things that are pressed but don't look like a button.

import type { ComponentPropsWithRef } from "react";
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

export interface ButtonProps extends PressProps {
  /** `quiet` is the ghost button, `deny` a ghost one that refuses something. */
  variant?: ButtonVariant;
  size?: "small" | "medium";
}

export function Button({ variant = "secondary", size = "medium", className, ...rest }: ButtonProps) {
  return (
    <Pressable
      {...rest}
      className={cx("button", variant !== "secondary" && variant, size === "small" && "small-btn", className)}
    />
  );
}

/** A square button holding one icon; `label` names it for screen readers and the tooltip. */
export function IconButton({ label, className, title, ...rest }: PressProps & { label?: string }) {
  return <Pressable {...rest} aria-label={label ?? rest["aria-label"]} title={title ?? label} className={cx("icon-btn", className)} />;
}

/** A small pill that opens a picker or states a choice. */
export function Chip({ className, ...rest }: PressProps) {
  return <Pressable {...rest} className={cx("chip", className)} />;
}

/** A link that looks like a button: a download, or somewhere else to go. */
export function ButtonLink({ variant = "secondary", size = "medium", className, ...rest }: ComponentPropsWithRef<"a"> & {
  variant?: ButtonVariant;
  size?: "small" | "medium";
}) {
  return <a {...rest} className={cx("button", variant !== "secondary" && variant, size === "small" && "small-btn", className)} />;
}
