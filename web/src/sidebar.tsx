// Sidebar (#162, #316): the places (Overview, Automations, Usage), New task, one
// thread list grouped by project, with Home pinned on top while it is on,
// folder or not at all (variant C rows: two lines while a thread wants you,
// one once seen) with helpers nested under their thread, rooms, and the
// settings gear and archived threads at the bottom.

import { type DragEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { visible } from "./agent";
import { type ContextAction, contextTarget } from "./context-menu";
import { Icon, type IconName, Logo, ProviderMark } from "./icons";
import { providerHint } from "./provider-hint";
import { ContextHint } from "./meters";
import { type Activity, type ProjectView, type WorkspaceView, activity, activityLabel, shortTime } from "./model";
import type { Account } from "./model-choice";
import { ThreadModeBadge } from "./modes";
import type { PaneId, PaneMeta, SubAgent, WorkspaceMeta } from "./protocol";
import { panePreview } from "./preview";
import { PrBadge, type PrInfo } from "./ship";
import {
  GROUP_BY,
  type ListGroup,
  type ListPrefs,
  SORT_BY,
  type ThreadItem,
  ago,
  helpersOpen,
  lastActive,
  readPrefs,
  subHelpers,
  threadList,
  toggleKey,
} from "./side-list";
import type { RoomRow } from "./side-rows";
import { workspaceName } from "./side-tree";
import { PANE_DRAG, dragged } from "./splits";
import { useThreadTitle } from "./thread-titles";
import { petsNeeding, threadPets } from "./pets";
import { ThreadPets } from "./pet-strip";
import { AccountDot, Button, GroupRow, IconButton, MachinePill, Menu, MenuItem, MenuLabel, MenuSeparator, RowButton, SectionLabel, SideAction, StatusTag, type StatusTone, ThreadRow, EmptyState } from "./ui";

/** The last two folders of a path: "~/src/perch" stays, "/a/b/c/d" is "…/c/d". */
export function shortPath(path: string): string {
  const parts = path.replace(/\/+$/, "").split("/");
  return parts.length > 3 ? `…/${parts.slice(-2).join("/")}` : path;
}

export type DeskView = "newtask" | "overview" | "home" | "panes" | "watchers" | "search" | "usage" | "pets";

/** A round avatar whose ring shows the state: amber needs you, a turning
 * warm arc while working, a closed green ring when done, red after a failed
 * exit, dashed while parked. The provider's mark for agent panes, a prompt
 * for terminals. */
/** `label` names the mark where no text beside it does. */
export function Avatar({ pane, state, label }: { pane: PaneMeta; state?: Activity; label?: string }) {
  const s = state ?? activity(pane);
  const failed = s === "exited" && pane.exited !== null && pane.exited !== 0;
  return (
    <span
      className={`av ${s}${failed ? " err" : ""}`}
      data-p={pane.agent?.provider}
      role={label ? "img" : undefined}
      aria-label={label}
      title={label}
      aria-hidden={label ? undefined : true}
    >
      {pane.agent ? <ProviderMark provider={pane.agent.provider} /> : <Icon name="term" />}
    </span>
  );
}


export interface SidebarProps {
  /** The machine this page is attached to, shown first (machines first). */
  env: string;
  live: boolean;
  projects: ProjectView[];
  view: DeskView;
  focused: PaneId | null;
  /** Thread rows can be dragged onto a pane edge (#123). */
  dragThreads?: boolean;
  threadContext(pane: PaneMeta): ContextAction[];
  workspaceContext(ws: WorkspaceMeta): ContextAction[];
  onWorkspace(ws: number): void;
  onPane(ws: number, pane: PaneId): void;
  archived: PaneMeta[];
  onRestore(pane: PaneMeta): void;
  /** What needs you, as Overview's Needs you counts it (`needsYou`). */
  needs: number;
  /** The Home assistant, pinned on top of the threads while it is on. */
  home?: HomeRow;
  onView(view: DeskView): void;
  onNewTask(): void;
  /** The next scheduled run, as a short time, for the Automations row. */
  nextRun?: string;
  /** The Usage row's note: the limit ring and percent; absent without usage. */
  usage?: ReactNode;
  /** The agent presets, for each thread's account colour. */
  accounts?: Account[];
  /** Threads with profiles in them; null when the daemon has no rooms. */
  rooms: RoomRow[] | null;
  /** The Pets place's note ("2 at work"); undefined with a daemon without pets. */
  pets?: string;
  onNewRoom(): void;
  /** Shortcut label for the New task row. */
  keys?: { newTask: string };
  onSettings(): void;
  /** Connections attached to the daemon; null when it does not say. */
  clients: number | null;
  /** Extra footer content: the connection state, enabling notifications. */
  footer?: ReactNode;
  /** The desktop app's environments side by side, instead of the one name. */
  machines?: ReactNode;
  /** Pull requests seen per workspace (#83). */
  prs?: Record<number, PrInfo>;
}

/** The pinned Home row: opens the Home thread, and calls it. */
export interface HomeRow {
  /** Its thread or screen is open. */
  open: boolean;
  onOpen(): void;
  /** Call Home; absent where calls can't be made. */
  onCall?(): void;
  /** The shortcut that calls Home. */
  callKeys?: string;
}

export function Sidebar(props: SidebarProps) {
  // Everything Overview lists under Needs you: the one count (#318).
  const waiting = props.needs;
  const { view } = props;
  return (
    <aside className="sidebar">
      {props.machines ?? (
        <div className="mx" aria-label="Machine">
          <MachinePill
            current
            dot={<span className={`sd ${props.live ? "done" : "needs"}`} />}
            name={props.env}
            title={props.live ? `Attached to ${props.env}` : `${props.env}: not connected`}
          />
        </div>
      )}
      {/* The places (#316), then New task heading the thread list. */}
      <nav className="side-places" aria-label="Places">
        <SideAction icon={<Icon name="grid" />} label="Overview" current={view === "overview"} data-view="overview"
          count={waiting} countLabel={`${waiting} waiting on you`} onClick={() => props.onView("overview")} />
        {props.pets !== undefined && (
          <SideAction icon={<Icon name="users" />} label="Pets" current={view === "pets"} data-view="pets"
            note={props.pets || undefined} onClick={() => props.onView("pets")} />
        )}
        <SideAction icon={<Icon name="bolt" />} label="Automations" current={view === "watchers"} data-view="watchers"
          note={props.nextRun ? `next ${props.nextRun}` : undefined} onClick={() => props.onView("watchers")} />
        {props.usage && (
          <SideAction icon={<Icon name="chart" />} label="Usage" current={view === "usage"} data-view="usage"
            note={props.usage} onClick={() => props.onView("usage")} />
        )}
      </nav>
      {/* Overview's own composer is the new task box there. */}
      {view !== "overview" && (
        <SideAction
          strong
          className="side-new"
          icon={<Icon name="plus" />}
          label="New task"
          keys={props.keys?.newTask}
          data-view="newtask"
          current={view === "newtask"}
          onClick={props.onNewTask}
        />
      )}
      <div className="side-scroll">
        <ThreadList {...props} />
        {/* Only once there is a room (#323): Search makes the first one. */}
        {props.rooms && props.rooms.length > 0 && (
          <Rooms
            rooms={props.rooms}
            focused={view === "panes" ? props.focused : null}
            onPane={props.onPane}
            onNew={props.onNewRoom}
            context={props.threadContext}
          />
        )}
      </div>
      <SideFoot {...props} />
    </aside>
  );
}

/** Home on top of the threads: pinned, with Call in its row. */
function PinnedHome({ home }: { home: HomeRow }) {
  return (
    <div className={`side-home${home.onCall ? " has-call" : ""}`}>
      <ThreadRow
        className="side-home-row"
        title={
          <span className="side-home-t">
            <Logo />
            Home
          </span>
        }
        hint="Home assistant, pinned"
        selected={home.open}
        onClick={home.onOpen}
      />
      <span className="side-home-end">
        {home.onCall && (
          <IconButton size="small" className="side-home-call" label={home.callKeys ? `Call Home (${home.callKeys})` : "Call Home"}
            onClick={home.onCall}>
            <Icon name="waveform" />
          </IconButton>
        )}
        <span className="side-home-pin" title="Pinned" aria-hidden="true">
          <Icon name="pin" />
        </span>
      </span>
    </div>
  );
}

const PREFS_KEY = "perch.sidebar.list";

/** Grouping, sorting, closed groups and helper lists, kept in this browser. */
function useListPrefs(): [ListPrefs, (change: (prefs: ListPrefs) => ListPrefs) => void] {
  const [prefs, setPrefs] = useState<ListPrefs>(() => {
    try {
      return readPrefs(localStorage.getItem(PREFS_KEY));
    } catch {
      return readPrefs(null);
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Not saved; the list still follows the choice on this page.
    }
  }, [prefs]);
  return [prefs, setPrefs];
}

/** A floating list that Esc or a press elsewhere closes. */
function useDismiss(open: boolean, close: () => void) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !box.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", away);
    };
  }, [open, close]);
  return box;
}

interface RowLook {
  tone: StatusTone;
  icon: IconName;
  word: string;
  spin?: boolean;
}

/** How a thread's state reads in its row. Null: a quiet, seen row. */
function rowLook(pane: PaneMeta, state: Activity): RowLook | null {
  switch (state) {
    case "needs":
      return { tone: "need", icon: "needCircle", word: "Needs you" };
    case "working":
      return { tone: "work", icon: "arc", word: "Working", spin: true };
    case "done":
      return { tone: "done", icon: "doneCircle", word: "Done" };
    case "exited":
      return pane.exited !== null && pane.exited !== 0 ? { tone: "bad", icon: "failCircle", word: "Failed" } : null;
    default:
      return null;
  }
}

/** Who of a thread's pets waits on the user, as the row's hint says it. */
function petsNeedHint(names: string[]): string {
  return `${names.map(visible).join(", ")} ${names.length === 1 ? "needs" : "need"} you`;
}

const subLook: Record<SubAgent["state"], RowLook | null> = {
  working: { tone: "work", icon: "arc", word: "Working", spin: true },
  done: { tone: "done", icon: "doneCircle", word: "Done" },
  failed: { tone: "bad", icon: "failCircle", word: "Failed" },
  unknown: null,
};

function Tag({ look, word = true }: { look: RowLook; word?: boolean }) {
  return (
    <StatusTag tone={look.tone} icon={<Icon name={look.icon} className={look.spin ? "k-spin" : undefined} />} title={word ? undefined : look.word}>
      {word ? look.word : <span className="sr">{look.word}</span>}
    </StatusTag>
  );
}

function dragRow(pane: PaneId) {
  return {
    draggable: true,
    onDragStart(event: DragEvent<HTMLButtonElement>) {
      dragged.pane = pane;
      event.dataTransfer.setData(PANE_DRAG, String(pane));
      event.dataTransfer.effectAllowed = "move";
    },
    onDragEnd() {
      dragged.pane = null;
    },
  };
}

function groupIcon(group: ListGroup): IconName {
  return group.kind === "nofolder" ? "chat" : group.kind === "repo" ? "folder" : "folder";
}

/** The one thread list (#162), with its grouping and sorting menu. */
function ThreadList(props: SidebarProps) {
  const { projects, focused, view, onPane, prs } = props;
  const [prefs, setPrefs] = useListPrefs();
  const [menu, setMenu] = useState(false);
  const [openSettled, setOpenSettled] = useState<Set<string>>(() => new Set());
  const menuBox = useDismiss(menu, () => setMenu(false));
  const titleOf = useThreadTitle();
  const now = Date.now();
  const groups = threadList(projects, { group: prefs.group, sort: prefs.sort, state: activity, title: titleOf });
  const colorOf = (pane: PaneMeta) =>
    props.accounts?.find((a) => a.preset === pane.agent?.preset && a.provider === pane.agent?.provider)?.color ?? null;
  const current = (pane: PaneMeta) => view === "panes" && pane.id === focused;
  // Without groups, a thread's menu also carries its folder's actions.
  const rowContext = (t: ThreadItem) => () =>
    prefs.group === "none" ? [...props.threadContext(t.pane), ...props.workspaceContext(t.ws.ws)] : props.threadContext(t.pane);

  const mark = (pane: PaneMeta) =>
    pane.agent ? <ProviderMark provider={pane.agent.provider} /> : <Icon name="term" />;

  const subs = (t: ThreadItem, depth: number): ReactNode => {
    const native = t.pane.agent?.subagents ?? [];
    const helpers = subHelpers(t);
    const total = helpers.length + native.length;
    if (total === 0) return null;
    const states = [
      ...helpers.map((h) => ({ state: activity(h.pane) })),
      ...native.map((n) => ({ state: n.state === "failed" ? ("failed" as const) : n.state })),
    ];
    const open = helpersOpen(t.pane, states, prefs.subs);
    const busy = states.filter((s) => s.state === "working").length;
    const waiting = states.filter((s) => s.state === "needs").length;
    const pad = depth > 0 ? { paddingLeft: `${1.25 + depth * 0.875}rem` } : undefined;
    return (
      <>
        <RowButton
          size="small"
          className="side-subs"
          style={pad}
          aria-expanded={open}
          onClick={() => setPrefs((p) => ({ ...p, subs: { ...p.subs, [String(t.pane.id)]: !open } }))}
          title={open ? "Hide sub-agents" : "Show sub-agents"}
        >
          <Icon name="chevDown" className="cv" />
          {total} {total === 1 ? "sub-agent" : "sub-agents"}
          {waiting > 0 && <span className="side-subs-n need">{waiting} need you</span>}
          {busy > 0 && <span className="side-subs-n">{busy} working</span>}
        </RowButton>
        {open && (
          <div className="side-sublist" role="group" aria-label={`Sub-agents of ${titleOf(t.pane)}`}>
            {helpers.map((h) => {
              const state = activity(h.pane);
              const look = state === "parked" ? { tone: "pause" as const, icon: "pauseCircle" as const, word: "Paused" } : rowLook(h.pane, state);
              return (
                <div key={h.pane.id}>
                  <ThreadRow
                    sub
                    style={pad}
                    title={titleOf(h.pane)}
                    hint={[providerHint(h.pane.agent), panePreview(h.pane) || activityLabel[state]].filter(Boolean).join("\n")}
                    selected={current(h.pane)}
                    ref={contextTarget(() => props.threadContext(h.pane))}
                    onClick={() => onPane(h.ws.ws.id, h.pane.id)}
                    end={
                      <>
                        {h.pane.agent && <span className="side-sub-mark" role="img" aria-label={providerHint(h.pane.agent)}><ProviderMark provider={h.pane.agent.provider} /></span>}
                        {look ? <Tag look={look} word={false} /> : <span className="k-thread-time">{ago(lastActive(h.pane), now)}</span>}
                      </>
                    }
                    {...(props.dragThreads ? dragRow(h.pane.id) : undefined)}
                  />
                  {subs(h, depth + 1)}
                </div>
              );
            })}
            {native.map((n) => {
              const look = subLook[n.state];
              return (
                <ThreadRow
                  key={n.id}
                  sub
                  className="is-native"
                  style={pad}
                  title={visible(n.title)}
                  hint={`${visible(n.title)}: ${n.state}. Runs inside ${titleOf(t.pane)}`}
                  onClick={() => onPane(t.ws.ws.id, t.pane.id)}
                  end={look ? <Tag look={look} word={false} /> : undefined}
                />
              );
            })}
          </div>
        )}
      </>
    );
  };

  const row = (t: ThreadItem, group: ListGroup) => {
    const { pane } = t;
    const state = activity(pane);
    const petList = threadPets(t.helpers.map((h) => h.pane), pane.id);
    const pets = <ThreadPets list={petList} />;
    // Pets are not in the sub-agents fold, so one waiting on you shows here.
    const waiting = state === "needs" ? [] : petsNeeding(petList);
    const look = waiting.length ? rowLook(pane, "needs") : rowLook(pane, state);
    const note = panePreview(pane);
    const folder = group.kind === "all" ? (pane.cwd ? workspaceName(t.ws) : "No folder") : "";
    const meta = [folder, look && look.tone !== "work" ? note : ""].filter(Boolean).join(" · ");
    const color = colorOf(pane);
    return (
      <div key={pane.id} className="side-th">
        <ThreadRow
          title={titleOf(pane)}
          hint={waiting.length ? petsNeedHint(waiting.map((p) => p.pet.name)) : state === "parked" ? parkedHint(pane) : note || titleOf(pane)}
          selected={current(pane)}
          ref={contextTarget(rowContext(t))}
          onClick={() => onPane(t.ws.ws.id, pane.id)}
          status={look ? <Tag look={look} /> : undefined}
          meta={meta || undefined}
          end={
            look ? (
              <>
                {pets}
                <ThreadModeBadge agent={pane.agent} />
                <ContextHint meters={pane.agent?.meters} continueAt={pane.agent?.continue_at} />
                <AccountDot color={color} />
                {mark(pane)}
              </>
            ) : (
              <>
                {pets}
                <ThreadModeBadge agent={pane.agent} />
                {state === "parked" ? (
                  <StatusTag tone="pause" icon={<Icon name="pauseCircle" />} title={parkedHint(pane)}>
                    {pane.agent?.limit?.resume_at ? clock(pane.agent.limit.resume_at) : "Paused"}
                  </StatusTag>
                ) : (
                  <span className="k-thread-time">{ago(lastActive(pane), now)}</span>
                )}
              </>
            )
          }
          {...(props.dragThreads ? dragRow(pane.id) : undefined)}
        />
        {subs(t, 0)}
      </div>
    );
  };

  const wsHead = (w: WorkspaceView) => (
    <RowButton
      size="small"
      key={`ws-${w.ws.id}`}
      className="side-ws"
      ref={contextTarget(() => props.workspaceContext(w.ws))}
      onClick={() => props.onWorkspace(w.ws.id)}
      title={w.ws.worktree ? `${w.label} · worktree ${w.ws.worktree.branch} at ${w.ws.worktree.path}` : w.label}
    >
      <Icon name={w.ws.worktree ? "branch" : "split"} />
      <span className="side-ws-name">{workspaceName(w)}</span>
      {w.ws.worktree && w.ws.name && <span className="side-ws-meta">{w.ws.worktree.branch}</span>}
      {prs?.[w.ws.id] && <PrBadge pr={prs[w.ws.id]} />}
    </RowButton>
  );

  const settledList = (group: ListGroup) => {
    if (group.settled.length === 0) return null;
    const open = openSettled.has(group.key);
    return (
      <>
        <RowButton
          size="small"
          className="side-subs side-settled"
          aria-expanded={open}
          onClick={() =>
            setOpenSettled((set) => {
              const next = new Set(set);
              if (!next.delete(group.key)) next.add(group.key);
              return next;
            })
          }
          title="Threads put aside"
        >
          <Icon name="chevDown" className="cv" />
          Settled
          <span className="side-subs-n">{group.settled.length}</span>
        </RowButton>
        {open && (
          <div className="side-sublist" role="group" aria-label="Settled threads">
            {group.settled.map(({ ws, pane }) => (
              <ThreadRow
                key={pane.id}
                sub
                title={titleOf(pane)}
                hint={pane.agent?.continued_to ? `Continued in ${visible(pane.agent.continued_to.title)}` : titleOf(pane)}
                selected={current(pane)}
                ref={contextTarget(() => props.threadContext(pane))}
                onClick={() => onPane(ws.ws.id, pane.id)}
                end={<span className="k-thread-time">{ago(lastActive(pane), now)}</span>}
              />
            ))}
            <ThreadRow sub className="side-history" title="History" onClick={() => props.onView("search")} />
          </div>
        )}
      </>
    );
  };

  const choose = (change: Partial<ListPrefs>) => {
    setPrefs((p) => ({ ...p, ...change }));
    setMenu(false);
  };
  const listed = groups.some((g) => g.count > 0 || g.settled.length > 0);

  return (
    <nav className="side-threads" aria-labelledby="side-threads-h">
      <span className="side-list-menu" ref={menuBox}>
        <SectionLabel
          id="side-threads-h"
          actions={
            <>
              <IconButton
                aria-label="Group and sort"
                title={`Grouped by ${GROUP_BY.find((g) => g.value === prefs.group)!.label.toLowerCase()}, sorted by ${SORT_BY.find((s) => s.value === prefs.sort)!.label.toLowerCase()}`}
                aria-expanded={menu}
                aria-haspopup="menu"
                onClick={() => setMenu(!menu)}
              >
                <Icon name="filter" />
              </IconButton>
            </>
          }
        >
          Threads
        </SectionLabel>
        {menu && (
          <Menu label="Group and sort threads" className="side-menu">
            <MenuLabel>Group by</MenuLabel>
            {GROUP_BY.map((g) => (
              <MenuItem key={g.value} aria-checked={prefs.group === g.value} onClick={() => choose({ group: g.value })}>
                <Icon name="check" className={prefs.group === g.value ? undefined : "is-off"} />
                {g.label}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuLabel>Sort by</MenuLabel>
            {SORT_BY.map((s) => (
              <MenuItem key={s.value} aria-checked={prefs.sort === s.value} onClick={() => choose({ sort: s.value })}>
                <Icon name="check" className={prefs.sort === s.value ? undefined : "is-off"} />
                {s.label}
              </MenuItem>
            ))}
          </Menu>
        )}
      </span>
      {props.home && <PinnedHome home={props.home} />}
      {!listed && !props.home && <EmptyState compact title="No threads yet" />}
      {groups.map((group) => {
        if (group.kind === "all") {
          return (
            <div key={group.key} className="side-grp-in">
              {group.blocks.flatMap((b) => b.threads).map((t) => row(t, group))}
              {settledList(group)}
            </div>
          );
        }
        const open = !prefs.closed.includes(group.key);
        const head = group.workspaces.find((w) => w.agents.length > 0) ?? group.workspaces[0];
        const flatWs = group.blocks.find((b) => !b.ws)?.threads[0]?.ws;
        const pr = flatWs ? prs?.[flatWs.ws.id] : undefined;
        const urgent = group.activity === "needs" || group.activity === "working" ? rowLook(head.agents[0].pane, group.activity) : null;
        return (
          <section key={group.key} className="side-grp" aria-label={group.label}>
            <GroupRow
              icon={<Icon name={groupIcon(group)} />}
              label={
                <>
                  {group.label}
                  {pr && <PrBadge pr={pr} />}
                </>
              }
              title={group.title}
              count={group.count}
              open={open}
              note={urgent ? <Tag look={urgent} word={false} /> : undefined}
              ref={group.kind === "nofolder" ? undefined : contextTarget(() => props.workspaceContext(head.ws))}
              onClick={() => setPrefs((p) => ({ ...p, closed: toggleKey(p.closed, group.key) }))}
            />
            {open && (
              <div className="side-grp-in">
                {group.blocks.map((block) =>
                  block.ws ? (
                    <div key={`b-${block.ws.ws.id}`} className="side-block">
                      {wsHead(block.ws)}
                      {block.threads.map((t) => row(t, group))}
                    </div>
                  ) : (
                    block.threads.map((t) => row(t, group))
                  ),
                )}
                {settledList(group)}
              </div>
            )}
          </section>
        );
      })}
    </nav>
  );
}

/** Unix seconds as a time of day: "15:40". */
function clock(seconds: number): string {
  return new Date(seconds * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function parkedHint(pane: PaneMeta): string {
  const limit = pane.agent?.limit;
  if (limit?.resume_at) return `Paused at a usage limit, resumes ${shortTime(limit.resume_at)}`;
  if (limit?.resets_at) return `Paused at a usage limit, resets ${shortTime(limit.resets_at)}; resume by hand`;
  return "Paused at a usage limit";
}

function Rooms({ rooms, focused, onPane, onNew, context }: {
  rooms: RoomRow[];
  context: SidebarProps["threadContext"];
  focused: PaneId | null;
  onPane(ws: number, pane: PaneId): void;
  onNew(): void;
}) {
  return (
    <section className="side-rooms" aria-labelledby="side-rooms-h">
      <SectionLabel
        id="side-rooms-h"
        actions={
          <IconButton aria-label="New room" title="New room" onClick={onNew}>
            <Icon name="plus" />
          </IconButton>
        }
      >
        Rooms
      </SectionLabel>
      {rooms.map(({ pane, ws, members, activity: state }) => {
        const names = members.map((m) => `@${visible(m.agent!.profile!.handle)}`).join(" ");
        const look = rowLook(pane, state);
        return (
          <ThreadRow
            key={pane.id}
            title={visible(pane.title)}
            hint={`${visible(pane.title)}: ${names}`}
            selected={pane.id === focused}
            ref={contextTarget(() => context(pane))}
            onClick={() => onPane(ws, pane.id)}
            status={look ? <Tag look={look} /> : undefined}
            meta={look ? names : undefined}
            end={<ThreadPets list={threadPets(members, pane.id)} />}
          />
        );
      })}
    </section>
  );
}

function SideFoot({ onSettings, archived, onRestore, clients, footer, threadContext }: SidebarProps) {
  const [open, setOpen] = useState(false);
  const shown = open && archived.length > 0;
  const foot = useDismiss(shown, () => setOpen(false));
  return (
    <footer className="side-foot" ref={foot}>
      {shown && <Archived threads={archived} onRestore={onRestore} context={threadContext} />}
      <IconButton aria-label="Settings" title="Settings" onClick={onSettings}>
        <Icon name="gear" />
      </IconButton>
      <span className="spacer" />
      {footer}
      {clients !== null && (
        <span className="faint side-clients" title="Connections attached to this perch">
          {clients} {clients === 1 ? "client" : "clients"}
        </span>
      )}
      <Button
        variant="quiet"
        size="small"
        className="side-archived-btn"
        aria-expanded={shown}
        disabled={archived.length === 0}
        onClick={() => setOpen(!open)}
        title="Hidden threads; History still searches them"
      >
        <Icon name="archive" />
        Archived
        <span className="faint num">{archived.length}</span>
      </Button>
    </footer>
  );
}

/** Archived threads (#32): in no workspace until restored. */
function Archived({ threads, onRestore, context }: { threads: PaneMeta[]; onRestore(pane: PaneMeta): void; context: SidebarProps["threadContext"] }) {
  const titleOf = useThreadTitle();
  return (
    <div className="side-archived" role="group" aria-label="Archived threads">
      {threads.map((pane) => (
        <ThreadRow
          key={pane.id}
          title={titleOf(pane)}
          hint={`Restore ${titleOf(pane)}`}
          ref={contextTarget(() => context(pane))}
          onClick={() => onRestore(pane)}
          end={
            <span className="k-thread-time">
              <Icon name="refresh" />
              <span className="sr">Restore</span>
            </span>
          }
        />
      ))}
    </div>
  );
}
