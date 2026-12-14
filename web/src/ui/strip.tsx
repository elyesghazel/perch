// A folded pane (#238): a slim strip with the state icon, the name and the
// state in words. Beside its neighbour it stands upright (text read top to
// bottom), below it it lies flat. A press unfolds it; hover or focus shows
// the name, the state and its last line. One that needs you is tinted with
// an edge, never hidden.
//
// In the rail (`PaneRail`) every folded pane of the view stands upright at
// the right edge with its icon and its name only; the state and the last
// line are in the tooltip and the label.

import { type ReactNode, useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Pressable } from "./button.tsx";
import { cx } from "./cx.ts";
import type { StatusTone } from "./shell.tsx";

export function PaneStrip({ name, state, tone, icon, detail, flat, rail, label, onExpand }: {
  name: string;
  /** The state in words: "Working", "Needs you", "Done". */
  state: string;
  /** Colours the state; "need" tints the whole strip. */
  tone?: StatusTone;
  /** The state's icon: a turning arc while it works, else a dot or circle. */
  icon?: ReactNode;
  /** The last line it wrote, for the tooltip (and the flat strip's line). */
  detail?: string | null;
  /** Lying flat under its neighbour instead of upright beside it. */
  flat?: boolean;
  /** An item of a `PaneRail`: the icon and the name, nothing else. */
  rail?: boolean;
  /** The accessible label; by default the name and the state. */
  label?: string;
  onExpand(): void;
}) {
  const box = useRef<HTMLButtonElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number } | null>(null);
  const show = useCallback(() => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    // Beside an upright strip on its left; above a flat one.
    setTip(flat ? { x: r.left + 12, y: r.top } : { x: r.left, y: r.top + 32 });
  }, [flat]);
  const hide = useCallback(() => setTip(null), []);
  return (
    <>
      <Pressable
        ref={box}
        className={cx("k-strip", flat && "is-flat", rail && "is-rail", tone && `is-${tone}`)}
        aria-expanded={false}
        aria-label={label ?? `${name}, ${state}. Expand`}
        onClick={() => {
          setTip(null);
          onExpand();
        }}
        onPointerEnter={show}
        onPointerLeave={hide}
        onFocus={show}
        onBlur={hide}
      >
        {icon && <span className="k-strip-icon">{icon}</span>}
        <span className="k-strip-name">{name}</span>
        {!rail && (
          <span className="k-strip-state">
            {state}
            {flat && detail ? <span className="k-strip-line"> · {detail}</span> : null}
          </span>
        )}
      </Pressable>
      {tip && createPortal(
        <div
          className={cx("pop", "k-strip-tip", flat && "is-flat")}
          role="tooltip"
          style={{ left: tip.x, top: tip.y }}
        >
          <b>{name} · {state}</b>
          {detail && <span className="k-strip-tip-line">{detail}</span>}
          <span className="k-strip-tip-hint">Click to expand</span>
        </div>,
        document.body,
      )}
    </>
  );
}

/** The rail at the right edge of the pane area that the folded panes
 * (`PaneStrip rail`) collect in; it scrolls when they don't fit. */
export function PaneRail({ label = "Collapsed panes", children }: { label?: string; children: ReactNode }) {
  return (
    <nav className="k-rail" aria-label={label}>
      {children}
    </nav>
  );
}
