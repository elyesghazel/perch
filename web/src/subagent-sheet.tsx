// The phone's thread switcher (#243): the header title as a button that opens
// a bottom sheet with the threads linked to this one. Only those: the root,
// the threads spawned from it (nested under their parent) and the provider's
// own sub-agents. Threads that merely share the folder are not listed.

import { type ReactNode, useCallback, useState } from "react";
import { Icon } from "./icons";
import { type Activity, activity, activityLabel } from "./model";
import type { Account } from "./model-choice";
import { TabMark } from "./panes";
import type { PaneId, PaneMeta, SubAgent, ThreadAction } from "./protocol";
import { TabClose } from "./tab-close";
import { type SubagentFamily, closeChoices, familySize } from "./threads";
import { useThreadTitle } from "./thread-titles";
import { visible } from "./visible";
import { IconButton, Pressable, Sheet } from "./ui";

const subLabel: Record<SubAgent["state"], string> = { working: "working", done: "done", failed: "failed", unknown: "unknown" };
const subClass: Record<SubAgent["state"], string> = { working: "working", done: "done", failed: "failed", unknown: "idle" };

/** Whether another thread of the family wants you: the amber dot on the count. */
export function familyNeeds(family: SubagentFamily, current: PaneId): boolean {
  return family.rows.some((r) => r.pane.id !== current && activity(r.pane) === "needs");
}

/** The header's title as a button: the title, ▾ and the count of sub-agents. */
export function SwitcherButton({ title, family, current, onOpen }: {
  title: ReactNode;
  family: SubagentFamily;
  current: PaneId;
  onOpen(): void;
}) {
  const needs = familyNeeds(family, current);
  return (
    <Pressable className="ph-switch" aria-haspopup="dialog" onClick={onOpen}>
      <b>{title}</b>
      <Icon name="chevDown" />
      <span className="count ph-switch-n">
        {familySize(family)}
        {needs && <i className="ph-switch-need" aria-hidden="true" />}
      </span>
      <span className="sr">sub-agents{needs ? ", one needs you" : ""}</span>
    </Pressable>
  );
}

export interface SheetPort {
  label: string;
  open: boolean;
  onToggle(): void;
}

export function SubagentSheet({ family, current, live, accounts, port, onOpen, onAction, onClose }: {
  family: SubagentFamily;
  current: PaneId;
  live: boolean;
  accounts?: Account[];
  /** The port preview, as the last row. */
  port?: SheetPort;
  onOpen(pane: PaneId): void;
  onAction?: (meta: PaneMeta, action: ThreadAction) => void;
  onClose(): void;
}) {
  const titleOf = useThreadTitle();
  const [closing, setClosing] = useState<PaneMeta | null>(null);
  const cancel = useCallback(() => setClosing(null), []);
  const root = family.rows[0]?.pane;
  function pick(meta: PaneMeta, action: ThreadAction) {
    setClosing(null);
    // Closing the thread on show goes up to its parent first.
    const up = meta.id === current ? (meta.parent ?? root?.id ?? null) : null;
    onAction?.(meta, action);
    if (up !== null && up !== meta.id) onOpen(up);
    onClose();
  }
  return (
    <>
      <Sheet label="Threads linked to this one" title="Threads" onClose={onClose}>
        {family.rows.map(({ pane, depth }) => {
          const on = pane.id === current;
          const s: Activity = activity(pane);
          const title = titleOf(pane);
          const model = pane.agent?.model ? visible(pane.agent.model_name ?? pane.agent.model) : "";
          const canClose = onAction && depth > 0 && pane.agent && closeChoices(pane.agent).length > 0;
          return (
            <div key={pane.id} className={`sheet-row${on ? " is-on" : ""}`} style={{ paddingLeft: `calc(var(--s-2) + ${depth} * var(--s-4))` }}>
              <Pressable className="sheet-row-main" aria-current={on ? "page" : undefined} onClick={() => (on ? onClose() : (onOpen(pane.id), onClose()))}>
                <TabMark meta={pane} accounts={accounts} />
                <span className="sheet-row-t">
                  <span className="sheet-row-title">{title}</span>
                  {model && <span className="faint">{model}</span>}
                </span>
                <span className={`pill ${s}`}>{on ? "here" : activityLabel[s]}</span>
              </Pressable>
              {canClose && (
                <IconButton size="small" label={`Close ${title}`} disabled={!live} onClick={() => setClosing(pane)}>
                  <Icon name="x" />
                </IconButton>
              )}
            </div>
          );
        })}
        {family.provider.map((sub) => (
          <div key={sub.id} className="sheet-row is-read" style={{ paddingLeft: `calc(var(--s-2) + ${(family.rows.find((r) => r.pane.id === current)?.depth ?? 0) + 1} * var(--s-4))` }}>
            <span className="sheet-row-main">
              <Icon name="chat" />
              <span className="sheet-row-t">
                <span className="sheet-row-title">{visible(sub.title)}</span>
                <span className="faint">inside this thread</span>
              </span>
              <span className={`pill ${subClass[sub.state]}`}>{subLabel[sub.state]}</span>
            </span>
          </div>
        ))}
        {port && (
          <div className="sheet-row">
            <Pressable className="sheet-row-main" aria-pressed={port.open} onClick={() => (port.onToggle(), onClose())}>
              <Icon name="globe" />
              <span className="sheet-row-t">
                <span className="sheet-row-title">{port.open ? "Close the preview" : `Preview ${port.label}`}</span>
              </span>
            </Pressable>
          </div>
        )}
      </Sheet>
      {closing && <TabClose meta={closing} live={live} onPick={(action) => pick(closing, action)} onCancel={cancel} />}
    </>
  );
}
