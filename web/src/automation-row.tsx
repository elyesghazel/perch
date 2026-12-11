// One schedule or watcher as a row of the Automations list (screen 10): what
// starts it, which account runs it in which folder, its permission mode, when
// it runs next and how the last run went, a switch and its menu. Pressing the
// row opens its detail under it: the prompt, Runs in, the actions and its runs.

import { type ReactNode, useEffect, useRef } from "react";

import { contextTarget, type ContextAction } from "./context-menu";
import { Icon, type IconName, ProviderMark } from "./icons";
import { AutomationBadge } from "./modes";
import { IconButton, Pressable, ProviderAvatar, StatusTag, type StatusTone, Toggle, cx } from "./ui";

/** The last part of a folder path, for "harbor · claude-work". */
export function folderName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

const DAY = 24 * 60 * 60 * 1000;

function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** A time near now as people say it: "14:01", "tomorrow 07:30", "Fri 16:00",
 * "last night 02:04" stays "02:04"; further away the date. */
export function nearTime(ms: number, now = Date.now()): string {
  const time = new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((dayStart(ms) - dayStart(now)) / DAY);
  if (days === 0) return time;
  if (days === 1) return `tomorrow ${time}`;
  if (days === -1) return `yesterday ${time}`;
  if (Math.abs(days) < 7) return `${new Date(ms).toLocaleDateString([], { weekday: "short" })} ${time}`;
  return new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** How a run or item went, as a status word with its icon. */
export interface Outcome {
  tone: StatusTone;
  icon: IconName;
  word: string;
  spin?: boolean;
}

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
  kind, id, icon, title, sub, preset, provider, color, cwd, where, mode, next, last, enabled, switchDisabled, onEnable,
  open, onOpen, context, children,
}: {
  kind: "schedule" | "watcher";
  id: number;
  icon: IconName;
  title: string;
  /** When or on what it starts, in one line. */
  sub: ReactNode;
  preset: string;
  provider: string | undefined;
  color: string | null | undefined;
  cwd: string;
  /** Shown instead of the folder name (a schedule's target thread). */
  where?: ReactNode;
  mode: string | null | undefined;
  /** First line of the state column: "Next 02:00", "Checks every 2 min". */
  next: ReactNode;
  /** Second line: how the last run went. */
  last: ReactNode;
  enabled: boolean;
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
  return (
    <div
      className={cx("auto-row", !enabled && "is-off", open && "is-open")}
      data-schedule={kind === "schedule" ? id : undefined}
      data-watcher={kind === "watcher" ? id : undefined}
      ref={(el) => {
        box.current = el;
        return contextTarget(context)(el);
      }}
    >
      <div className="auto-row-head">
        <Pressable className="auto-row-main" aria-expanded={open} onClick={() => onOpen(!open)}>
          <span className="auto-row-ic" aria-hidden="true">
            <Icon name={icon} />
          </span>
          <span className="auto-row-text">
            <b>{title}</b>
            <span className="auto-row-sub">{sub}</span>
          </span>
          <span className="auto-row-agent">
            {provider && <ProviderAvatar mark={<ProviderMark provider={provider} />} color={color} size="small" />}
            <span className="auto-row-where">
              <span>{where ?? folderName(cwd)}</span>
              <span className="auto-row-preset"> · {preset}</span>
            </span>
          </span>
          <span className="auto-row-mode">
            <AutomationBadge mode={mode} ask />
          </span>
          <span className="auto-row-state">
            <span className="auto-row-next">{next}</span>
            <span className="auto-row-last">{last}</span>
          </span>
        </Pressable>
        <Toggle
          className="auto-row-switch"
          aria-label={`${title} on`}
          checked={enabled}
          disabled={switchDisabled}
          onChange={(e) => onEnable(e.target.checked)}
        />
        <IconButton className="auto-row-more" label={`Actions for ${title}`} aria-haspopup="menu" onClick={(e) => openMenu(e.currentTarget)}>
          <Icon name="more" />
        </IconButton>
      </div>
      {open && <div className="auto-row-body">{children}</div>}
    </div>
  );
}
