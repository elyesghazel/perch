// Things that show rather than do (#109).

import { type ComponentPropsWithRef, type ReactNode, type Ref, useState } from "react";
import { Pressable } from "./button.tsx";
import { cx } from "./cx.ts";

export function Badge({ tone, children }: { tone?: "need" | "work" | "ok" | "bad"; children: ReactNode }) {
  return <span className={cx("k-badge", tone)}>{children}</span>;
}

/** A number that waits for you. */
export function Count({ value, label }: { value: number; label?: string }) {
  return (
    <span className="count" aria-label={label}>
      {value}
    </span>
  );
}

export type RingState = "needs" | "parked" | "working" | "done" | "idle" | "exited";

/** An avatar whose ring is the state. */
export function RingAvatar({ state, failed, children, ...rest }: ComponentPropsWithRef<"span"> & {
  state: RingState;
  failed?: boolean;
}) {
  return (
    <span {...rest} className={cx("av", state, failed && "err", rest.className)} aria-hidden="true">
      {children}
    </span>
  );
}

/** One thing in a list: what it is on the left, what you can do on the right. */
export function ListRow({ lead, title, note, end }: { lead?: ReactNode; title: ReactNode; note?: ReactNode; end?: ReactNode }) {
  return (
    <div className="k-row">
      {lead}
      <span className="k-row-text">
        {title}
        {note && <span className="faint">{note}</span>}
      </span>
      {end && <span className="k-row-end">{end}</span>}
    </div>
  );
}

/** A raised card that groups what belongs together. `as="form"` when the
 *  card is a form of its own. */
export function Card({ as = "section", className, ...rest }: ComponentPropsWithRef<"section"> & { as?: "section" | "form" | "div" }) {
  const Tag = as as "section";
  return <Tag {...rest} className={cx("k-card", className)} />;
}

/** A quiet raised block inside a thread or a card: a finished turn, an
 *  agent's widget, the commit form, a file the agent made. The screen lays
 *  out what is inside; `compact` makes it a one-line row. */
export function Panel({ as = "div", compact, className, ref, ...rest }: Omit<ComponentPropsWithRef<"div">, "ref"> & {
  as?: "div" | "section" | "li";
  compact?: boolean;
  ref?: Ref<HTMLElement>;
}) {
  const Tag = as as "div";
  return <Tag {...rest} ref={ref as Ref<HTMLDivElement>} className={cx("k-panel", compact && "is-compact", className)} />;
}

/** What a command printed, or a value to copy: mono text on the inset tone.
 *  A screen may cap its height through className. */
export function CodeBlock({ className, ...rest }: ComponentPropsWithRef<"pre">) {
  return <pre {...rest} className={cx("k-code", className)} />;
}

export function EmptyState({ title, children, action, compact }: { title: string; children?: ReactNode; action?: ReactNode; compact?: boolean }) {
  return (
    <div className={cx("k-empty", compact && "is-compact")}>
      <b>{title}</b>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/** Stands in for content that is on its way. */
export function Skeleton({ lines = 3, label = "Loading" }: { lines?: number; label?: string }) {
  return (
    <div className="k-skeleton" role="status" aria-label={label}>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
}

/** A short label in a thin outline: a mode, a kind. `bad` is filled red, for
 * what runs without asking; `bad-soft` is a red tint of the same warning. */
export function Tag({ tone, icon, title, children }: {
  tone?: "bad" | "bad-soft";
  icon?: ReactNode;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span className={cx("k-tag", tone && `is-${tone}`)} title={title}>
      {icon}
      {children}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd>{children}</kbd>;
}

/** A path on one line with its start cut, so the file name stays in view;
 * a press shows all of it. A path that climbs with ".." is always shown whole. */
export function LongPath({ path }: { path: string }) {
  const [whole, setWhole] = useState(false);
  if (/(^|\/)\.\.(\/|$)/.test(path)) return <code>{path}</code>;
  return (
    <Pressable
      className={cx("k-path", whole && "is-whole")}
      title={whole ? undefined : path}
      aria-expanded={whole}
      aria-label={whole ? undefined : `Path ${path}, show all of it`}
      onClick={() => setWhole(!whole)}
    >
      <bdi>{path}</bdi>
    </Pressable>
  );
}
