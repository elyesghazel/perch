// How a tool call reads in the chat: an icon, a past-tense label and the one
// thing it acted on, instead of the tool's raw name and its JSON input.
import type { IconName } from "./icons.tsx";

export interface ToolView {
  icon: IconName;
  /** "Read", "Searched the web"; the tool's own name when it is not known. */
  label: string;
  /** What it acted on, in one line. */
  what: string;
  /** The full path or paths behind `what`, for a tooltip. */
  full?: string;
  /** A helper agent the call started (Claude's Task/Agent tool). */
  helper?: { title: string; kind: string };
}

const field = (input: unknown, ...keys: string[]): string => {
  if (!input || typeof input !== "object") return "";
  const o = input as Record<string, unknown>;
  for (const k of keys) if (typeof o[k] === "string" && o[k]) return o[k] as string;
  return "";
};

/** File paths provided by a read tool (including structured agent locations). */
export function readPaths(name: string, input: unknown): string[] {
  if (!["read", "read_file", "view", "view_image"].includes(name.toLowerCase())) return [];
  const path = field(input, "file_path", "path");
  const locations = (input as { locations?: unknown } | null)?.locations;
  return [...(path ? [path] : []), ...(Array.isArray(locations) ? locations.filter((p): p is string => typeof p === "string" && p !== "") : [])];
}

/** The last few parts of a path, so the file name always shows. */
export function shortPath(path: string, parts = 3): string {
  const bits = path.split("/").filter(Boolean);
  return bits.length > parts ? `…/${bits.slice(-parts).join("/")}` : path;
}

/** The file name of a path: the part that must stay readable when a row is cut short. */
export function baseName(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? path;
}

/** Every path as file names, the whole paths kept for a tooltip. */
function files(paths: string[]): Pick<ToolView, "what" | "full"> {
  return { what: paths.map(baseName).join(", "), full: paths.join("\n") };
}

/** A URL without its scheme and a trailing slash. */
function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

/** `mcp__server__tool` as "server: tool". */
function mcpName(name: string): string | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  if (!m) return null;
  const server = m[1].replace(/^claude_ai_/, "").replaceAll("_", " ");
  return `${server}: ${m[2].replaceAll("_", " ")}`;
}

/** `summary` is the input's one-line summary, used when nothing better fits. */
export function toolView(name: string, input: unknown, summary: string): ToolView {
  const key = name.toLowerCase();
  switch (key) {
    case "bash":
    case "shell":
    case "exec_command":
    case "local_shell":
    case "execute":
      return { icon: "term", label: "Ran", what: summary };
    case "read":
    case "read_file":
    case "view":
    case "view_image": {
      const paths = readPaths(name, input);
      return { icon: "file", label: "Read", ...(paths.length ? files(paths) : { what: summary }) };
    }
    case "write":
    case "create_file": {
      const path = field(input, "file_path", "path");
      return { icon: "pencil", label: "Wrote", ...(path ? files([path]) : { what: summary }) };
    }
    case "edit":
    case "multiedit":
    case "notebookedit":
    case "apply_patch":
    case "str_replace":
    case "file_change": {
      const path = field(input, "file_path", "notebook_path", "path");
      return { icon: "pencil", label: "Edited", ...(path ? files([path]) : { what: summary.replace(/^edit /, "") }) };
    }
    case "grep":
    case "glob":
    case "search":
    case "find": {
      const pattern = field(input, "pattern", "query");
      const where = field(input, "path");
      return { icon: "search", label: "Searched", what: pattern ? (where ? `${pattern} in ${shortPath(where, 2)}` : pattern) : summary };
    }
    case "websearch":
    case "web_search":
      return { icon: "globe", label: "Searched the web", what: field(input, "query", "q") || summary };
    case "webfetch":
    case "web_fetch":
    case "fetch": {
      const url = field(input, "url");
      return { icon: "link", label: "Opened", what: url ? shortUrl(url) : summary };
    }
    case "todowrite":
    case "update_plan":
      return { icon: "listCheck", label: "Updated the plan", what: "" };
    case "exitplanmode":
      return { icon: "listCheck", label: "Plan", what: thoughtLine(field(input, "plan")) };
    case "askuserquestion":
      return { icon: "chat", label: "Asked", what: summary };
    case "subagenthandback": {
      const message = field(input, "message", "result", "summary");
      return { icon: "users", label: "Handed back", what: message ? thoughtLine(message) : "" };
    }
    case "task":
    case "agent": {
      const title = field(input, "description") || "Helper agent";
      const kind = field(input, "subagent_type");
      return { icon: "users", label: title, what: "", helper: { title, kind: kind === "general-purpose" ? "" : kind } };
    }
  }
  const mcp = mcpName(name);
  if (mcp) return { icon: "bolt", label: mcp, what: summary === "{}" ? "" : summary };
  return { icon: "bolt", label: name || "Tool", what: summary === "{}" ? "" : summary };
}

const TENSES: Record<string, [running: string, unrun: string]> = {
  Ran: ["Running", "Run"],
  Read: ["Reading", "Read"],
  Wrote: ["Writing", "Write"],
  Edited: ["Editing", "Edit"],
  Searched: ["Searching", "Search"],
  "Searched the web": ["Searching the web", "Search the web"],
  Opened: ["Opening", "Open"],
};

/** A call's label as it stands: "Running" while it runs, "Write" for one
 * that never ran (denied or never answered), else the past tense. */
export function toolLabel(label: string, stage: "done" | "running" | "unrun"): string {
  const tenses = TENSES[label];
  if (!tenses || stage === "done") return label;
  return stage === "running" ? tenses[0] : tenses[1];
}

/** A thought's first line, without markdown emphasis, for its collapsed row. */
export function thoughtLine(text: string): string {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return line.replace(/^#+\s*/, "").replace(/\*\*|__|`/g, "");
}

const RUN_NOUN: Record<string, [string, string]> = {
  Ran: ["command", "commands"],
  Read: ["file", "files"],
  Edited: ["file", "files"],
  Wrote: ["file", "files"],
  Opened: ["page", "pages"],
  Searched: ["search", "searches"],
  "Searched the web": ["web search", "web searches"],
};

/** A folded run of tool calls: "Ran 8 commands", or "Used 5 tools" when they differ. */
export function runTitle(labels: string[]): string {
  const first = labels[0] ?? "";
  const noun = RUN_NOUN[first];
  if (noun && labels.every((l) => l === first)) {
    const verb = first.startsWith("Searched") ? "Ran" : first;
    return `${verb} ${labels.length} ${noun[1]}`;
  }
  return `Used ${labels.length} tools`;
}
