// The thread menu in a pane header (#32): settle, archive, pin.

import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import type { PaneMeta, Split, ThreadAction } from "./protocol";
import { splitChoices } from "./split-button";
import { threadChoices } from "./threads";
import { IconButton, Menu, MenuItem, MenuSeparator } from "./ui";

const icons = { settle: "check", archive: "archive", restore: "refresh", pin: "pin", unpin: "pin" } as const;

export function ThreadMenu({
  meta,
  live,
  onAction,
  onChatMove,
  onSplit,
  onCollapse,
  preview,
  scratch,
  size = "small",
}: {
  meta: PaneMeta;
  live: boolean;
  onAction(meta: PaneMeta, action: ThreadAction): void;
  /** Shown for a No folder chat (#111). */
  onChatMove?: (meta: PaneMeta) => void;
  /** Splits the thread's pane (#123); absent where only one pane shows. */
  onSplit?: (split: Split) => void;
  /** Folds the pane into the rail, the thread running on (#238); absent
   * where it can't fold. */
  onCollapse?: () => void;
  /** A port the thread listens on, to preview or stop previewing (phone, #243). */
  preview?: { label: string; open: boolean; onToggle(): void };
  /** Opens or closes the Scratch tab where there is no button for it (#113). */
  scratch?: { open: boolean; onToggle(): void };
  /** The trigger's size: small in a pane's header, medium in the phone's. */
  size?: "small" | "medium";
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

  if (!meta.agent) return null;
  return (
    <span className="thread-menu" ref={box}>
      <IconButton
        size={size}
        className="thread-more"
        label="Thread actions"
        title={meta.agent.pinned ? "Thread actions (pinned)" : "Thread actions"}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!live}
        onClick={() => setOpen(!open)}
      >
        <Icon name={meta.agent.pinned ? "pin" : "more"} />
      </IconButton>
      {open && (
        <Menu className="thread-pop" label="Thread actions">
          {threadChoices(meta.agent).map((c) => (
            <MenuItem
              key={c.action}
              disabled={c.disabled}
              onClick={() => {
                setOpen(false);
                onAction(meta, c.action);
              }}
              icon={<Icon name={icons[c.action]} />}
              note={c.note}
            >
              {c.label}
            </MenuItem>
          ))}
          {scratch && (
            <MenuItem
              onClick={() => {
                setOpen(false);
                scratch.onToggle();
              }}
              icon={<Icon name="folder" />}
              note="temporary files of this thread"
            >
              {scratch.open ? "Close scratch" : "Scratch"}
            </MenuItem>
          )}
          {preview && (
            <MenuItem
              onClick={() => {
                setOpen(false);
                preview.onToggle();
              }}
              icon={<Icon name="globe" />}
              note="a page this thread serves"
            >
              {preview.open ? "Close the preview" : `Preview ${preview.label}`}
            </MenuItem>
          )}
          {onSplit && (
            <>
              <MenuSeparator />
              {splitChoices.map((c) => (
                <MenuItem
                  key={c.split}
                  onClick={() => {
                    setOpen(false);
                    onSplit(c.split);
                  }}
                  icon={<Icon name={c.icon} />}
                  note={c.note}
                >
                  {c.label}
                </MenuItem>
              ))}
            </>
          )}
          {onCollapse && (
            <MenuItem
              onClick={() => {
                setOpen(false);
                onCollapse();
              }}
              icon={<Icon name="minimize" />}
              note="the thread keeps running"
            >
              Collapse pane
            </MenuItem>
          )}
          {onChatMove && (
            <MenuItem
              onClick={() => {
                setOpen(false);
                onChatMove(meta);
              }}
              icon={<Icon name="folder" />}
              note="move the chat's folder out of Chats"
            >
              Turn into a workspace
            </MenuItem>
          )}
        </Menu>
      )}
    </span>
  );
}
