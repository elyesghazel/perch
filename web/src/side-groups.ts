// The sidebar's collapsible groups (#121): which project goes where, and which
// groups are closed.

import { CHATS_KEY } from "./chats.ts";
import type { ProjectView } from "./model.ts";

export const GROUPS = ["workspaces", "other", "chats", "rooms", "watchers"] as const;
export type GroupKey = (typeof GROUPS)[number];

/** The stored list of closed groups; anything unreadable means all open. */
export function readClosed(raw: string | null): GroupKey[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? GROUPS.filter((key) => value.includes(key)) : [];
  } catch {
    return [];
  }
}

export function toggleGroup(closed: GroupKey[], key: GroupKey): GroupKey[] {
  return closed.includes(key) ? closed.filter((k) => k !== key) : [...closed, key];
}

/** Repositories under Workspaces, folders outside one under Other, and
 * no-folder chats apart from both. */
export function groupOf(project: Pick<ProjectView, "key">): "workspaces" | "other" | "chats" {
  return project.key === CHATS_KEY ? "chats" : project.key === "" ? "other" : "workspaces";
}
