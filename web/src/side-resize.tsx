// The sidebar's edge: drag it, use the arrow keys, or double-click to reset.

import { useCallback, useEffect, useRef, useState } from "react";
import { SIDE_DEFAULT, SIDE_MAX, SIDE_MIN, clampSide, readSide, sideKey } from "./side-size";

const KEY = "perch.sidebar.size";

export function useSideSize() {
  const [size, setSize] = useState(() => {
    try {
      return readSide(localStorage.getItem(KEY));
    } catch {
      return readSide(null);
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(size));
    } catch {
      // Not saved; still applied for this page.
    }
  }, [size]);
  const setWidth = useCallback((width: number) => setSize((s) => ({ ...s, width })), []);
  const toggle = useCallback(() => setSize((s) => ({ ...s, hidden: !s.hidden })), []);
  return { ...size, setWidth, toggle };
}

export function SideEdge({ width, onWidth }: { width: number; onWidth(width: number): void }) {
  // The width under the pointer. It goes straight to the style while the drag
  // lasts, so the app does not render on every move.
  const drag = useRef<number | null>(null);

  function end() {
    if (drag.current !== null) onWidth(drag.current);
    drag.current = null;
  }

  return (
    <div
      className="side-edge"
      role="separator"
      aria-orientation="vertical"
      aria-label="Sidebar width"
      aria-valuemin={SIDE_MIN}
      aria-valuemax={SIDE_MAX}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const edge = event.currentTarget;
        if (!edge.hasPointerCapture(event.pointerId)) return;
        const body = edge.parentElement!;
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        drag.current = clampSide((event.clientX - body.getBoundingClientRect().left) / rem);
        body.style.setProperty("--side-w", `${drag.current}rem`);
      }}
      onLostPointerCapture={end}
      onDoubleClick={() => onWidth(SIDE_DEFAULT)}
      onKeyDown={(event) => {
        const next = event.altKey || event.ctrlKey || event.metaKey ? null : sideKey(width, event.key);
        if (next === null) return;
        event.preventDefault();
        onWidth(next);
      }}
    />
  );
}
