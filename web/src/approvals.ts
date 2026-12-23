// Approvals in the chat log (#136, #148): a request belongs to its tool's own
// row. While open the row is the approval card; answered, the row carries the
// answer as a badge, so a tool never shows up twice.

/** Claude Code's "leave plan mode" request: its input is the plan. */
export const PLAN_TOOL = "ExitPlanMode";

export interface Approval<E> {
  /** The `permission` event's id: what the open requests list. */
  id: number;
  event: E;
  decision?: string;
}

interface ToolLike<E> {
  type: "tool";
  name: string;
  useId: string | null;
  approval?: Approval<E>;
}

interface AskLike<E> {
  type: "permission";
  id: number;
  event: E;
  decision?: string;
}

type Fields = Record<string, unknown>;

/** Moves each request onto the row of the tool call it asks about (same
 * `tool_use_id` and tool name) and drops its own row. Questions, and requests
 * whose tool call never showed up, keep their own row. */
export function foldApprovals<T extends { type: string }>(items: T[]): T[] {
  const tools = new Map<string, ToolLike<Fields>>();
  for (const item of items) {
    const tool = item as unknown as ToolLike<Fields>;
    if (tool.type === "tool" && tool.useId) tools.set(tool.useId, tool);
  }
  return items.filter((item) => {
    if (item.type !== "permission") return true;
    const ask = item as unknown as AskLike<Fields>;
    const e = ask.event;
    if (Array.isArray(e.questions) && e.questions.length) return true;
    const tool = typeof e.tool_use_id === "string" ? tools.get(e.tool_use_id) : undefined;
    if (!tool || tool.approval || tool.name !== e.tool_name) return true;
    tool.approval = { id: ask.id, event: ask.event, decision: ask.decision };
    return false;
  });
}

/** The badge an answered request leaves on its tool's row. */
export function decisionBadge(decision: string | undefined): { label: string; tone: "ok" | "bad" } | null {
  switch (decision) {
    case "allow":
      return { label: "Allowed", tone: "ok" };
    case "always":
      return { label: "Always allowed", tone: "ok" };
    case "deny":
      return { label: "Denied", tone: "bad" };
    case "lost":
      return { label: "Not answered", tone: "bad" };
    default:
      return null;
  }
}

/** What a plan request's row says once it is answered. */
export function planOutcome(decision: string | undefined): string {
  switch (decision) {
    case "allow":
    case "always":
      return "Plan approved";
    case "deny":
      return "Kept planning";
    case "lost":
      return "Plan not answered";
    default:
      return "Plan";
  }
}

/** A plan request's markdown, and every other field it carries (newer Claude
 * Code versions add prompts to allow): those must be shown too. */
export function planParts(input: unknown): { plan: string; rest: [string, unknown][] } {
  const o = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Fields;
  const plan = typeof o.plan === "string" ? o.plan : "";
  return { plan, rest: Object.entries(o).filter(([k, v]) => !(k === "plan" && typeof v === "string") && v != null) };
}

/** The fields of a request besides its main one (shown as its command) and
 * a description equal to the one shown under it, in input order: the card
 * shows each of them, so nothing of the input is left out. */
export function otherFields(input: unknown, main: string | null, description: string): [string, unknown][] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [];
  return Object.entries(input as Fields).filter(
    ([k, v]) => k !== main && v != null && !(k === "description" && v === description),
  );
}

/** Whether a box scrolled to `top` still has content under its edge. */
export function moreBelow(top: number, view: number, content: number): boolean {
  return content - top - view > 1;
}

/** A command block shows at least this much of its start, in pixels. */
export const MIN_COMMAND = 60;

/** Whether an approval card can't fit `room` even with its command block at
 * its smallest: its Allow would show with the command scrolled away. `card`
 * is all of the card's content, `body` the block's height now and `content`
 * what it holds. */
export function cardSqueezed(room: number, card: number, body: number, content: number): boolean {
  return card - body + Math.min(content, MIN_COMMAND) > room + 1;
}
