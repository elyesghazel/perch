// What a permission request shows and what its summary may hide (#136).
// Pure functions, kept apart from the view so they can be tested.
import type { AgentEvent, PendingPermission } from "./protocol.ts";
import { visible } from "./visible.ts";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

export type Change = { path: string; kind: string; diff: string; movedTo: string };

/** The changes of a Codex file change (`apply_patch`), or null for anything else. */
export function codexChanges(tool: string, input: unknown): Change[] | null {
  if (tool !== "apply_patch" || !input || typeof input !== "object") return null;
  const changes = (input as Record<string, unknown>).changes;
  if (!Array.isArray(changes)) return null;
  return changes.map((c) => {
    const o = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
    const k = (o.kind && typeof o.kind === "object" ? o.kind : {}) as Record<string, unknown>;
    const kind = (str(k.type) || str(o.kind)) + (str(k.move_path) ? ` (move to ${str(k.move_path)})` : "");
    return { path: str(o.path), kind, diff: str(o.diff), movedTo: str(k.move_path) };
  });
}

/** The files a Codex file change touches, or null for other inputs. */
export function changedPaths(tool: string, input: unknown): string[] | null {
  return codexChanges(tool, input)?.map((c) => c.path).filter(Boolean) ?? null;
}

const SUMMARY_KEYS = ["command", "file_path", "path", "pattern", "url", "description"];

/** The field a summary shows, when the input has one. */
export function mainKey(input: unknown): string | null {
  if (input && typeof input === "object") {
    const o = input as Record<string, unknown>;
    for (const key of SUMMARY_KEYS) {
      if (typeof o[key] === "string") return key;
    }
  }
  return null;
}

export function mainText(input: unknown): string | null {
  const key = mainKey(input);
  return key === null ? null : ((input as Record<string, unknown>)[key] as string);
}

/** Whether `inputSummary` shows all of the input (the daemon's
 * `summary_whole`): besides the summarized field only a `description`, and a
 * Codex command's `cwd`, may be left out. */
function summaryShowsAll(tool: string, input: unknown): boolean {
  // Its summary is the first question only, and another agent may use the name.
  if (tool === "AskUserQuestion" || codexChanges(tool, input) !== null) return false;
  const key = mainKey(input);
  if (key === null) return (JSON.stringify(input) ?? "").length <= 200;
  const o = input as Record<string, unknown>;
  const text = o[key] as string;
  return (
    text.length <= 200 &&
    !/[\r\n]/.test(text) &&
    Object.entries(o).every(([k, v]) => k === key || v === null || k === "description" || (tool === "shell" && k === "cwd"))
  );
}

/** A one-line summary of a tool input, like the terminal view's. Lines it
 * leaves out are counted, never hidden. */
export function inputSummary(input: unknown, tool = ""): string {
  const changes = changedPaths(tool, input);
  if (changes !== null) {
    const first = changes[0] ?? "(no files)";
    const more = changes.length - 1;
    return visible(more > 0 ? `edit ${first} (+${more} more file${more === 1 ? "" : "s"})` : `edit ${first}`);
  }
  // Claude's questions: the first one, not their JSON.
  const asked = tool === "AskUserQuestion" ? (input as { questions?: unknown } | null)?.questions : null;
  if (Array.isArray(asked) && typeof asked[0]?.question === "string") {
    const chars = Array.from(asked[0].question as string);
    const first = chars.length > 200 ? chars.slice(0, 200).join("") + "..." : chars.join("");
    const more = asked.length - 1;
    return visible(more > 0 ? `${first} (+${more} more question${more === 1 ? "" : "s"})` : first);
  }
  const main = mainText(input);
  if (main !== null) {
    const lines = main.split(/\r\n|\r|\n/);
    const first = lines[0].length > 200 ? lines[0].slice(0, 200) + "..." : lines[0];
    const more = lines.length - 1;
    return visible(more > 0 ? `${first} (+${more} more line${more === 1 ? "" : "s"})` : first);
  }
  const text = JSON.stringify(input) ?? "";
  return visible(text.length > 200 ? text.slice(0, 200) + "..." : text);
}

/** Whether a view that shows only a summary of the input may offer Allow:
 * only when that summary is all of it. */
export function quickAllow(pending: PendingPermission): boolean {
  return pending.needs_review !== true && pending.truncated !== true && summaryShowsAll(pending.tool_name, pending.input);
}

/** Whether the open card drew the whole input of its request: only then may
 * the client claim `full_view`, which lets the daemon accept Allow for a
 * request that needs review (#136). The event must carry the input and not
 * be marked clipped; the card draws every field of it. */
export function showsAllInput(event: AgentEvent | undefined): boolean {
  return event !== undefined && event.input !== undefined && event.truncated !== true;
}

