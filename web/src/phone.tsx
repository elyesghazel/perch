// Below 720 px: five tabs (Overview, Threads, Inbox, Automations, Usage), and one
// thread or terminal at a time with a key bar for the keys a phone keyboard lacks.

import { type ReactNode, type PointerEvent as ReactPointerEvent, useRef, useState } from "react";
import { Icon, type IconName } from "./icons";
import { activity, activityLabel } from "./model";
import { PaneBox, type PaneHost, PaneThreadMenu } from "./panes";
import { portLabel, usePanePreview } from "./port-preview";
import type { PaneId, PaneMeta } from "./protocol";
import { SubagentSheet, SwitcherButton } from "./subagent-sheet";
import { type SubagentFamily, familySize } from "./threads";
import { ThreadModeBadge } from "./modes";
import { useThreadTitle } from "./thread-titles";
import { emptyTerminalActions, showBackArrow, showTabBar } from "./phone-chrome";
import { Button, EmptyState, IconButton, Pressable } from "./ui";

export type PhoneView = "newtask" | "home" | "inbox" | "overview" | "watchers" | "usage" | "agents" | "search" | "term";

interface PhoneProps {
  view: PhoneView;
  onView(view: PhoneView): void;
  env: string;
  /** The sidebar's groups, shown under the Agents tab (#99). */
  sidebar: ReactNode;
  inboxCount: number;
  wsId: number | null;
  focused: PaneId | null;
  current: PaneMeta | undefined;
  /** The threads linked to the current one (`subagentFamily`, #243), and the
   * panes by id for its parent line. */
  family?: SubagentFamily;
  parent?: PaneMeta;
  /** The current workspace's name, for the terminal header. */
  wsLabel?: string;
  host: PaneHost;
  ctrl: boolean;
  onCtrl(armed: boolean): void;
  onKey(key: Key): void;
  onOpen(pane: PaneId): void;
  home: ReactNode;
  newTask: ReactNode;
  inbox: ReactNode;
  /** The usage pill (#65), with its popover. */
  usage?: ReactNode;
  overview: ReactNode;
  watchers: ReactNode;
  /** The Usage page (#220). */
  usagePage: ReactNode;
  search: ReactNode;
  /** The open diff panel (#41), shown over the terminal. */
  diff?: ReactNode;
  /** The Scratch tab entry in the thread menu (#113); absent without it. */
  scratch?: { open: boolean; onToggle(): void };
  onPalette(): void;
  onSettings(): void;
  banners: ReactNode;
  dialogs: ReactNode;
}

export type Key = "esc" | "tab" | "up" | "down" | "left" | "right" | "enter";

const keys: { key: Key; label: string; aria: string }[] = [
  { key: "esc", label: "Esc", aria: "Escape" },
  { key: "tab", label: "Tab", aria: "Tab" },
  { key: "left", label: "←", aria: "Left arrow" },
  { key: "down", label: "↓", aria: "Down arrow" },
  { key: "up", label: "↑", aria: "Up arrow" },
  { key: "right", label: "→", aria: "Right arrow" },
  { key: "enter", label: "↵", aria: "Enter" },
];

/** Keep the on-screen keyboard up: key bar taps must not move focus. */
const keepFocus = (event: ReactPointerEvent) => event.preventDefault();

export function Phone(props: PhoneProps) {
  const titleOf = useThreadTitle();
  const { view, current } = props;
  // The redesign's tabs (#162), and Usage (#220). New task and History open from the
  // Threads header, a thread from its row.
  const tabs: { id: PhoneView; label: string; icon: IconName; count?: number }[] = [
    { id: "home", label: "Home", icon: "grid", count: props.inboxCount },
    { id: "agents", label: "Threads", icon: "chat" },
    { id: "inbox", label: "Inbox", icon: "inbox", count: props.inboxCount },
    { id: "watchers", label: "Automations", icon: "bolt" },
    { id: "usage", label: "Usage", icon: "chart" },
  ];
  const state = current ? activity(current) : "idle";
  const titles: Record<PhoneView, string> = {
    home: "Home",
    newtask: "New task",
    inbox: "Inbox",
    overview: "Overview",
    watchers: "Automations",
    usage: "Usage",
    agents: "Threads",
    search: "History",
    term: "Terminal",
  };
  const title = current ? titleOf(current) : "";
  const [switching, setSwitching] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // The port preview lives here, not in the pane: the header and the sheet
  // offer it on a phone.
  const shown = view === "term" && !!current && !props.diff;
  const preview = usePanePreview(current?.id ?? -1, props.host.agents.ports, props.host.agents.live && shown, root);
  const ports = preview.ports?.ports ?? [];
  const port = ports.length > 0 || preview.open !== null
    ? {
        label: portLabel(ports.find((p) => p.port === (preview.open ?? ports[0]?.port)) ?? { port: preview.open ?? 0, name: "" }),
        open: preview.open !== null,
        onToggle: preview.toggle,
      }
    : undefined;
  const family = current?.agent ? props.family : undefined;
  const linked = !!family && familySize(family) > 0;
  // A chat's workspace is often named after the thread: no second line then.
  const subtitle = current ? [props.wsLabel, current.branch].filter(Boolean).join(" / ") || current.cwd || "" : "";
  const where = subtitle.trim() === title.trim() ? "" : subtitle;
  const menu = (
    <IconButton className="menu" aria-label="Commands" onClick={props.onPalette}>
      <Icon name="search" />
    </IconButton>
  );
  return (
    <div className={`phone view-${view}`} ref={root}>
      {current && showBackArrow(view, true) ? (
        <header className="ph-head ph-head-term">
          <IconButton aria-label="Back to threads" onClick={() => props.onView("agents")}>
            <Icon name="back" />
          </IconButton>
          <div className="ph-title-s">
            {linked && family && !props.diff ? (
              <SwitcherButton title={<>{title} <ThreadModeBadge agent={current.agent} /></>} family={family} current={current.id}
                onOpen={() => setSwitching(true)} />
            ) : (
              <b>
                {title} <ThreadModeBadge agent={current.agent} />
              </b>
            )}
            {linked && props.parent ? (
              <Pressable className="ph-up" onClick={() => props.onOpen(props.parent!.id)}>
                ↑ {titleOf(props.parent)}
              </Pressable>
            ) : (
              where && <span>{where}</span>
            )}
          </div>
          <span className={`pill ${state}`}>{activityLabel[state]}</span>
          {menu}
          <PaneThreadMenu meta={current} host={props.host} preview={!linked ? port : undefined} scratch={props.scratch} />
        </header>
      ) : (
        <header className="ph-head">
          <span className="ph-title">{titles[view]}</span>
          {view === "inbox" && props.inboxCount > 0 && <span className="count">{props.inboxCount}</span>}
          <span className="spacer" />
          {view === "agents" ? (
            <>
              <IconButton aria-label="History" title="Search old threads" onClick={() => props.onView("search")}>
                <Icon name="clock" />
              </IconButton>
              {menu}
              <Button variant="primary" className="ph-new" onClick={() => props.onView("newtask")}>
                <Icon name="plus" />
                New
              </Button>
            </>
          ) : (
            <>
              {props.usage}
              {menu}
              <IconButton aria-label="Settings" title={`Settings on ${props.env}`} onClick={props.onSettings}>
                <Icon name="gear" />
              </IconButton>
            </>
          )}
        </header>
      )}
      {props.banners}

      {view === "home" && props.home}
      {view === "newtask" && props.newTask}
      {view === "inbox" && props.inbox}
      {view === "overview" && props.overview}
      {view === "watchers" && props.watchers}
      {view === "usage" && props.usagePage}
      {view === "search" && props.search}

      {view === "agents" && <div className="phone-agents">{props.sidebar}</div>}
      {view === "term" && props.diff}
      {view === "term" && !props.diff && (
        <div className="phone-term">
          {current ? (
            <>
              <PaneBox
                key={current.id}
                pane={current.id}
                meta={current}
                focused
                host={props.host}
                onFocus={() => {}}
                bare
                preview={preview}
              />
              {!current.agent && (
              <div className="keybar" role="toolbar" aria-label="Terminal keys">
                <Pressable
                  className={`key${props.ctrl ? " armed" : ""}`}
                  aria-pressed={props.ctrl}
                  onPointerDown={keepFocus}
                  onClick={() => props.onCtrl(!props.ctrl)}
                >
                  Ctrl
                </Pressable>
                {keys.map((k) => (
                  <Pressable
                    key={k.key}
                    className="key"
                    aria-label={k.aria}
                    onPointerDown={keepFocus}
                    onClick={() => props.onKey(k.key)}
                  >
                    {k.label}
                  </Pressable>
                ))}
              </div>
              )}
            </>
          ) : (
            <EmptyState title="No thread open"
              action={
                <div className="ph-empty-actions">
                  {emptyTerminalActions.map((a) => (
                    <Button key={a.view} variant={a.primary ? "primary" : undefined} onClick={() => props.onView(a.view)}>{a.label}</Button>
                  ))}
                </div>
              }>
              Pick a thread to see its terminal, or start a new task.
            </EmptyState>
          )}
        </div>
      )}
      {showTabBar(view, !!current) && (
        <nav className="ph-tabs" aria-label="Views">
          {tabs.map((tab) => (
            <Pressable
              key={tab.id}
              data-view={tab.id}
              className={view === tab.id ? "active" : undefined}
              aria-current={view === tab.id ? "page" : undefined}
              onClick={() => props.onView(tab.id)}
            >
              <span className="ph-tab-ic">
                <Icon name={tab.icon} />
                {tab.count ? <span className="count">{tab.count}</span> : null}
              </span>
              {tab.label}
            </Pressable>
          ))}
        </nav>
      )}
      {switching && linked && family && current && (
        <SubagentSheet
          family={family}
          current={current.id}
          live={props.host.agents.live}
          accounts={props.host.agents.accounts}
          port={port}
          onOpen={props.onOpen}
          onAction={props.host.agents.thread}
          onClose={() => setSwitching(false)}
        />
      )}
      {props.dialogs}
    </div>
  );
}

/** What a key bar key sends, with a sticky Ctrl applied. */
export function keyBytes(key: Key, ctrl: boolean, arrow: (dir: "A" | "B" | "C" | "D", ctrl: boolean) => string) {
  switch (key) {
    case "esc":
      return "\x1b";
    case "tab":
      return "\t";
    case "enter":
      return "\r";
    case "up":
      return arrow("A", ctrl);
    case "down":
      return arrow("B", ctrl);
    case "right":
      return arrow("C", ctrl);
    case "left":
      return arrow("D", ctrl);
  }
}

/** Ctrl plus a typed character, as a terminal sends it. */
export function ctrlChar(data: string): string | null {
  if (data.length !== 1) return null;
  const code = data.toUpperCase().charCodeAt(0);
  if (code >= 0x40 && code <= 0x5f) return String.fromCharCode(code & 0x1f);
  if (data === " ") return "\x00";
  if (data === "?") return "\x7f";
  return null;
}
