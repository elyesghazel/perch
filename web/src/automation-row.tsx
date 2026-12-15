// One schedule or watcher as a row of the Automations list (screen 10): what
// starts it, which account runs it in which folder on which model, its
// permission mode, when it runs next and how the last run went, a switch and
// its menu. Pressing the row opens its detail under it: the prompt, Runs in,
// the actions and its runs.

import { type ReactNode, useEffect, useRef } from "react";

import { visible } from "./agent";
import { type Automation, folderName, type Outcome } from "./automation-list.ts";
import { contextTarget, type ContextAction } from "./context-menu";
import { Icon, ProviderMark } from "./icons";
import { AutomationBadge } from "./modes";
import { IconButton, Pressable, ProviderAvatar, StatusTag, Toggle, cx } from "./ui";

export { folderName, nearTime } from "./automation-list.ts";

export function OutcomeTag({ outcome, children, title }: { outcome: Outcome; children?: ReactNode; title?: string }) {
  return (
    <StatusTag
      tone={outcome.tone}
      title={title}
      icon={<Icon name={outcome.icon} className={outcome.spin ? "k-spin" : undefined} />}
    >
      {children}
    </StatusTag>
  );
}

/** The menu a right-click opens, under the "…" button. */
function openMenu(button: HTMLElement) {
  const rect = button.getBoundingClientRect();
  button.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, clientX: Math.max(0, rect.right - 192), clientY: rect.bottom + 4,
  }));
}

export function AutomationRow({
  a, model, provider, color, where, switchDisabled, onEnable, open, onOpen, context, children,
}: {
  a: Automation;
  /** The model its preset runs, by name; the preset's name without one. */
  model: string;
  provider: string | undefined;
  color: string | null | undefined;
  /** Shown instead of the folder name (a schedule's target thread). */
  where?: ReactNode;
  switchDisabled: boolean;
  onEnable(on: boolean): void;
  open: boolean;
  onOpen(open: boolean): void;
  context(): ContextAction[];
  /** The detail, shown while open. */
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Opened from elsewhere (a palette pick): bring it into view.
  useEffect(() => {
    if (open) box.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  const name = visible(a.name);
  return (
    <div
      className={cx("auto-row", a.dim && "is-off", open && "is-open")}
      data-schedule={a.kind === "schedule" ? a.id : undefined}
      data-watcher={a.kind === "watcher" ? a.id : undefined}
      ref={(el) => {
        box.current = el;
        return contextTarget(context)(el);
      }}
    >
      <div className="auto-row-head">
        <Pressable className="auto-row-main" aria-expanded={open} onClick={() => onOpen(!open)}>
          <span className="auto-row-ic" aria-hidden="true">
            <Icon name={a.icon} />
          </span>
          <span className="auto-row-text">
            <b>{name}</b>
            <span className="auto-row-sub">{visible(a.line)}</span>
          </span>
          <span className="auto-row-agent">
            {provider && <ProviderAvatar mark={<ProviderMark provider={provider} />} color={color} size="small" bare />}
            <span className="auto-row-where">
              <span>{where ?? visible(folderName(a.cwd))}</span>
              <span className="auto-row-preset"> · {visible(model)}</span>
            </span>
          </span>
          <span className="auto-row-mode">
            <AutomationBadge mode={a.mode} />
          </span>
          <span className="auto-row-state">
            <span className="auto-row-next">{visible(a.nextLine)}</span>
            <span className="auto-row-last">
              {a.last ? (
                <OutcomeTag outcome={a.last.outcome} title={a.last.title && visible(a.last.title)}>{visible(a.last.text)}</OutcomeTag>
              ) : (
                <span className="faint">{a.never}</span>
              )}
            </span>
          </span>
        </Pressable>
        <Toggle
          className="auto-row-switch"
          aria-label={`${name} on`}
          checked={a.enabled}
          disabled={switchDisabled}
          onChange={(e) => onEnable(e.target.checked)}
        />
        <IconButton className="auto-row-more" label={`Actions for ${name}`} aria-haspopup="menu" onClick={(e) => openMenu(e.currentTarget)}>
          <Icon name="more" />
        </IconButton>
      </div>
      {open && <div className="auto-row-body">{children}</div>}
    </div>
  );
}
