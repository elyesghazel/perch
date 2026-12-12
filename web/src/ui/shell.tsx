// The redesign's shell parts (#162, #141): provider avatars with the account
// colour, status words, the top tabs, sidebar labels, thread rows (sidebar
// variant C) and folder rows. Screens pass marks and icons in; the look is
// drawn here and in ui.css only.

import type { ComponentPropsWithRef, CSSProperties, ReactNode } from "react";
import { Button, type PressProps, Pressable } from "./button.tsx";
import { cx } from "./cx.ts";
import { Count, Kbd } from "./display.tsx";

/** A provider's mark on a soft tile; `color` is the account's own colour
 * (Settings > Providers), drawn as a dot at the corner. */
export function ProviderAvatar({ mark, color, size = "medium", label, bare }: {
  mark: ReactNode;
  color?: string | null;
  size?: "small" | "medium" | "large";
  /** Names it where no text beside it does. */
  label?: string;
  /** The mark alone, without the tile: in a chip, a tab or a menu heading. */
  bare?: boolean;
}) {
  return (
    <span
      className={cx("k-pav", size !== "medium" && `is-${size}`, bare && "is-bare")}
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

/** A one-line place or action heading the sidebar (Home, Automations, Usage,
 * New task): a ghost row as tall as a thread row, its shortcut faint until
 * hovered or focused. `strong` is the main one; `current` marks the view it
 * opens as on; `note` is a muted word at the end (the next run, a ring). */
export function SideAction({ icon, label, keys, strong, current, count, countLabel, note, className, ...rest }: Omit<PressProps, "children"> & {
  icon: ReactNode;
  label: ReactNode;
  keys?: string;
  strong?: boolean;
  current?: boolean;
  /** Something waiting there, as a small count; nothing at 0. */
  count?: number;
  countLabel?: string;
  note?: ReactNode;
}) {
  return (
    <Pressable
      {...rest}
      className={cx("k-sact", strong && "is-strong", className)}
      aria-current={current ? "page" : undefined}
    >
      {icon}
      <span className="k-sact-l">{label}</span>
      {note ? <span className="k-sact-note">{note}</span> : null}
      {count ? <Count value={count} label={countLabel} /> : null}
      {keys && <Kbd>{keys}</Kbd>}
    </Pressable>
  );
}

/** A machine as a small pill: its state dot, name and a note. Pressable when
 * it can be switched to, a plain label when it is the only one. */
export function MachinePill({ dot, name, note, current, off, className, onClick, title, ...rest }: Omit<PressProps, "children"> & {
  dot: ReactNode;
  name: ReactNode;
  note?: ReactNode;
  current?: boolean;
  off?: boolean;
}) {
  const cls = cx("k-machine", current && "is-on", off && "is-off", className);
  const inner = (
    <>
      {dot}
      <b>{name}</b>
      {note ? <span className="k-machine-note">{note}</span> : null}
    </>
  );
  if (!onClick) return <span className={cls} title={title}>{inner}</span>;
  return (
    <Pressable {...rest} title={title} className={cls} aria-current={current ? "true" : undefined} onClick={onClick}>
      {inner}
    </Pressable>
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

/** Rows on one card, divided by hairlines (Home, automations). */
export function ListCard({ className, children, label }: { className?: string; children: ReactNode; label?: string }) {
  return (
    <div className={cx("k-list", className)} aria-label={label}>
      {children}
    </div>
  );
}

/** A heading over a list in the main area: "Needs you 1", with an optional
 * note on the right. `tone` adds the needs-you dot. */
export function ListHead({ title, count, aside, tone, id }: {
  title: ReactNode;
  count?: number;
  aside?: ReactNode;
  tone?: "need";
  id?: string;
}) {
  return (
    <div className={cx("k-lhead", tone && `is-${tone}`)}>
      {tone && <i className="k-lhead-dot" aria-hidden="true" />}
      <h3 id={id}>{title}</h3>
      {count !== undefined && <span className="k-lhead-n">{count}</span>}
      {aside && <span className="k-lhead-aside">{aside}</span>}
    </div>
  );
}

export interface TaskRowProps extends Omit<ComponentPropsWithRef<"div">, "title"> {
  /** A ProviderAvatar. */
  lead: ReactNode;
  title: ReactNode;
  /** The folder, quiet, after the title. */
  where?: ReactNode;
  /** One line under the title: what it does now or said last, as plain text. */
  preview?: ReactNode;
  /** Between the text and the time, e.g. plan progress. */
  aside?: ReactNode;
  /** Right-aligned: elapsed time, "12 min ago", a paused tag. */
  time?: ReactNode;
  /** Buttons at the right end (on a phone, a row of their own). */
  actions?: ReactNode;
  /** `need`: the amber card of a thread that waits for you. */
  tone?: "need";
  /** The row's tooltip. */
  hint?: string;
  onOpen(): void;
}

/** One agent in a list card (Home): avatar, title and folder, a line of
 * what it does, the time, and its buttons. Pressing the row opens it. */
export function TaskRow({ lead, title, where, preview, aside, time, actions, tone, hint, onOpen, className, ...rest }: TaskRowProps) {
  return (
    <div {...rest} className={cx("k-task", tone && `is-${tone}`, className)}>
      <Pressable className="k-task-main" title={hint} onClick={onOpen}>
        {lead}
        <span className="k-task-text">
          <span className="k-task-l1">
            <span className="k-task-ttl">{title}</span>
            {where && <span className="k-task-where">{where}</span>}
          </span>
          {preview && (
            // Plain text gets its own span: only an element can end in "…".
            <span className="k-task-l2">{typeof preview === "string" ? <span>{preview}</span> : preview}</span>
          )}
        </span>
        {aside && <span className="k-task-aside">{aside}</span>}
        {time && <span className="k-task-time">{time}</span>}
      </Pressable>
      {actions && <span className="k-task-acts">{actions}</span>}
    </div>
  );
}

/** One thing that waits on the person, as a card in Home's Needs you grid
 * (#314): who asks and what kind of thing it is, then what it would do, a
 * labelled line saying why or what, and the answer buttons at the bottom
 * right. A permission, a question, a watcher run and a proposal all use it. */
export function NeedCard({ lead, title, where, kind, time, onOpen, openLabel = "Open", code, label, note, children, error, side, actions, className, ...rest }: {
  lead: ReactNode;
  title: ReactNode;
  where?: ReactNode;
  /** What kind of request it is: "Wants to run Bash", "Has a question". */
  kind: ReactNode;
  time?: ReactNode;
  onOpen(): void;
  openLabel?: string;
  /** What it would run or add, in a code box. */
  code?: ReactNode;
  /** The note's short bold label: "Home", "Why", "Run". */
  label?: string;
  note?: ReactNode;
  /** More, between the note and the buttons: an answer form, a full prompt. */
  children?: ReactNode;
  error?: ReactNode;
  /** Quiet buttons beside Open on the left. */
  side?: ReactNode;
  actions?: ReactNode;
} & Omit<ComponentPropsWithRef<"li">, "title" | "children">) {
  return (
    <li {...rest} className={cx("k-need", className)}>
      <TaskRow title={title} where={where} preview={kind} time={time} lead={lead} onOpen={onOpen} />
      {code && <pre className="k-need-code">{code}</pre>}
      {note && <p className="k-need-note">{label && <b>{label}</b>}{note}</p>}
      {children}
      {error && <p className="k-need-err" role="alert">{error}</p>}
      <div className="k-need-acts">
        <Button variant="quiet" size="small" onClick={onOpen}>{openLabel}</Button>
        {side}
        <span className="k-need-gap" />
        {actions}
      </div>
    </li>
  );
}

/** How far something is, as a thin bar: a plan's steps, a usage window.
 * `mark`: a thin mark at that point (how much of a usage window has passed);
 * `valueText` says what the bar shows, the mark included. */
export function ProgressBar({ value, max = 100, tone, label, mark, valueText, indeterminate }: {
  value: number;
  max?: number;
  tone?: "ok" | "warn" | "bad";
  /** Work of unknown length: the bar sweeps instead of filling. */
  indeterminate?: boolean;
  label?: string;
  mark?: number | null;
  valueText?: string;
}) {
  const share = (n: number) => (max > 0 ? Math.max(0, Math.min(1, n / max)) : 0);
  return (
    <span
      className={cx("k-bar", tone && `is-${tone}`, indeterminate && "is-busy")}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={indeterminate ? undefined : value}
      aria-valuetext={valueText}
      title={valueText}
    >
      <i style={indeterminate ? undefined : { width: `${share(value) * 100}%` }} />
      {mark !== undefined && mark !== null && <b style={{ left: `${share(mark) * 100}%` }} />}
    </span>
  );
}

/** A label, a bar and its number in columns (Usage: "5 h ▬▬ 42%"), with an
 * optional time at the end and a line under the bar. Rows inside one
 * `MeterGroup` share their columns. */
export function MeterRow({ label, value, tone, note, mark, valueText, end, detail }: {
  label: string;
  value: number | null;
  tone?: "warn" | "bad";
  note?: string;
  mark?: number | null;
  valueText?: string;
  end?: ReactNode;
  detail?: { text: ReactNode; tone?: "warn" | "bad" };
}) {
  return (
    <div className={cx("k-meter", end !== undefined && "has-end")}>
      <span className="k-meter-l">{label}</span>
      <ProgressBar value={value ?? 0} tone={tone} label={label} mark={mark} valueText={valueText} />
      <span className={cx("k-meter-n", tone && `is-${tone}`)}>{value === null ? (note ?? "–") : `${value}%`}</span>
      {end !== undefined && <span className="k-meter-e">{end}</span>}
      {detail && <span className={cx("k-meter-d", detail.tone && `is-${detail.tone}`)}>{detail.text}</span>}
    </div>
  );
}

/** Meter rows whose labels, bars, numbers and times line up. */
export function MeterGroup({ className, ...rest }: ComponentPropsWithRef<"div">) {
  return <div className={cx("k-meters", className)} {...rest} />;
}

/** A card's heading: a title and a quiet note or link on the right. */
export function CardHead({ title, aside }: { title: ReactNode; aside?: ReactNode }) {
  return (
    <div className="k-card-h">
      <h3>{title}</h3>
      {aside && <span className="k-card-h-aside">{aside}</span>}
    </div>
  );
}

/** One event in a feed (Activity): a state icon, what happened and when,
 * and which thread on a second line. */
export function FeedRow({ icon, title, time, detail, onClick, hint }: {
  icon: ReactNode;
  title: ReactNode;
  time?: ReactNode;
  detail?: ReactNode;
  hint?: string;
  onClick?(): void;
}) {
  return (
    <Pressable className="k-feed" title={hint} onClick={onClick} disabled={!onClick}>
      <span className="k-feed-ic">{icon}</span>
      <span className="k-feed-a">{title}</span>
      {time && <span className="k-feed-t">{time}</span>}
      {detail && <span className="k-feed-b">{detail}</span>}
    </Pressable>
  );
}

/** A provider on its own card (#248): mark, plain name, one state word, a
 * line of detail and the one main action at the end. `children` are the
 * card's own rows (a default choice, an install command). */
export function ProviderCard({ mark, name, status, detail, action, children }: {
  mark: ReactNode;
  name: string;
  status: ReactNode;
  detail?: string;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="k-provcard" aria-label={name}>
      <div className="k-provcard-h">
        <ProviderAvatar mark={mark} size="large" />
        <span className="k-provcard-t">
          <b>{name}</b>
          <span className="k-provcard-s">{status}</span>
          {detail && <span className="k-provcard-d">{detail}</span>}
        </span>
        {action}
      </div>
      {children && <div className="k-provcard-b">{children}</div>}
    </section>
  );
}
