// Fields and choices (#109). They keep the platform's own elements, so labels,
// keyboard use and phone pickers work as everywhere else.

import type { ComponentPropsWithRef, ReactNode } from "react";
import { Pressable } from "./button.tsx";
import { cx } from "./cx.ts";

/** A label stacked above its control, with an optional hint below. */
export function Field({ label, hint, children, className }: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cx("k-field", className)}>
      <span className="k-field-l">{label}</span>
      {children}
      {hint && <span className="k-field-hint">{hint}</span>}
    </label>
  );
}

export function Input({ className, ...rest }: ComponentPropsWithRef<"input">) {
  return <input {...rest} className={cx("k-input", className)} />;
}

export function Textarea({ className, ...rest }: ComponentPropsWithRef<"textarea">) {
  return <textarea {...rest} className={cx("k-input", "k-textarea", className)} />;
}

export function Select({ className, ...rest }: ComponentPropsWithRef<"select">) {
  return <select {...rest} className={cx("k-input", "k-select", className)} />;
}

/** An on/off switch; the change applies at once. */
export function Toggle({ className, ...rest }: Omit<ComponentPropsWithRef<"input">, "type">) {
  return <input {...rest} type="checkbox" role="switch" className={cx("a-switch", className)} />;
}

export function Checkbox({ className, ...rest }: Omit<ComponentPropsWithRef<"input">, "type">) {
  return <input {...rest} type="checkbox" className={cx("k-check", className)} />;
}

/** One choice out of a few that need a sentence each. */
export function RadioCard({ title, children, checked, disabled, name, onSelect }: {
  title: ReactNode;
  children?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  name: string;
  onSelect?(): void;
}) {
  return (
    <label className={cx("set-opt", checked && "is-on", disabled && "is-off")}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={() => onSelect?.()} readOnly={!onSelect} />
      <span>
        <b>{title}</b>
        {children && <span>{children}</span>}
      </span>
    </label>
  );
}

/** A few short, exclusive choices side by side. */
export function Segmented<T extends string>({ label, value, options, onChange, disabled }: {
  label: string;
  value: T;
  options: readonly { value: T; label: ReactNode }[];
  onChange(value: T): void;
  disabled?: boolean;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <Pressable
          key={o.value}
          className={cx("button", o.value === value && "primary")}
          aria-pressed={o.value === value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </Pressable>
      ))}
    </div>
  );
}
