// Settle, archive and pin (#32): which actions a thread offers.

import type { AgentNode } from "./model";
import type { AgentMeta, PaneMeta, SubAgent, ThreadAction } from "./protocol";

/** The daemon puts a thread aside only while nothing is going on in it. */
export function canPutAside(agent: AgentMeta): boolean {
  const brief = agent.brief?.state;
  return !agent.busy && agent.pending.length === 0 && !agent.limit && brief !== "waiting" && brief !== "writing";
}

export interface ThreadChoice {
  action: ThreadAction;
  label: string;
  note: string;
  disabled: boolean;
}

export function threadChoices(agent: AgentMeta): ThreadChoice[] {
  if (agent.archived) {
    return [{ action: "restore", label: "Restore thread", note: "Back into its workspace", disabled: false }];
  }
  const busy = !canPutAside(agent);
  const wait = "Wait until the thread is idle";
  return [
    agent.settled
      ? { action: "restore", label: "Unsettle thread", note: "Back into the list", disabled: false }
      : { action: "settle", label: "Settle thread", note: busy ? wait : "Done for now: folds under Settled", disabled: busy },
    { action: "archive", label: "Archive thread", note: busy ? wait : "Hide it; search still finds it", disabled: busy },
    agent.pinned
      ? { action: "unpin", label: "Unpin thread", note: "Allow automatic archiving", disabled: false }
      : { action: "pin", label: "Pin thread", note: "Never archived automatically", disabled: false },
  ];
}

/** A workspace's agents split into the ones to list and the settled ones
 * (put aside, or continued in another thread, #57), each with the helpers
 * below it. Home and its counts leave the settled ones out. */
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

/** Archived threads, newest pane first. */
export function archivedThreads(panes: Iterable<PaneMeta>): PaneMeta[] {
  return [...panes].filter((p) => p.agent?.archived).sort((a, b) => b.id - a.id);
}

/** The agent threads working in the same folder as `pane` (one worktree):
 * the tabs of its pane head, in the order they were opened. Settled and
 * archived threads are left out, but `pane` itself is always there. */
export function workspaceThreads(pane: PaneMeta, panes: Iterable<PaneMeta>): PaneMeta[] {
  if (!pane.agent) return [];
  const folder = pane.cwd?.replace(/\/+$/, "");
  const mates = folder
    ? [...panes].filter((p) => p.id !== pane.id && p.agent && !p.agent.archived && !p.agent.settled && p.cwd?.replace(/\/+$/, "") === folder)
    : [];
  return [pane, ...mates].sort((a, b) => a.id - b.id);
}

/** The tabs of a helper's pane head: the helpers its parent started
 * (sub-agents and pets), itself among them, in the order they were opened.
 * Other threads in the folder, and the parent, are not tabs here. A pane
 * that is no helper has none of this: `workspaceThreads` serves it. */
export function helperTabs(pane: PaneMeta, panes: Iterable<PaneMeta>): PaneMeta[] | null {
  if (!pane.agent || pane.parent === null) return null;
  const mates = [...panes].filter((p) => p.id !== pane.id && p.parent === pane.parent && p.agent && !p.agent.archived);
  return [pane, ...mates].sort((a, b) => a.id - b.id);
}

export interface CloseChoice {
  action: "settle" | "archive";
  label: string;
  note: string;
  disabled: boolean;
}

/** What closing a thread's tab offers (#149): Settle when it is finished,
 * Archive to hide it. Both only while nothing goes on in the thread; a
 * settled thread can only be archived. */
export function closeChoices(agent: AgentMeta): CloseChoice[] {
  if (agent.archived) return [];
  const disabled = !canPutAside(agent);
  const settle: CloseChoice = { action: "settle", label: "Settle", note: "if it is finished: it folds under Settled", disabled };
  const archive: CloseChoice = { action: "archive", label: "Archive", note: "hides it; restore it from Archived", disabled };
  return agent.settled ? [archive] : [settle, archive];
}

/** The tab to show after closing `closed` in a pane head: the next one, else
 * the one before; null when it was the last. */
export function nextTab(tabs: { id: number }[], closed: number): number | null {
  const at = tabs.findIndex((t) => t.id === closed);
  if (at < 0) return null;
  return (tabs[at + 1] ?? tabs[at - 1])?.id ?? null;
}

export interface FamilyRow {
  pane: PaneMeta;
  /** 0 for the root, 1 for a thread it started, and so on. */
  depth: number;
}

export interface SubagentFamily {
  /** The root thread, then every thread spawned from it (`parent` links), each
   * followed by its own, in the order they were opened. */
  rows: FamilyRow[];
  /** The provider's own in-thread sub-agents of the current thread: read-only,
   * they have no pane. */
  provider: SubAgent[];
}

/** The threads linked to `current` (#243): the root of its `parent` chain and
 * everything spawned below it. Threads that merely share the folder are not
 * part of it. Settled and archived threads are left out unless they are
 * `current` or lead to it. */
export function subagentFamily(current: PaneMeta, panes: Iterable<PaneMeta>): SubagentFamily {
  const byId = new Map<number, PaneMeta>();
  for (const p of panes) if (p.agent) byId.set(p.id, p);
  byId.set(current.id, current);
  const provider = current.agent?.subagents ?? [];
  // Up to the root; a missing parent or a loop ends the climb.
  const path = new Set<number>([current.id]);
  let root = current;
  for (let up = byId.get(root.parent ?? -1); up && !path.has(up.id); up = byId.get(root.parent ?? -1)) {
    path.add(up.id);
    root = up;
  }
  const kids = new Map<number, PaneMeta[]>();
  for (const p of byId.values()) {
    if (p.parent === null || p.id === root.id) continue;
    const list = kids.get(p.parent) ?? [];
    list.push(p);
    kids.set(p.parent, list);
  }
  const rows: FamilyRow[] = [];
  const seen = new Set<number>();
  const walk = (pane: PaneMeta, depth: number) => {
    seen.add(pane.id);
    rows.push({ pane, depth });
    for (const child of (kids.get(pane.id) ?? []).sort((a, b) => a.id - b.id)) {
      const aside = child.agent?.archived || child.agent?.settled;
      if (seen.has(child.id) || (aside && !path.has(child.id))) continue;
      walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return { rows, provider };
}

/** How many threads the picker offers besides the root: its spawned threads
 * and the provider's own sub-agents. Zero: no picker. */
export function familySize(family: SubagentFamily): number {
  return Math.max(0, family.rows.length - 1) + family.provider.length;
}
