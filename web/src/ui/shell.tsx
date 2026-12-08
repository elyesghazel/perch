// The redesign's shell parts (#162, #141): provider avatars with the account
// colour, status words, the top tabs, sidebar labels, thread rows (sidebar
// variant C) and folder rows. Screens pass marks and icons in; the look is
// drawn here and in ui.css only.

import type { CSSProperties, ReactNode } from "react";
import { type PressProps, Pressable } from "./button.tsx";
import { cx } from "./cx.ts";

/** A provider's mark on a soft tile; `color` is the account's own colour
 * (Settings > Providers), drawn as a dot at the corner. */
export function ProviderAvatar({ mark, color, size = "medium", label }: {
  mark: ReactNode;
  color?: string | null;
  size?: "small" | "medium" | "large";
  /** Names it where no text beside it does. */
  label?: string;
}) {
  return (
    <span
      className={cx("k-pav", size !== "medium" && `is-${size}`)}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      title={label}
    >
      {mark}
      {color && <i className="k-pav-dot" style={{ "--acct": color } as CSSProperties} />}
    </span>
  );
}

/** The colour of an account alone, as a small dot (thread rows). */
export function AccountDot({ color }: { color?: string | null }) {
  return color ? <i className="k-acct-dot" style={{ "--acct": color } as CSSProperties} aria-hidden="true" /> : null;
}

export type StatusTone = "need" | "work" | "done" | "bad" | "pause";

/** A state as an icon and a word in the state's colour: "Needs you", "Done". */
export function StatusTag({ tone, icon, children, title }: {
  tone: StatusTone;
  icon?: ReactNode;
  children?: ReactNode;
  title?: string;
}) {
  return (
    <span className={cx("k-st", tone)} title={title}>
      {icon}
      {children}
    </span>
  );
}

export interface NavTab<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  /** A number beside the label; `need` draws it in the needs-you colour. */
  count?: number;
  need?: boolean;
}

/** The main views as one segmented row of tabs (top bar). `value` null:
 * none is current, e.g. while a thread is open. */
export function NavTabs<T extends string>({ label, value, tabs, onChange }: {
  label: string;
  value: T | null;
  tabs: readonly NavTab<T>[];
  onChange(value: T): void;
}) {
  return (
    <nav className="k-navtabs" aria-label={label}>
      {tabs.map((tab) => (
        <Pressable
          key={tab.value}
          className="k-navtab"
          data-view={tab.value}
          aria-current={tab.value === value ? "page" : undefined}
          onClick={() => onChange(tab.value)}
        >
          {tab.icon}
          {tab.label}
          {tab.count ? <span className={cx("k-navtab-n", tab.need && "need")}>{tab.count}</span> : null}
        </Pressable>
      ))}
    </nav>
  );
}

/** A quiet label over a sidebar list ("Threads", "Rooms") with its buttons. */
export function SectionLabel({ children, actions, id }: { children: ReactNode; actions?: ReactNode; id?: string }) {
  return (
    <div className="k-slabel">
      <h2 id={id}>{children}</h2>
      {actions && <span className="k-slabel-acts">{actions}</span>}
    </div>
  );
}

export interface ThreadRowProps extends Omit<PressProps, "title"> {
  title: ReactNode;
  /** The tooltip. */
  hint?: string;
  /** Second line while the thread wants attention: a StatusTag, then `meta`. */
  status?: ReactNode;
  meta?: ReactNode;
  /** Right end: the account dot and provider mark on two-line rows, a time
   * or a paused tag on quiet ones. */
  end?: ReactNode;
  selected?: boolean;
  /** A helper or sub-agent under its thread: one compact line, indented. */
  sub?: boolean;
}

/** A thread in the sidebar (variant C): two lines while it wants attention,
 * one quiet line once seen. */
export function ThreadRow({ title, hint, status, meta, end, selected, sub, className, ...rest }: ThreadRowProps) {
  const quiet = !status;
  return (
    <Pressable
      {...rest}
      title={hint}
      className={cx("k-thread", quiet && "is-quiet", sub && "is-sub", selected && "is-selected", className)}
      aria-current={selected ? "true" : undefined}
    >
      <span className="k-thread-l1">
        <span className="k-thread-ttl">{title}</span>
        {quiet && end}
      </span>
      {!quiet && (
        <span className="k-thread-l2">
          {status}
          {meta && <span className="k-thread-meta">{meta}</span>}
          {end && <span className="k-thread-end">{end}</span>}
        </span>
      )}
    </Pressable>
  );
}

/** A folder or project heading in a list; collapses what is under it. */
export function GroupRow({ icon, label, count, open, note, className, ...rest }: Omit<PressProps, "title"> & { title?: string;
  icon?: ReactNode;
  label: ReactNode;
  count?: number;
  open: boolean;
  /** The most urgent state inside, shown while it is closed. */
  note?: ReactNode;
}) {
  return (
    <Pressable {...rest} className={cx("k-group-row", className)} aria-expanded={open}>
      {icon}
      <span className="k-group-row-name">{label}</span>
      {!open && note}
      {count !== undefined && <span className="k-group-row-n">{count}</span>}
    </Pressable>
  );
}

/** Rows on one card, divided by hairlines (overview, automations). */
export function ListCard({ className, children, label }: { className?: string; children: ReactNode; label?: string }) {
  return (
    <div className={cx("k-list", className)} aria-label={label}>
      {children}
    </div>
  );
}
