// The Recent list on New task (#227): each thread by its title and newest
// reply, with the folder it runs in when that says something.

import type { ProjectView } from "./model.ts";
import { CHATS_KEY } from "./chats.ts";
import type { PaneMeta } from "./protocol.ts";

export interface RecentThread {
  pane: PaneMeta;
  ws: number;
  /** The project folder's name; none outside a repository or for a chat. */
  where: string | null;
}

export function recentThreads(projects: readonly ProjectView[]): RecentThread[] {
  const out: RecentThread[] = [];
  for (const project of projects) {
    const where = project.key === "" || project.key === CHATS_KEY ? null : project.label;
    for (const ws of project.workspaces) {
      for (const { pane } of ws.agents) {
        if (pane.agent) out.push({ pane, ws: ws.ws.id, where });
      }
    }
  }
  return out;
}
