// The thread menu in a pane header (#32): settle, archive, pin.

import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import type { PaneMeta, Split, ThreadAction } from "./protocol";
import { splitChoices } from "./split-button";
import { threadChoices } from "./threads";
import { Pressable } from "./ui";

const icons = { settle: "check", archive: "archive", restore: "refresh", pin: "pin", unpin: "pin" } as const;

export function ThreadMenu({
  meta,
  live,
  onAction,
  onChatMove,
  onSplit,
  preview,
  scratch,
}: {
  meta: PaneMeta;
  live: boolean;
  onAction(meta: PaneMeta, action: ThreadAction): void;
  /** Shown for a No folder chat (#111). */
  onChatMove?: (meta: PaneMeta) => void;
  /** Splits the thread's pane (#123); absent where only one pane shows. */
  onSplit?: (split: Split) => void;
  /** A port the thread listens on, to preview or stop previewing (phone, #243). */
  preview?: { label: string; open: boolean; onToggle(): void };
  /** Opens or closes the Scratch tab where there is no button for it (#113). */
  scratch?: { open: boolean; onToggle(): void };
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
      <Pressable
        className="thread-more"
        aria-label="Thread actions"
        title={meta.agent.pinned ? "Thread actions (pinned)" : "Thread actions"}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!live}
        onClick={() => setOpen(!open)}
      >
        <Icon name={meta.agent.pinned ? "pin" : "more"} />
      </Pressable>
      {open && (
        <div className="pop thread-pop" role="menu" aria-label="Thread actions">
          {threadChoices(meta.agent).map((c) => (
            <Pressable
              key={c.action}
              role="menuitem"
              className="pop-o tall"
              disabled={c.disabled}
              onClick={() => {
                setOpen(false);
                onAction(meta, c.action);
              }}
            >
              <Icon name={icons[c.action]} />
              <span className="pop-t">
                <span>{c.label}</span>
                <span className="faint">{c.note}</span>
              </span>
            </Pressable>
          ))}
          {scratch && (
            <Pressable
              role="menuitem"
              className="pop-o tall"
              onClick={() => {
                setOpen(false);
                scratch.onToggle();
              }}
            >
              <Icon name="folder" />
              <span className="pop-t">
                <span>{scratch.open ? "Close scratch" : "Scratch"}</span>
                <span className="faint">temporary files of this thread</span>
              </span>
            </Pressable>
          )}
          {preview && (
            <Pressable
              role="menuitem"
              className="pop-o tall"
              onClick={() => {
                setOpen(false);
                preview.onToggle();
              }}
            >
              <Icon name="globe" />
              <span className="pop-t">
                <span>{preview.open ? "Close the preview" : `Preview ${preview.label}`}</span>
                <span className="faint">a page this thread serves</span>
              </span>
            </Pressable>
          )}
          {onSplit && (
            <>
              <div className="pop-sep" role="separator" />
              {splitChoices.map((c) => (
                <Pressable
                  key={c.split}
                  type="button"
                  role="menuitem"
                  className="pop-o tall"
                  onClick={() => {
                    setOpen(false);
                    onSplit(c.split);
                  }}
                >
                  <Icon name={c.icon} />
                  <span className="pop-t">
                    <span>{c.label}</span>
                    <span className="faint">{c.note}</span>
                  </span>
                </Pressable>
              ))}
            </>
          )}
          {onChatMove && (
            <Pressable
              role="menuitem"
              className="pop-o tall"
              onClick={() => {
                setOpen(false);
                onChatMove(meta);
              }}
            >
              <Icon name="folder" />
              <span className="pop-t">
                <span>Turn into a workspace</span>
                <span className="faint">move the chat's folder out of Chats</span>
              </span>
            </Pressable>
          )}
        </div>
      )}
    </span>
  );
}
