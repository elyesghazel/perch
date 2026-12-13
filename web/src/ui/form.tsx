// Fields and choices (#109). They keep the platform's own elements, so labels
// and keyboard use work as everywhere else; Select, which a platform draws
// badly, lives in select.tsx.

import { type ComponentPropsWithRef, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Icon } from "../icons.tsx";
import { Pressable } from "./button.tsx";
import { cx } from "./cx.ts";

/** A label stacked above its control, with an optional hint below. `group`
 *  is for a control made of several buttons (Segmented): a label element
 *  around them would press the first one. */
export function Field({ label, hint, children, className, group }: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
  group?: boolean;
}) {
  const id = useId();
  if (group) {
    return (
      <div className={cx("k-field", className)} role="group" aria-labelledby={id}>
        <span className="k-field-l" id={id}>{label}</span>
        {children}
        {hint && <span className="k-field-hint">{hint}</span>}
      </div>
    );
  }
  return (
    <label className={cx("k-field", className)}>
      <span className="k-field-l">{label}</span>
      {children}
      {hint && <span className="k-field-hint">{hint}</span>}
    </label>
  );
}

/** A text field. `bare` is for one that sits inside a box something else
 *  draws (a search bar, a path field with a button beside it): the box is the
 *  wrapper's, the element only types. Hidden file pickers use it too. */
export function Input({ className, bare, ...rest }: ComponentPropsWithRef<"input"> & { bare?: boolean }) {
  return <input {...rest} className={cx(!bare && "k-input", className)} />;
}

/** A field to search with, the glass in front of it. `large` for a screen
 *  whose main control it is. */
export function SearchField({ large, className, ...rest }: Omit<ComponentPropsWithRef<"input">, "type"> & { large?: boolean }) {
  return (
    <span className={cx("k-search", large && "is-large", className)}>
      <Icon name="search" />
      <input {...rest} type="search" />
    </span>
  );
}

/** A masked field for a password, token or one-time code (#184): no spellcheck,
 *  no autocorrect or capitals, and nothing for the browser to fill in or keep.
 *  `code` asks for a one-time code, which a phone may offer from a message. */
export function SecretInput({ className, code, ...rest }:
  Omit<ComponentPropsWithRef<"input">, "type" | "autoComplete" | "spellCheck" | "autoCapitalize" | "autoCorrect"> & {
    code?: boolean;
  }) {
  return (
    <input
      {...rest}
      type="password"
      autoComplete={code ? "one-time-code" : "off"}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      data-1p-ignore=""
      data-lpignore="true"
      className={cx("k-input", className)}
    />
  );
}

/** Choices under a field that fill it when pressed: chips in a wrapping row. */
export function Suggestions({ label, children }: { label: string; children: ReactNode }) {
  return <div className="k-suggest" role="group" aria-label={label}>{children}</div>;
}

/** A whole number without the platform's spinner: digits only, arrow keys
 *  step it, and a value outside min..max is refused on submit. Empty is
 *  `undefined`. */
export function NumberInput({ value, onValue, min, max, unit, className, onKeyDown, ...rest }:
  Omit<ComponentPropsWithRef<"input">, "type" | "value" | "onChange" | "min" | "max" | "ref"> & {
    value: number | undefined;
    onValue(value: number | undefined): void;
    min?: number;
    max?: number;
    /** A short unit drawn inside the field's end: "min", "s". */
    unit?: string;
  }) {
  const known = value !== undefined && Number.isFinite(value) ? value : undefined;
  const [raw, setRaw] = useState(known === undefined ? "" : String(known));
  const input = useRef<HTMLInputElement>(null);
  const typed = raw === "" ? undefined : Number(raw);
  // A new value from outside replaces what is typed.
  useEffect(() => {
    if (typed !== known) setRaw(known === undefined ? "" : String(known));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [known]);
  const out = typed !== undefined && ((min !== undefined && typed < min) || (max !== undefined && typed > max));
  useEffect(() => {
    const range = min !== undefined && max !== undefined ? `from ${min} to ${max}` : min !== undefined ? `of at least ${min}` : `up to ${max}`;
    input.current?.setCustomValidity(out ? `Enter a number ${range}.` : "");
  }, [out, min, max]);
  function set(text: string) {
    setRaw(text);
    onValue(text === "" ? undefined : Number(text));
  }
  function step(event: KeyboardEvent<HTMLInputElement>) {
    onKeyDown?.(event);
    const by = { ArrowUp: 1, ArrowDown: -1 }[event.key];
    if (!by || event.defaultPrevented) return;
    event.preventDefault();
    let next = (typed ?? min ?? 0) + (typed === undefined ? 0 : by);
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    set(String(next));
  }
  return (
    <span className={cx("k-num", className)}>
      <input
        {...rest}
        ref={input}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        className="k-input"
        value={raw}
        aria-invalid={out || undefined}
        onKeyDown={step}
        onChange={(event) => set(event.target.value.replace(/\D/g, "").slice(0, 9))}
      />
      {unit && <span className="k-num-unit" aria-hidden="true">{unit}</span>}
    </span>
  );
}

export function Textarea({ className, bare, ...rest }: ComponentPropsWithRef<"textarea"> & { bare?: boolean }) {
  return <textarea {...rest} className={cx(!bare && "k-input", !bare && "k-textarea", className)} />;
}

/** A value on a line between two ends, set by dragging or with the arrows. */
export function Slider({ className, ...rest }: Omit<ComponentPropsWithRef<"input">, "type">) {
  return <input {...rest} type="range" className={cx("k-slider", className)} />;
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

/** A picker of themes: a grid of ThemeCards, one radio group. */
export function ThemeGrid({ label, children }: { label: string; children: ReactNode }) {
  return <div className="k-themes" role="radiogroup" aria-label={label}>{children}</div>;
}

/** One theme in a ThemeGrid: a small preview of its ground, a card with a
 *  line of text and a muted one, its primary colour and its "needs you"
 *  accent, once per variant (`schemes`), then its name and a hint. A native
 *  radio sits under it, so arrow keys move through the grid and a screen
 *  reader reads one choice. The preview sets data-theme and
 *  data-color-scheme on itself and tokens.css colours it. */
export function ThemeCard({ name, theme, schemes, title, hint, checked, disabled, onSelect }: {
  name: string;
  theme: string;
  schemes: readonly ("dark" | "light")[];
  title: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onSelect(): void;
}) {
  return (
    <label className={cx("k-theme", checked && "is-on", disabled && "is-off")}>
      <input type="radio" className="k-theme-in" name={name} checked={checked} disabled={disabled} onChange={onSelect} />
      <span className="k-theme-pv" aria-hidden="true">
        {schemes.map((scheme) => (
          <span key={scheme} className="k-theme-sch" data-theme={theme} data-color-scheme={scheme}>
            <span className="k-theme-card">
              <span className="k-theme-line" />
              <span className="k-theme-line is-muted" />
            </span>
            <span className="k-theme-dots">
              <span className="k-theme-dot" />
              <span className="k-theme-dot is-need" />
            </span>
          </span>
        ))}
      </span>
      <span className="k-theme-txt">
        <b>{title}</b>
        {hint && <span>{hint}</span>}
      </span>
    </label>
  );
}

/** A few short, exclusive choices side by side. */
export function Segmented<T extends string>({ label, value, options, onChange, disabled, size = "medium", className }: {
  label: string;
  value: T;
  options: readonly { value: T; label: ReactNode }[];
  onChange(value: T): void;
  disabled?: boolean;
  /** `small` keeps more choices in a narrow list (reasoning effort). */
  size?: "small" | "medium";
  /** Where it sits in the screen's layout. */
  className?: string;
}) {
  return (
    <div className={cx("segmented", size === "small" && "is-small", className)} role="group" aria-label={label}>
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

/** Fields that pair naturally, side by side; one column on a phone. */
export function FieldRow({ children }: { children: ReactNode }) {
  return <div className="k-frow">{children}</div>;
}

/** A form's group of fields under a short heading: where, what, when. */
export function FormSection({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="k-fsec" aria-labelledby={id}>
      <h3 className="k-fsec-t" id={id}>{title}</h3>
      {children}
      {note && <p className="k-fsec-note">{note}</p>}
    </section>
  );
}

/** Settings most people leave alone, folded away until asked for. `summary`
 *  says their current values on the closed line. A field inside that the
 *  form refuses opens it, so the browser can point at it. */
export function Disclosure({ title, summary, defaultOpen, quiet, className, children }: {
  title: string;
  summary?: ReactNode;
  defaultOpen?: boolean;
  /** A secondary fold inside a card ("Details"): a small, quiet title. */
  quiet?: boolean;
  /** Layout only (a margin); the look stays the kit's. */
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDetailsElement>(null);
  return (
    <details
      ref={box}
      className={cx("k-disc", quiet && "is-quiet", className)}
      open={defaultOpen}
      onInvalidCapture={() => {
        if (box.current) box.current.open = true;
      }}
    >
      <summary className="k-disc-s">
        <span className="k-disc-t">{title}</span>
        {summary && <span className="k-disc-sum">{summary}</span>}
      </summary>
      <div className="k-disc-body">{children}</div>
    </details>
  );
}

/** A switch with its label and one line of help, for a form: the whole row
 *  flips it. */
export function ToggleField({ label, hint, checked, disabled, onChange }: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange(on: boolean): void;
}) {
  return (
    <label className={cx("k-tfield", disabled && "is-off")}>
      <span className="k-tfield-text">
        <span className="k-tfield-l">{label}</span>
        {hint && <span className="k-field-hint">{hint}</span>}
      </span>
      <Toggle checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

/** A value to read out or copy: a command to run, a page to open, a code to
 * type somewhere else. `large` sets it big, for a short code. */
export function CopyField({ label, value, large }: { label: string; value: string; large?: boolean }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    // Without clipboard access the value is still there to select.
    void Promise.resolve()
      .then(() => navigator.clipboard.writeText(value))
      .then(() => {
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {});
  };
  return (
    <div className={cx("k-copy", large && "is-large")} role="group" aria-label={label}>
      <code className="k-copy-v" tabIndex={0}>{value}</code>
      <Pressable className="button" aria-label={`Copy ${label}`} onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </Pressable>
    </div>
  );
}
