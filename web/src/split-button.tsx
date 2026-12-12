// The split button in a pane header (#123): a new pane beside or below.

import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import type { Split } from "./protocol";
import { Menu, MenuItem, Pressable } from "./ui";

export const splitChoices: { split: Split; label: string; note: string; icon: "split" | "splitDown" }[] = [
  { split: "Horizontal", label: "Split right", note: "a new pane beside this one", icon: "split" },
  { split: "Vertical", label: "Split down", note: "a new pane below this one", icon: "splitDown" },
];

export function SplitButton({
  live,
  keys,
  onSplit,
}: {
  live: boolean;
  /** The shortcut that splits right, for the tooltip. */
  keys?: string;
  onSplit(split: Split): void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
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
    <span className="thread-menu split-menu" ref={box}>
      <Pressable
        type="button"
        className="thread-more split-more"
        aria-label="Split pane"
        title={keys ? `Split pane (${keys} splits right)` : "Split pane"}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!live}
        onClick={() => setOpen(!open)}
      >
        <Icon name="split" />
      </Pressable>
      {open && (
        <Menu className="thread-pop" label="Split pane">
          {splitChoices.map((c) => (
            <MenuItem
              key={c.split}
              icon={<Icon name={c.icon} />}
              note={c.note}
              onClick={() => {
                setOpen(false);
                onSplit(c.split);
              }}
            >
              {c.label}
            </MenuItem>
          ))}
        </Menu>
      )}
    </span>
  );
}
