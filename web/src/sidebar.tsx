import type { WorkspaceMeta } from "./protocol";
import { contextTarget, type ContextAction } from "./context-menu";
// Sidebar, grouped by what needs attention (#99): search, Overview and Memory,
// what needs you, the project > workspace > agent tree with one state ring per
// agent, rooms, and the watchers at the bottom above the footer.

import type { DragEvent } from "react";
import { PANE_DRAG, dragged } from "./splits";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { visible } from "./agent";
import { Icon, ProviderMark } from "./icons";
import {
  type Activity,
  type AgentNode,
  type InboxItem,
  type ProjectView,
  activity,
  activityLabel,
  moreUrgent,
  parkedNote,
} from "./model";
import type { PaneId, PaneMeta } from "./protocol";
import { ContextHint } from "./meters";
import { BypassBadge } from "./modes";
import { PrBadge, type PrInfo } from "./ship";
import type { RoomRow, WatchRow, WatchSelection } from "./side-rows";
import { type GroupKey, groupOf, readClosed, toggleGroup } from "./side-groups";
import { workspaceRow } from "./side-tree";
import { useThreadTitle } from "./thread-titles";
import { IconButton, Pressable } from "./ui";

/** The last two folders of a path: "~/src/perch" stays, "/a/b/c/d" is "…/c/d". */
export function shortPath(path: string): string {
  const parts = path.replace(/\/+$/, "").split("/");
  return parts.length > 3 ? `…/${parts.slice(-2).join("/")}` : path;
}

export type DeskView = "home" | "panes" | "inbox" | "overview" | "watchers" | "search";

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

/** A watcher item waiting on your answer, pinned with the ringed agents. */
export interface WaitingItem {
  key: string;
  name: string;
  title: string;
}

/** The Watchers section; null when the daemon has neither watchers nor schedules. */
export interface WatchSection {
  rows: WatchRow[];
  /** The watcher whose detail is open. */
  selected: WatchSelection | null;
  onOpen(row: WatchRow): void;
  context(row: WatchRow): ContextAction[];
  onNew(): void;
  /** Absent when the daemon cannot draft a watcher from words. */
  onDescribe?(): void;
}

export interface SidebarProps {
  /** The machine this page is attached to, shown first (machines first). */
  env: string;
  live: boolean;
  projects: ProjectView[];
  items: InboxItem[];
  approvals: WaitingItem[];
  view: DeskView;
  selectedWs: number | null;
  focused: PaneId | null;
  /** Thread rows can be dragged onto a pane edge (#123). */
  dragThreads?: boolean;
  threadContext(pane: PaneMeta): ContextAction[];
  workspaceContext(ws: WorkspaceMeta): ContextAction[];
  onWorkspace(ws: number): void;
  onPane(ws: number, pane: PaneId): void;
  archived: PaneMeta[];
  onRestore(pane: PaneMeta): void;
  onView(view: DeskView): void;
  onSearch(): void;
  onNewTask(): void;
  /** A chat without a folder; absent when the daemon has none. */
  onNewChat?(): void;
  /** How many memories are saved; null while unknown or not readable. */
  memories: number | null;
  onMemory(): void;
  /** Threads with profiles in them; null when the daemon has no rooms. */
  rooms: RoomRow[] | null;
  onNewRoom(): void;
  watch: WatchSection | null;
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

export function Sidebar(props: SidebarProps) {
  const { items, approvals, view } = props;
  const agents = props.projects.reduce(
    (n, p) => n + p.workspaces.reduce((m, w) => m + w.agents.length, 0),
    0,
  );
  const waiting = items.length + approvals.length;
  const groups = useClosedGroups();
  const titleOf = useThreadTitle();
  return (
    <aside className="sidebar">
      {props.machines ?? (
        <div className="mx" aria-label="Machine">
          <span className="mx-m is-on" title={props.live ? `Attached to ${props.env}` : `${props.env}: not connected`}>
            <span className={`sd ${props.live ? "done" : "needs"}`} />
            <b>{props.env}</b>
          </span>
        </div>
      )}
      <Pressable className="search" onClick={props.onSearch}>
        <Icon name="search" />
        <span>Search</span>
        <kbd>Ctrl K</kbd>
      </Pressable>
      <nav className="nav" aria-label="Views">
        <Pressable
          className="nav-row"
          data-view="overview"
          aria-current={view === "overview" ? "page" : undefined}
          onClick={() => props.onView(view === "overview" ? "panes" : "overview")}
        >
          <Icon name="grid" />
          <span className="nav-name">Overview</span>
          <span className="faint num">{agents}</span>
        </Pressable>
        <Pressable className="nav-row" data-view="memory" onClick={props.onMemory}>
          <Icon name="book" />
          <span className="nav-name">Memory</span>
          {props.memories !== null && <span className="faint num">{props.memories}</span>}
        </Pressable>
      </nav>
      <section className={`needs-list${waiting ? "" : " quiet"}`} aria-label="Needs you">
        <h2 className="group-h">
          Needs you{waiting > 0 && <span className="count">{waiting}</span>}
        </h2>
        {waiting === 0 && <p className="side-none">Nothing needs you</p>}
        {items.map(({ pane, ws }) => (
          <Pressable
            key={pane.id}
            className="ag flat needs"
            ref={contextTarget(() => props.threadContext(pane))}
            onClick={() => props.onPane(ws.id, pane.id)}
            title={visible(pane.ring?.message || pane.last_message || "") || titleOf(pane)}
          >
            <Avatar pane={pane} state="needs" />
            <span className="ag-name">{titleOf(pane)}</span>
            <BypassBadge mode={pane.agent?.permission_mode} />
            <span className="ag-msg">{visible(pane.ring?.message || pane.last_message || "needs you")}</span>
          </Pressable>
        ))}
        {approvals.map((item) => (
          <Pressable
            key={item.key}
            className="ag flat needs"
            onClick={() => props.onView("inbox")}
            title={`${visible(item.name)}: ${visible(item.title)}`}
          >
            <span className="av needs" aria-hidden="true">
              <Icon name="clock" />
            </span>
            <span className="ag-name">{visible(item.name)}</span>
            <span className="ag-msg">{visible(item.title)}</span>
          </Pressable>
        ))}
      </section>
      <div className="side-scroll">
        <AgentTree
          {...props}
          groups={groups}
          newTaskOpen={view === "home"}
          onHistory={() => props.onView("search")}
        />
        {props.rooms && (
          <Rooms
            rooms={props.rooms}
            focused={view === "panes" ? props.focused : null}
            onPane={props.onPane}
            onNew={props.onNewRoom}
            context={props.threadContext}
            groups={groups}
          />
        )}
      </div>
      {props.watch && <WatchList watch={props.watch} open={view === "watchers"} groups={groups} />}
      <SideFoot {...props} />
    </aside>
  );
}

const CLOSED_KEY = "perch.sidebar.closed";

interface Groups {
  closed: GroupKey[];
  toggle(key: GroupKey): void;
}

/** Which groups are collapsed, kept in this browser. */
function useClosedGroups(): Groups {
  const [closed, setClosed] = useState<GroupKey[]>(() => {
    try {
      return readClosed(localStorage.getItem(CLOSED_KEY));
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(CLOSED_KEY, JSON.stringify(closed));
    } catch {
      // Not saved; the groups still collapse on this page.
    }
  }, [closed]);
  return { closed, toggle: (key) => setClosed((list) => toggleGroup(list, key)) };
}

/** A group's heading, which collapses it. A closed group still says how much
 * it holds and the most urgent state in it. */
function SectionHead({ group, title, groups, count, state, add, onAdd, view, current }: {
  group: GroupKey;
  title: string;
  groups: Groups;
  count: number;
  state?: string;
  /** What the + button does; no button without it. */
  add?: string;
  onAdd?(): void;
  view?: string;
  current?: boolean;
}) {
  const open = !groups.closed.includes(group);
  return (
    <div className="group-h">
      <h2>
        <Pressable className="group-toggle" aria-expanded={open} onClick={() => groups.toggle(group)}>
          <span>{title}</span>
          <Icon name="chevDown" className="cv" />
          {!open && count > 0 && <span className="faint num">{count}</span>}
          {!open && state && state !== "idle" && state !== "exited" && (
            <>
              <span className={`sd ${state}`} aria-hidden="true" />
              <span className="sr">{activityLabel[state as Activity]}</span>
            </>
          )}
        </Pressable>
      </h2>
      {onAdd && (
        <IconButton
          className="side-add"
          aria-label={add}
          title={add}
          data-view={view}
          aria-current={current ? "page" : undefined}
          onClick={onAdd}
        >
          <Icon name="plus" />
        </IconButton>
      )}
    </div>
  );
}

function urgentOf(states: Activity[]): Activity | undefined {
  return states.length ? states.reduce(moreUrgent) : undefined;
}

function Rooms({ rooms, focused, onPane, onNew, groups, context }: {
  rooms: RoomRow[];
  context: SidebarProps["threadContext"];
  focused: PaneId | null;
  onPane(ws: number, pane: PaneId): void;
  onNew(): void;
  groups: Groups;
}) {
  return (
    <section className="side-group side-rooms" aria-label="Rooms">
      <SectionHead
        group="rooms"
        title="Rooms"
        groups={groups}
        count={rooms.length}
        state={urgentOf(rooms.map((room) => room.activity))}
        add="New room"
        onAdd={onNew}
      />
      {!groups.closed.includes("rooms") && (
        <>
          {rooms.length === 0 && <p className="side-none">No rooms yet</p>}
          {rooms.map(({ pane, ws, members, activity: state }) => {
            const names = members.map((m) => `@${visible(m.agent!.profile!.handle)}`).join(" ");
            return (
              <Pressable
                key={pane.id}
                className={`srow${pane.id === focused ? " selected" : ""}`}
                ref={contextTarget(() => context(pane))}
                onClick={() => onPane(ws, pane.id)}
                title={`${visible(pane.title)}: ${names}`}
              >
                <span className={`sd ${state === "exited" ? "idle" : state}`} aria-hidden="true" />
                <span className="srow-name">{visible(pane.title)}</span>
                <span className="srow-meta">{names}</span>
                <span className="sr">{activityLabel[state]}</span>
              </Pressable>
            );
          })}
        </>
      )}
    </section>
  );
}

function WatchList({ watch, open, groups }: { watch: WatchSection; open: boolean; groups: Groups }) {
  const shown = !groups.closed.includes("watchers");
  return (
    <section className={`side-watch${shown ? "" : " is-closed"}`} aria-label="Watchers">
      <SectionHead
        group="watchers"
        title="Watchers"
        groups={groups}
        count={watch.rows.length}
        state={watch.rows.some((row) => row.dot === "needs") ? "needs" : undefined}
        add="New watcher"
        onAdd={watch.onNew}
      />
      {shown && <div className="side-watch-list">
        {watch.rows.map((row) => {
          const selected = open && watch.selected?.kind === row.kind && watch.selected.id === row.id;
          return (
            <Pressable
              key={`${row.kind}-${row.id}`}
              className={`srow ${row.dot}${selected ? " selected" : ""}`}
              data-watch={`${row.kind}-${row.id}`}
              ref={contextTarget(() => watch.context(row))}
              aria-current={selected ? "page" : undefined}
              onClick={() => watch.onOpen(row)}
              title={`${visible(row.name)}: ${row.meta}`}
            >
              <span className={`sd ${row.dot}`} aria-hidden="true" />
              <span className="srow-name">{visible(row.name)}</span>
              <span className="srow-meta">{row.meta}</span>
            </Pressable>
          );
        })}
        {watch.onDescribe && (
          <Pressable className="srow srow-new" onClick={watch.onDescribe}>
            <Icon name="plus" />
            <span className="srow-name">New watcher - describe it in words</span>
          </Pressable>
        )}
        {!watch.onDescribe && watch.rows.length === 0 && <p className="side-none">No watchers yet</p>}
      </div>}
    </section>
  );
}

function SideFoot({ onSettings, archived, onRestore, clients, footer, threadContext }: SidebarProps) {
  const [open, setOpen] = useState(false);
  const shown = open && archived.length > 0;
  const foot = useRef<HTMLElement>(null);
  // The list floats over the sidebar: Esc or a press elsewhere closes it.
  useEffect(() => {
    if (!shown) return;
    const away = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !foot.current?.contains(event.target as Node))
        setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", away);
    };
  }, [shown]);
  return (
    <footer className="side-foot" ref={foot}>
      {shown && <Archived threads={archived} onRestore={onRestore} context={threadContext} />}
      <IconButton aria-label="Settings" title="Settings" onClick={onSettings}>
        <Icon name="sliders" />
      </IconButton>
      <Pressable
        className="foot-btn"
        aria-expanded={shown}
        disabled={archived.length === 0}
        onClick={() => setOpen(!open)}
        title="Hidden threads; History still searches them"
      >
        Archived
        <span className="faint num">{archived.length}</span>
      </Pressable>
      <span className="spacer" />
      {footer}
      {clients !== null && (
        <span className="faint side-clients" title="Connections attached to this perch daemon">
          {clients} {clients === 1 ? "client" : "clients"}
        </span>
      )}
    </footer>
  );
}

interface TreeProps {
  projects: ProjectView[];
  selectedWs: number | null;
  focused: PaneId | null;
  onWorkspace(ws: number): void;
  onPane(ws: number, pane: PaneId): void;
  /** History, offered under a folder's settled threads. */
  onHistory(): void;
  prs?: Record<number, PrInfo>;
  groups: Groups;
  onNewTask(): void;
  /** The new task view is open. */
  newTaskOpen: boolean;
  onNewChat?(): void;
  dragThreads?: boolean;
  threadContext(pane: PaneMeta): ContextAction[];
  workspaceContext(ws: WorkspaceMeta): ContextAction[];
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

/** A workspace's agents split into the ones to list and the settled ones
 * (continued in another thread, #57), each with the helpers below it. */
export function splitSettled(agents: AgentNode[]): { shown: AgentNode[]; settled: AgentNode[] } {
  const shown: AgentNode[] = [];
  const settled: AgentNode[] = [];
  let under: number | null = null;
  for (const node of agents) {
    if (under !== null && node.depth > under) {
      settled.push(node);
      continue;
    }
    under = null;
    if (node.pane.agent?.settled) {
      under = node.depth;
      settled.push(node);
    } else shown.push(node);
  }
  return { shown, settled };
}

/** Archived threads (#32): in no workspace until restored. */
function Archived({ threads, onRestore, context }: { threads: PaneMeta[]; onRestore(pane: PaneMeta): void; context: SidebarProps["threadContext"] }) {
  const titleOf = useThreadTitle();
  return (
    <div className="side-archived" aria-label="Archived threads">
      <ul className="agents settled-list">
        {threads.map((pane) => (
          <li key={pane.id}>
            <Pressable
              className="ag flat is-settled"
              ref={contextTarget(() => context(pane))}
              onClick={() => onRestore(pane)}
              title={`Restore ${titleOf(pane)}`}
            >
              <Avatar pane={pane} />
              <span className="ag-name">{titleOf(pane)}</span>
              <span className="ag-msg">{visible(pane.last_message || "") || "archived"}</span>
              <span className="ag-act">
                <Icon name="refresh" />
                <span className="sr">Restore</span>
              </span>
            </Pressable>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Workspaces, Other and Chats. One tree: a helper shows under its parent
 * even when the two are in different groups. */
function AgentTree(props: TreeProps) {
  const { projects, selectedWs, focused, onWorkspace, onPane, onHistory, prs, groups, dragThreads } = props;
  const [openSettled, setOpenSettled] = useState<Set<string>>(() => new Set());
  const titleOf = useThreadTitle();
  const workspaceByPane = new Map<PaneId, number>();
  const shownByWorkspace = new Map<number, AgentNode[]>();
  for (const project of projects) {
    for (const w of project.workspaces) {
      const shown = splitSettled(w.agents).shown;
      shownByWorkspace.set(w.ws.id, shown);
      for (const { pane } of shown) workspaceByPane.set(pane.id, w.ws.id);
    }
  }
  const visibleParent = ({ pane }: AgentNode) =>
    pane.parent !== null && pane.parent !== pane.id && workspaceByPane.has(pane.parent)
      ? pane.parent
      : null;
  const children = new Map<PaneId, AgentNode[]>();
  for (const shown of shownByWorkspace.values()) {
    for (const node of shown) {
      const parent = visibleParent(node);
      if (parent === null) continue;
      const siblings = children.get(parent) ?? [];
      siblings.push(node);
      children.set(parent, siblings);
    }
  }
  const nested = (shown: AgentNode[]) => {
    const result: AgentNode[] = [];
    const seen = new Set<PaneId>();
    const visit = ({ pane }: AgentNode, depth: number) => {
      if (seen.has(pane.id)) return;
      seen.add(pane.id);
      result.push({ pane, depth });
      for (const child of children.get(pane.id) ?? []) visit(child, depth + 1);
    };
    for (const node of shown) {
      if (visibleParent(node) === null) visit(node, 0);
    }
    return result;
  };
  const renderProject = (project: ProjectView) => {
        const kind = groupOf(project);
        const headed = kind === "workspaces";
        // A workspace whose row would only repeat the folder or its one
        // thread has none: its threads sit right under the folder (#150).
        const parts = project.workspaces.map((w) => {
          const { shown, settled } = splitSettled(w.agents);
          const rows = nested(shown);
          const titles = rows.filter((row) => row.depth === 0).map(({ pane }) => titleOf(pane));
          return { w, shown, settled, rows, own: workspaceRow(w, headed ? project.label : null, titles, kind === "chats") };
        });
        const settled = parts.flatMap(({ w, settled }) => settled.map((node) => ({ ws: w.ws.id, node })));
        const showSettled = openSettled.has(project.key);
        // The folder heading stands for the workspaces without a row of their own.
        const folded = parts.find((part) => !part.own) ?? (parts.length === 1 ? parts[0] : undefined);
        const pr = folded && !folded.own ? prs?.[folded.w.ws.id] : undefined;
        return (
        <section key={project.key} className="proj">
          {headed && (
            <h3 className="proj-h" title={project.title}
              tabIndex={folded ? 0 : undefined}
              ref={folded ? contextTarget(() => props.workspaceContext(folded.w.ws)) : undefined}>
              <Icon name="folder" />
              <span className="proj-name">{project.label}</span>
              {pr && <PrBadge pr={pr} />}
              {/^[/~]/.test(project.title) && <span className="path">{shortPath(project.title)}</span>}
            </h3>
          )}
          <ul>
            {parts.map(({ w, shown, rows, own }) => {
              const selected = own && w.ws.id === selectedWs;
              return (
                <li key={w.ws.id} className={`wt${selected ? " active" : ""}${own ? "" : " is-flat"}`}>
                  {own && <Pressable
                    className={`wt-h ${w.activity}`}
                    ref={contextTarget(() => props.workspaceContext(w.ws))}
                    aria-current={selected ? "true" : undefined}
                    onClick={() => onWorkspace(w.ws.id)}
                    title={w.ws.worktree ? `${w.label} · worktree ${w.ws.worktree.branch} at ${w.ws.worktree.path}` : w.label}
                  >
                    <span className="sd" aria-hidden="true" />
                    {w.ws.worktree && !w.ws.name ? (
                      // Unnamed worktree workspaces go by their branch.
                      <span className="wt-name wt-branch">
                        <Icon name="branch" />
                        {w.ws.worktree.branch}
                      </span>
                    ) : (
                      <span className="wt-name">{w.label}</span>
                    )}
                    {w.ws.worktree && w.ws.name && (
                      <span className="wt-tree" title={`worktree ${w.ws.worktree.path}`}>
                        <Icon name="branch" />
                        <span>{w.ws.worktree.branch}</span>
                      </span>
                    )}
                    {prs?.[w.ws.id] && <PrBadge pr={prs[w.ws.id]} />}
                    <span className="wt-meta">
                      {shown.length === 1
                        ? activityLabel[w.activity]
                        : shown.length === 0 && w.agents.length > 0
                          ? "settled"
                          : `${shown.length} panes`}
                    </span>
                  </Pressable>}
                  {rows.length > 0 && (
                    <ul className="agents">
                      {rows.map(({ pane, depth }) => {
                        const state = activity(pane);
                        const current = pane.id === focused;
                        const helpers = children.get(pane.id)?.filter((node) => node.pane.agent && !node.pane.agent.profile).length ?? 0;
                        const note =
                          state === "parked" ? parkedNote(pane) : visible(pane.ring?.message || pane.last_message || "");
                        return (
                          <li key={pane.id}>
                            <Pressable
                              className={`ag ${state}${current ? " selected" : ""}${depth > 0 ? " sub" : !own && !headed ? " flat" : ""}`}
                              ref={contextTarget(() => props.threadContext(pane))}
                              style={depth > 1 ? { paddingLeft: `${2.125 + depth * 1.125}rem` } : undefined}
                              onClick={() => onPane(workspaceByPane.get(pane.id) ?? w.ws.id, pane.id)}
                              title={note || titleOf(pane)}
                              {...(dragThreads ? dragRow(pane.id) : undefined)}
                            >
                              <Avatar pane={pane} state={state} />
                              <span className="ag-name">{titleOf(pane)}</span>
                              <BypassBadge mode={pane.agent?.permission_mode} />
                              {helpers > 0 && <span className="ag-ctx">+{helpers} {helpers === 1 ? "helper" : "helpers"}</span>}
                              <span className="ag-msg">{note || activityLabel[state]}</span>
                              {note && <span className="sr">{activityLabel[state]}</span>}
                              <ContextHint meters={pane.agent?.meters} continueAt={pane.agent?.continue_at} />
                            </Pressable>
                            <SubAgents
                              pane={pane}
                              depth={depth + 1}
                              onOpen={() => onPane(workspaceByPane.get(pane.id) ?? w.ws.id, pane.id)}
                            />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          {settled.length > 0 && (
            <>
              <Pressable
                className="settled-h"
                aria-expanded={showSettled}
                onClick={() =>
                  setOpenSettled((open) => {
                    const next = new Set(open);
                    if (!next.delete(project.key)) next.add(project.key);
                    return next;
                  })
                }
                title="Threads put aside"
              >
                <Icon name="chevDown" className="cv" />
                Settled
                <span className="faint">{settled.length}</span>
              </Pressable>
              {showSettled && (
                <ul className="agents settled-list">
                  {settled.map(({ ws, node: { pane } }) => (
                    <li key={pane.id}>
                      <Pressable
                        className={`ag sub is-settled${ws === selectedWs && pane.id === focused ? " selected" : ""}`}
                        ref={contextTarget(() => props.threadContext(pane))}
                        onClick={() => onPane(ws, pane.id)}
                        title={pane.agent?.continued_to ? `Continued in ${visible(pane.agent.continued_to.title)}` : titleOf(pane)}
                      >
                        <Avatar pane={pane} />
                        <span className="ag-name">{titleOf(pane)}</span>
                        <span className="ag-msg">{visible(pane.last_message || "") || "settled"}</span>
                      </Pressable>
                    </li>
                  ))}
                  <li>
                    <Pressable className="ag sub is-settled settled-more" onClick={onHistory}>
                      <Icon name="chat" />
                      <span className="ag-msg">Search history</span>
                    </Pressable>
                  </li>
                </ul>
              )}
            </>
          )}
        </section>
        );
  };
  const group = (key: "workspaces" | "other" | "chats", title: string) => {
    const members = projects.filter((project) => groupOf(project) === key);
    const add = key === "workspaces" ? props.onNewTask : key === "chats" ? props.onNewChat : undefined;
    if (members.length === 0 && key !== "workspaces" && !add) return null;
    const workspaces = members.flatMap((project) => project.workspaces);
    return (
      <section className="side-group" aria-label={title}>
        <SectionHead
          group={key}
          title={title}
          groups={groups}
          count={workspaces.reduce((n, w) => n + w.agents.length, 0)}
          state={urgentOf(workspaces.map((w) => w.activity))}
          add={key === "chats" ? "New chat without a folder" : "New task"}
          onAdd={add}
          view={key === "workspaces" ? "home" : undefined}
          current={key === "workspaces" && props.newTaskOpen}
        />
        {!groups.closed.includes(key) && (
          <>
            {members.length === 0 && (
              <p className="side-none">{key === "chats" ? "No chats yet" : "No workspaces yet"}</p>
            )}
            {members.map(renderProject)}
          </>
        )}
      </section>
    );
  };
  return (
    <nav className="tree" aria-label="Threads">
      {group("workspaces", "Workspaces")}
      {group("other", "Other")}
      {group("chats", "Chats")}
    </nav>
  );
}

/** The provider's own sub-agents of a thread (#121). They have no pane, so a
 * row opens the thread they run in. */
function SubAgents({ pane, depth, onOpen }: { pane: PaneMeta; depth: number; onOpen(): void }) {
  const list = pane.agent?.subagents;
  if (!list?.length) return null;
  return (
    <ul className="subagents" aria-label="Sub-agents">
      {list.map((sub) => (
        <li key={sub.id}>
          <Pressable
            className="ag sub native"
            style={depth > 1 ? { paddingLeft: `${2.125 + depth * 1.125}rem` } : undefined}
            onClick={onOpen}
            title={visible(sub.title)}
          >
            <span className={`sd ${sub.state}`} aria-hidden="true" />
            <span className="ag-name">{visible(sub.title)}</span>
            <span className="ag-msg">{sub.state}</span>
          </Pressable>
        </li>
      ))}
    </ul>
  );
}
