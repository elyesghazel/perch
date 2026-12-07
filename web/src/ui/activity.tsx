// One line of what an agent did: a thought, a tool call, a helper it started.
// Collapsed it is a single quiet row; with children it opens to show them.
import type { ReactNode } from "react";
import { cx } from "./cx.ts";

export type ActivityState = "running" | "done" | "failed";

export interface ActivityRowProps {
  /** A 16px icon, or an avatar for a helper agent. */
  icon: ReactNode;
  /** What happened: "Read", "Searched the web", a helper's title. */
  title: ReactNode;
  /** What it happened to, in one line: a path, a query, a command. */
  detail?: ReactNode;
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
  className?: string;
  "data-event"?: number;
  "data-result"?: number;
}

function Chevron() {
  return (
    <svg className="act-chev" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

export function ActivityRow({ icon, title, detail, sub, badge, meta, state = "done", quiet, children, className, ...data }: ActivityRowProps) {
  const opens = children !== undefined && children !== null && children !== false;
  const head = (
    <>
      <span className="act-icon">{icon}</span>
      <span className="act-text">
        <span className="act-line">
          <span className="act-title">{title}</span>
          {detail !== undefined && detail !== "" && <span className="act-detail">{detail}</span>}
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
    <details className={classes} {...data}>
      <summary className="act-head">{head}</summary>
      <div className="act-body">{children}</div>
    </details>
  );
}
