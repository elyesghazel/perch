// Things that sit above the page (#109): dialogs and sheets, popovers and
// menus, toasts, tooltips and tabs. Menus are the base for context menus (#108).

import { type ComponentPropsWithRef, type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, type ButtonVariant, Chip, type PressProps, Pressable } from "./button.tsx";
import { Icon } from "../icons.tsx";
import { cx } from "./cx.ts";
import { keepInside } from "./keep-inside.ts";
import { ErrorText } from "./states.tsx";

/** A modal panel over a scrim; on a phone the same panel is a sheet. With a
 *  `title` the kit draws the heading and pads the body; without one the
 *  children lay out their own head and body. */
export function Dialog({ label, title, size = "medium", onClose, children, className, restore }: {
  label: string;
  title?: ReactNode;
  /** small: a confirmation; large: settings, a sheet over the whole phone. */
  size?: "small" | "medium" | "large";
  onClose(): void;
  children: ReactNode;
  className?: string;
  /** Whether to give focus back on close; an item that opens a pane focuses it. */
  restore?: { current: boolean };
}) {
  // Give focus back (e.g. to the terminal) when the dialog closes.
  useEffect(() => {
    const before = document.activeElement;
    return () => {
      if (restore && !restore.current) return;
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, [restore]);
  return (
    <div
      className="backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={cx("dialog", size !== "medium" && `is-${size}`, className)} role="dialog" aria-modal="true" aria-label={label}>
        {title === undefined ? children : (
          <div className="dialog-body">
            <h2 className="dialog-h">{title}</h2>
            {children}
          </div>
        )}
      </div>
    </div>
  );
}

/** A panel that rises from the bottom edge over a scrim, for picking one of a
 *  few rows (#243). Unlike a Dialog it is a sheet on every width and takes the
 *  full phone width. Esc or a press on the scrim closes it; focus goes back to
 *  what opened it. */
export function Sheet({ label, title, onClose, children, className }: {
  label: string;
  title?: ReactNode;
  onClose(): void;
  children: ReactNode;
  className?: string;
}) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement;
    const esc = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("keydown", esc, true);
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      className="sheet-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={cx("sheet", className)} role="dialog" aria-modal="true" aria-label={label}>
        <span className="sheet-grip" aria-hidden="true" />
        {title !== undefined && <h2 className="sheet-h">{title}</h2>}
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

/** A dialog that is one form: a title and one line on what it is for, the
 *  fields scrolling in between, and Cancel plus the primary action in a
 *  footer that stays put. Esc cancels; a press on the scrim does not, so a
 *  half-filled form is never lost by a stray click. */
export function FormDialog({ label, title, description, submit, onSubmit, onCancel, disabled, busy, error, aside, children, className }: {
  label: string;
  title: ReactNode;
  description?: ReactNode;
  /** The primary button's text: "Create watcher", "Save". */
  submit: ReactNode;
  onSubmit(event: FormEvent<HTMLFormElement>): void;
  onCancel(): void;
  /** The primary button can't be pressed. */
  disabled?: boolean;
  busy?: boolean;
  /** Why the last save failed, said next to the buttons. */
  error?: ReactNode;
  /** Buttons at the start of the footer, apart from Cancel and the primary
   *  one: Delete, a test. */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Dialog label={label} onClose={() => undefined} className={cx("k-formdlg", className)}>
      <form
        className="k-formdlg-form"
        onSubmit={onSubmit}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          event.preventDefault();
          onCancel();
        }}
      >
        <header className="k-formdlg-head">
          <h2 className="dialog-h">{title}</h2>
          {description && <p className="k-formdlg-desc">{description}</p>}
        </header>
        <div className="k-formdlg-body">{children}</div>
        <footer className="k-formdlg-foot">
          {aside && <span className="k-formdlg-aside">{aside}</span>}
          {error && <ErrorText className="k-formdlg-err" role="alert">{error}</ErrorText>}
          <Button disabled={busy} onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={disabled} loading={busy}>{submit}</Button>
        </footer>
      </form>
    </Dialog>
  );
}

/** A floating panel placed by its anchor's own styles. */
export function Popover({ className, ...rest }: ComponentPropsWithRef<"div">) {
  return <div {...rest} className={cx("pop", className)} />;
}

/** Arrow keys, Home and End move through the items of a menu. */
function moveInMenu(event: KeyboardEvent<HTMLDivElement>) {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')];
  if (!items.length) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  const to = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key];
  if (to === undefined) return;
  event.preventDefault();
  items.at(to % items.length)?.focus();
}

export function Menu({ label, className, onKeyDown, ref, ...rest }: ComponentPropsWithRef<"div"> & { label: string }) {
  return (
    <Popover
      {...rest}
      ref={ref}
      className={cx("k-menu", className)}
      role="menu"
      aria-label={label}
      onKeyDown={(event) => {
        moveInMenu(event);
        onKeyDown?.(event);
      }}
    />
  );
}

/** `hint` is the item's key, drawn muted at the right edge; `note` a second
 *  line of help under the label, `icon` leads the row and `end` closes it;
 *  `checked` draws a tick after it. A listbox passes `role="option"`. */
export function MenuItem({ danger, hint, note, icon, end, checked, className, children, ...rest }: PressProps & {
  danger?: boolean;
  hint?: string;
  note?: ReactNode;
  icon?: ReactNode;
  end?: ReactNode;
  checked?: boolean;
}) {
  return (
    <Pressable role="menuitem" {...rest} className={cx("pop-o", note !== undefined && "tall", danger && "is-danger", className)}>
      {icon}
      {note !== undefined ? (
        <span className="pop-t">
          <span>{children}</span>
          <span className="faint">{note}</span>
        </span>
      ) : (
        children
      )}
      {end !== undefined && <span className="r">{end}</span>}
      {checked && <Icon name="check" className="ok k-check" />}
      {hint && <span className="r menu-key" aria-hidden="true">{hint}</span>}
    </Pressable>
  );
}

/** The head row of a popover: a filter field, or where a list is. With
 *  `onSubmit` it is a form, so Enter picks. */
export function MenuHead({ onSubmit, className, children }: {
  onSubmit?(event: FormEvent<HTMLFormElement>): void;
  className?: string;
  children: ReactNode;
}) {
  return onSubmit ? (
    <form className={cx("pop-in", className)} onSubmit={onSubmit}>
      {children}
    </form>
  ) : (
    <div className={cx("pop-in", className)}>{children}</div>
  );
}

/** A quiet line of help or status in a popover: a footnote, a hint. */
export function MenuNote({ className, ...rest }: ComponentPropsWithRef<"p">) {
  return <p {...rest} className={cx("pop-f", className)} />;
}

/** A menu item that is on or off, with a check while on. */
export function MenuCheck({ checked, className, children, ...rest }: PressProps & { checked: boolean }) {
  return (
    <Pressable role="menuitemcheckbox" aria-checked={checked} {...rest} className={cx("pop-o", "k-menu-check", className)}>
      <span className={cx("k-menu-tick", checked && "is-on")} aria-hidden="true" />
      {children}
    </Pressable>
  );
}

/** A quiet heading over a group of menu items. */
export function MenuLabel({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("pop-h", className)} role="presentation">{children}</div>;
}

/** A button that opens a menu under it; a press outside or Esc closes it.
 * `children` gets `close` to call once an item ran. */
export function MenuButton({ label, content, variant, chip, align = "end", above, className, disabled, children }: {
  /** Names the button and its menu. */
  label: string;
  /** What the button shows. */
  content: ReactNode;
  variant?: ButtonVariant;
  /** A small chip opens it instead of a button: a pane header's summary. */
  chip?: boolean;
  /** Which edge of the button the menu lines up with. */
  align?: "start" | "end";
  /** Open upward, for a button at the bottom of the screen. */
  above?: boolean;
  className?: string;
  disabled?: boolean;
  children(close: () => void): ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  // Keep the menu inside the viewport: a button near the right edge of a phone
  // would otherwise let it run off the screen.
  useLayoutEffect(() => {
    const el = pop.current;
    if (!open || !el) return;
    const fit = () => {
      el.style.translate = "";
      const r = el.getBoundingClientRect();
      const dx = keepInside(r.left, r.right, document.documentElement.clientWidth);
      if (dx) el.style.translate = `${dx}px 0`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <span className={cx("k-menubtn", className)} ref={box}>
      {chip ? (
        <Chip size="small" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} disabled={disabled} onClick={() => setOpen(!open)}>
          {content}
        </Chip>
      ) : (
        <Button variant={variant} aria-haspopup="menu" aria-expanded={open} aria-label={label} disabled={disabled} onClick={() => setOpen(!open)}>
          {content}
        </Button>
      )}
      {open && (
        <Menu ref={pop} label={label} className={cx("k-menubtn-pop", align === "start" && "is-start", above && "is-above")}>
          {children(() => setOpen(false))}
        </Menu>
      )}
    </span>
  );
}

export function MenuSeparator() {
  return <div className="pop-sep" role="separator" />;
}

export function Tabs<T extends string>({ label, value, tabs, onChange }: {
  label: string;
  value: T;
  tabs: readonly { value: T; label: ReactNode }[];
  onChange(value: T): void;
}) {
  return (
    <div className="k-tabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <Pressable
          key={t.value}
          role="tab"
          aria-selected={t.value === value}
          className="k-tab"
          onClick={() => onChange(t.value)}
        >
          {t.label}
        </Pressable>
      ))}
    </div>
  );
}

/** A hint on hover and keyboard focus, for what has no room to say it. */
export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  return (
    <span className="k-tip" data-tip={text}>
      {children}
    </span>
  );
}
