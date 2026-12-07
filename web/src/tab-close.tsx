// Closing a thread tab in the pane head (#149): finished (Settle) or only
// out of sight (Archive). Cancel or Esc leaves the thread as it is.

import { useEffect } from "react";
import { createPortal } from "react-dom";
import type { PaneMeta, ThreadAction } from "./protocol";
import { closeChoices } from "./threads";
import { useThreadTitle } from "./thread-titles";
import { Button, Dialog } from "./ui";

export function TabClose({ meta, live, onPick, onCancel }: {
  meta: PaneMeta;
  live: boolean;
  onPick(action: ThreadAction): void;
  onCancel(): void;
}) {
  const title = useThreadTitle()(meta);
  const choices = meta.agent ? closeChoices(meta.agent) : [];
  const ready = choices.some((c) => !c.disabled);
  // Esc closes this and nothing behind it (an open chat stops its turn on Esc).
  useEffect(() => {
    const esc = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onCancel();
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [onCancel]);
  // On the body, not in the tab strip: the pane head is nowrap, clips and
  // is a size container, which the dialog would inherit.
  return createPortal(
    <Dialog label={`Close ${title}`} title={<span className="tab-close-h">Close “{title}”?</span>} size="small" onClose={onCancel}
      className="tab-close">
      <p className="tab-close-text">
        {choices.map((c) => <span key={c.action}><b>{c.label}</b> {c.note}. </span>)}
      </p>
      {!ready && <p className="tab-close-wait">Wait until the thread is idle.</p>}
      <div className="dialog-actions">
        <Button variant="quiet" autoFocus={!ready} onClick={onCancel}>Cancel</Button>
        {[...choices].reverse().map((c) => (
          <Button key={c.action} variant={c.action === "settle" ? "primary" : "secondary"}
            autoFocus={c.action === "settle" && !c.disabled}
            disabled={!live || c.disabled} onClick={() => onPick(c.action)}>
            {c.label}
          </Button>
        ))}
      </div>
    </Dialog>,
    document.body,
  );
}
