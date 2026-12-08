// Settle, archive and pin (#32): which actions a thread offers.

import type { AgentNode } from "./model";
import type { AgentMeta, PaneMeta, ThreadAction } from "./protocol";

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
 * below it. The overview and its counts leave the settled ones out. */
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
