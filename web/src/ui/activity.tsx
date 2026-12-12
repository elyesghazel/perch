// One line of what an agent did: a thought, a tool call, a helper it started.
// Collapsed it is a single quiet row; with children it opens to show them.
import { type ReactNode, useRef } from "react";
import { Pressable, type PressProps } from "./button.tsx";
import { cx } from "./cx.ts";

export type ActivityState = "running" | "done" | "failed";

export interface ActivityRowProps {
  /** A 16px icon, or an avatar for a helper agent. */
  icon?: ReactNode;
  /** What happened: "Read", "Searched the web", a helper's title. */
  title: ReactNode;
  /** What it happened to, in one line: a path, a query, a command. */
  detail?: ReactNode;
  /** The detail in full, as a tooltip, when the row shows it cut short. */
  detailTitle?: string;
  /** A second line under the title, used by helper agents for their status. */
  sub?: ReactNode;
  /** A short status before the meta, like how a request was answered. */
  badge?: ReactNode;
  /** Right-aligned, like a duration. */
  meta?: ReactNode;
  state?: ActivityState;
  /** A thought reads as text, not as a label and a value. */
  quiet?: boolean;
  /** What opens under the row; without it the row does not open. */
  children?: ReactNode;
  /** A disclosure whose state lives in its caller. */
  expanded?: boolean;
  onExpandedChange?(open: boolean): void;
  className?: string;
  "data-event"?: number;
  "data-result"?: number;
  /** The permission request an answered row stands for. */
  "data-request"?: string;
}

function Chevron() {
  return (
    <svg className="act-chev" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

export function ActivityRow({ icon, title, detail, detailTitle, sub, badge, meta, state = "done", quiet, children, expanded, onExpandedChange, className, ...data }: ActivityRowProps) {
  const pressed = useRef<number | null>(null);
  const opens = children !== undefined && children !== null && children !== false;
  const head = (
    <>
      {icon && <span className="act-icon">{icon}</span>}
      <span className="act-text">
        <span className="act-line">
          <span className="act-title">{title}</span>
          {detail !== undefined && detail !== "" && <span className="act-detail" title={detailTitle}>{detail}</span>}
        </span>
        {sub !== undefined && <span className="act-sub">{sub}</span>}
      </span>
      {badge !== undefined && badge !== null && badge !== false && <span className="act-badge">{badge}</span>}
      {state === "running" && <span className="act-spin" role="status" aria-label="Running" />}
      {meta !== undefined && <span className="act-meta">{meta}</span>}
      {opens && <Chevron />}
    </>
  );
  const classes = cx("act", quiet && "quiet", state === "failed" && "failed", sub !== undefined && "tall", className);
  if (!opens) {
    return (
      <div className={classes} {...data}>
        <div className="act-head">{head}</div>
      </div>
    );
  }
  return (
    <details className={classes} {...data} open={expanded} onToggle={(event) => {
      const details = event.currentTarget;
      if (details.open !== expanded) onExpandedChange?.(details.open);
      // Keep the row where the reader pressed it: what opens or closes
      // grows or shrinks below it, not under the reader's eyes.
      const before = pressed.current;
      pressed.current = null;
      const summary = details.firstElementChild;
      const scroller = scrollParent(details);
      if (before !== null && summary && scroller) scroller.scrollTop += summary.getBoundingClientRect().top - before;
    }}>
      <summary className="act-head" onClick={(event) => {
        pressed.current = event.currentTarget.getBoundingClientRect().top;
      }}>{head}</summary>
      <div className="act-body">{children}</div>
    </details>
  );
}

/** A turn's activity, with an always visible disclosure chevron. */
export function WorkedRow(props: Omit<ActivityRowProps, "quiet" | "icon" | "className">) {
  return <ActivityRow {...props} className="act-worked" quiet />;
}

/** A file image that opens in the full-size preview. */
export function ImageThumbnail({ name, src, fallback, small, ...button }: Pick<PressProps, "ref" | "onClick"> & {
  name: string;
  src?: string;
  fallback?: ReactNode;
  small?: boolean;
}) {
  return (
    <Pressable {...button} className={cx("image-thumb", small && "small")} aria-label={`Open ${name} full size`}>
      {src ? <img src={src} alt="" /> : fallback ?? <span className="image-thumb-wait" aria-label="Loading image" />}
    </Pressable>
  );
}
