// MCP server helpers (#84, #344): split a command line the way a shell would
// for plain quoting, read a pasted command, URL or JSON snippet into the
// form, turn the form into an `mcp_set` change, and order the servers so the
// ones that need attention come first.

import type { McpAgent, McpChange, McpServerCard } from "./protocol";

/** Split on whitespace, keeping "double" or 'single' quoted parts together. */
export function splitCommand(text: string): string[] {
  const out: string[] = [];
  let word = "";
  let quote: string | null = null;
  let has = false;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || word) out.push(word);
      word = "";
      has = false;
    } else {
      word += ch;
    }
  }
  if (has || word) out.push(word);
  return out;
}

/** The other way: one line that `splitCommand` reads back the same. */
export function joinCommand(words: string[]): string {
  return words
    .map((w) => {
      if (w && !/[\s"']/.test(w)) return w;
      return w.includes('"') ? `'${w}'` : `"${w}"`;
    })
    .join(" ");
}

/** The folders field: one absolute path per line or comma. */
export function splitFolders(text: string): string[] {
  return text
    .split(/[\n,]+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** A URL target, else a command. */
export function isUrl(target: string): boolean {
  return /^https?:\/\//.test(target.trim());
}

const NAME_MAX = 40;

/** A server name the daemon takes: lowercase letters, digits, - and _. */
export function cleanName(raw: string): string {
  const name = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, NAME_MAX)
    .replace(/[-_]+$/, "");
  return name === "perch" ? "perch-server" : name;
}

/** Words that run a package rather than name it. */
const RUNNERS = new Set(["npx", "bunx", "pnpx", "uvx", "pipx", "node", "deno", "bun", "python", "python3", "uv", "pnpm", "yarn", "run", "dlx", "tool", "exec", "docker", "podman"]);

/** A name for a server from its command: the package or script it runs,
    without a version, scope, extension or "mcp"/"server" around it. */
export function nameFromCommand(words: string[]): string {
  const main = words.find((w) => !w.startsWith("-") && !RUNNERS.has(w)) ?? words[0] ?? "";
  const base = (main.split("/").pop() ?? "").replace(/(.)@.*$/, "$1").replace(/\.(m?js|ts|py)$/, "");
  let name = cleanName(base);
  for (const fix of [/^mcp-server-/, /^server-/, /^mcp-/, /-mcp-server$/, /-server-mcp$/, /-mcp$/, /-server$/]) {
    const cut = name.replace(fix, "");
    if (cut && cut !== name) {
      name = cut;
      break;
    }
  }
  return name || "server";
}

/** A name for a server from its URL: the host's own label, or for a local
    address the last part of the path. */
export function nameFromUrl(url: string): string {
  let host = "";
  let path: string[] = [];
  try {
    const u = new URL(url);
    host = u.hostname;
    path = u.pathname.split("/").filter(Boolean);
  } catch {
    return "server";
  }
  const local = host === "localhost" || /^[\d.]+$/.test(host) || host.startsWith("[");
  if (!local) {
    const labels = host.split(".").filter((l) => !["www", "mcp", "api"].includes(l));
    if (labels.length > 1) labels.pop();
    const name = cleanName(labels[0] ?? "");
    if (name) return name;
  }
  const part = [...path].reverse().find((p) => !/^(mcp|sse|v\d+|api)$/i.test(p));
  return cleanName(part ?? "") || "local";
}

/** What a paste filled in. */
export interface PasteFill {
  /** How it was read. */
  read: "json" | "command" | "url";
  name: string;
  kind: "command" | "url";
  command: string;
  url: string;
  env: [string, string][];
  headers: [string, string][];
}

function pairs(value: unknown): [string, string][] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string");
}

/** One server entry of a JSON config: a command with args and env, or a URL
    with headers. */
function fromEntry(name: string, entry: Record<string, unknown>): PasteFill | null {
  const url = typeof entry.url === "string" ? entry.url : typeof entry.serverUrl === "string" ? entry.serverUrl : null;
  if (url) {
    return { read: "json", name: cleanName(name) || nameFromUrl(url), kind: "url", command: "", url, env: [], headers: pairs(entry.headers) };
  }
  if (typeof entry.command !== "string") return null;
  const args = Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === "string") : [];
  const words = [...splitCommand(entry.command), ...args];
  return {
    read: "json",
    name: cleanName(name) || nameFromCommand(words),
    kind: "command",
    command: joinCommand(words),
    url: "",
    env: pairs(entry.env),
    headers: [],
  };
}

function fromJson(text: string, named = ""): PasteFill | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // A part copied from inside a config: "name": { ... }
    if (!text.startsWith('"')) return null;
    try {
      value = JSON.parse(`{${text.replace(/,\s*$/, "")}}`);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const object = value as Record<string, unknown>;
  if ("command" in object || "url" in object || "serverUrl" in object) return fromEntry(named, object);
  const servers = (object.mcpServers ?? object.servers ?? object) as Record<string, unknown>;
  if (!servers || typeof servers !== "object") return null;
  for (const [name, entry] of Object.entries(servers)) {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const fill = fromEntry(name, entry as Record<string, unknown>);
      if (fill) return fill;
    }
  }
  return null;
}

/** Options of the agents' own `mcp add` commands that take a value. */
const ADD_VALUE = new Set(["-t", "--transport", "-s", "--scope", "-e", "--env", "-H", "--header", "--url", "--bearer-token-env-var"]);

/** `claude mcp add ...` or `codex mcp add ...`, as their docs write them. */
function fromAddCommand(words: string[]): PasteFill | null {
  const at = words.findIndex((w, i) => w === "mcp" && (words[i + 1] === "add" || words[i + 1] === "add-json"));
  if (at < 0 || at > 1) return null;
  const rest = words.slice(at + 2);
  if (words[at + 1] === "add-json") {
    const name = rest.find((w) => !w.startsWith("-")) ?? "";
    const json = rest[rest.indexOf(name) + 1] ?? "";
    return fromJson(json, name);
  }
  const env: [string, string][] = [];
  const headers: [string, string][] = [];
  const plain: string[] = [];
  let url = "";
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === "--") {
      plain.push(...rest.slice(i + 1));
      break;
    }
    const [flag, inline] = word.startsWith("--") && word.includes("=") ? [word.slice(0, word.indexOf("=")), word.slice(word.indexOf("=") + 1)] : [word, null];
    if (ADD_VALUE.has(flag)) {
      const value = inline ?? rest[++i] ?? "";
      if (flag === "-e" || flag === "--env") {
        const eq = value.indexOf("=");
        if (eq > 0) env.push([value.slice(0, eq), value.slice(eq + 1)]);
      } else if (flag === "-H" || flag === "--header") {
        const colon = value.indexOf(":");
        if (colon > 0) headers.push([value.slice(0, colon).trim(), value.slice(colon + 1).trim()]);
      } else if (flag === "--url") {
        url = value;
      }
    } else if (word.startsWith("-") && !plain.length) {
      continue;
    } else {
      plain.push(word);
    }
  }
  const [name = "", ...target] = plain;
  if (!url && target.length === 1 && isUrl(target[0])) url = target[0];
  if (url) return { read: "command", name: cleanName(name) || nameFromUrl(url), kind: "url", command: "", url, env: [], headers };
  if (!target.length) return null;
  return { read: "command", name: cleanName(name) || nameFromCommand(target), kind: "command", command: joinCommand(target), url: "", env, headers: [] };
}

/** Read what was pasted into the add sheet: a JSON config, a URL, or a
    command line (with `NAME=value` before it, or an agent's `mcp add`). */
export function readPaste(text: string): PasteFill | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (/^[{"]/.test(trimmed)) return fromJson(trimmed);
  if (isUrl(trimmed) && !/\s/.test(trimmed)) {
    return { read: "url", name: nameFromUrl(trimmed), kind: "url", command: "", url: trimmed, env: [], headers: [] };
  }
  const words = splitCommand(trimmed.replace(/\\\r?\n/g, " "));
  const added = fromAddCommand(words);
  if (added) return added;
  const env: [string, string][] = [];
  let start = words[0] === "env" ? 1 : 0;
  for (; start < words.length; start++) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(words[start]);
    if (!m) break;
    env.push([m[1], m[2]]);
  }
  const command = words.slice(start);
  if (!command.length) return null;
  return { read: "command", name: nameFromCommand(command), kind: "command", command: joinCommand(command), url: "", env, headers: [] };
}

/** The line under the paste box on what was filled in. */
export function pasteNote(fill: PasteFill): string {
  const how = fill.read === "json" ? "Read as JSON" : fill.kind === "url" ? "Read as a URL" : "Read as a local command";
  const filled = ["name", fill.kind === "url" ? "URL" : "command"];
  const secrets = fill.kind === "url" ? fill.headers.length : fill.env.length;
  if (secrets) filled.push(`${secrets} ${fill.kind === "url" ? "header" : "variable"}${secrets > 1 ? "s" : ""}`);
  const list = filled.length > 2 ? `${filled.slice(0, -1).join(", ")} and ${filled.at(-1)}` : filled.join(" and ");
  return `${how}. ${list[0].toUpperCase()}${list.slice(1)} ${filled.length > 1 ? "are" : "is"} filled in below.`;
}

/** One env or header row of the sheet. A saved one has no value here (the
    daemon never sends it); typing one replaces it. */
export interface SecretRow {
  name: string;
  value: string;
  saved: boolean;
}

/** The add/edit sheet's fields. */
export interface McpForm {
  name: string;
  kind: "command" | "url";
  command: string;
  url: string;
  env: SecretRow[];
  headers: SecretRow[];
  everyFolder: boolean;
  folders: string[];
  agents: McpAgent[];
}

export const AGENTS: McpAgent[] = ["claude", "codex"];

export function emptyForm(): McpForm {
  return { name: "", kind: "command", command: "", url: "", env: [], headers: [], everyFolder: true, folders: [], agents: [...AGENTS] };
}

/** The sheet for a saved server. */
export function formOf(server: McpServerCard): McpForm {
  return {
    name: server.name,
    kind: server.kind,
    command: server.kind === "command" ? joinCommand(server.command) : "",
    // A URL with a query comes back cut ("?…"): left empty, it stays as saved.
    url: server.url && !server.url.endsWith("?…") ? server.url : "",
    env: server.env.map((name) => ({ name, value: "", saved: true })),
    headers: server.headers.map((name) => ({ name, value: "", saved: true })),
    everyFolder: server.projects.length === 0,
    folders: server.projects,
    agents: server.agents,
  };
}

/** The form with a paste's fields in it; what the paste leaves out stays. */
export function fillForm(form: McpForm, fill: PasteFill): McpForm {
  const rows = (list: [string, string][]) => list.map(([name, value]) => ({ name, value, saved: false }));
  return {
    ...form,
    name: form.name || fill.name,
    kind: fill.kind,
    command: fill.command || form.command,
    url: fill.url || form.url,
    env: fill.env.length ? rows(fill.env) : form.env,
    headers: fill.headers.length ? rows(fill.headers) : form.headers,
  };
}

/** Why the sheet can't be saved yet, or null. */
export function formProblem(form: McpForm, saved?: McpServerCard): string | null {
  if (!cleanName(form.name) || cleanName(form.name) !== form.name) return "A name is lowercase letters, digits, - and _.";
  if (form.kind === "command" && !splitCommand(form.command).length) return "Add the command that starts the server.";
  if (form.kind === "url" && !isUrl(form.url) && !(saved?.kind === "url" && saved.url && !form.url)) return "Add an http(s) URL.";
  if (!form.everyFolder && !form.folders.length) return "Add a folder, or pick Every folder.";
  if (!form.agents.length) return "Share it with at least one agent, or turn it off.";
  const rows = form.kind === "url" ? form.headers : form.env;
  if (rows.some((r) => !r.name.trim() && r.value)) return "A value needs a name.";
  if (rows.some((r) => r.name.trim() && !r.saved && !r.value)) return "A new variable needs a value.";
  return null;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** The `mcp_set` change the sheet makes: everything for a new server, only
    what changed for a saved one. */
export function formChange(form: McpForm, saved?: McpServerCard): McpChange {
  const change: McpChange = {};
  const url = form.kind === "url";
  if (url) {
    if (!saved || saved.kind !== "url" || (form.url && form.url !== saved.url)) change.url = form.url.trim();
  } else {
    const words = splitCommand(form.command);
    if (!saved || saved.kind !== "command" || !sameList(words, saved.command)) change.command = words;
    if (saved?.kind === "url") change.url = "";
  }
  const projects = form.everyFolder ? [] : form.folders;
  if (!saved || !sameList(projects, saved.projects)) {
    if (saved || projects.length) change.projects = projects;
  }
  const agents = AGENTS.filter((a) => form.agents.includes(a));
  if (!saved || !sameList(agents, saved.agents)) {
    if (saved || agents.length < AGENTS.length) change.agents = agents;
  }
  const rows = (url ? form.headers : form.env).filter((r) => r.name.trim());
  const set = Object.fromEntries(rows.filter((r) => r.value).map((r) => [r.name.trim(), r.value]));
  const kept = new Set(rows.map((r) => r.name.trim()));
  const gone = saved && saved.kind === form.kind ? (url ? saved.headers : saved.env).filter((n) => !kept.has(n)) : [];
  if (Object.keys(set).length) {
    if (url) change.header_set = set;
    else change.env_set = set;
  }
  if (gone.length) {
    if (url) change.header_remove = gone;
    else change.env_remove = gone;
  }
  return change;
}

/** A server's config as JSON for an agent's own config file. Secret values
    never reach this client, so they are left as a placeholder. */
export function serverJson(server: McpServerCard): string {
  const hidden = (names: string[]) => Object.fromEntries(names.map((n) => [n, "<set in perch>"]));
  const entry: Record<string, unknown> =
    server.kind === "url"
      ? { type: "http", url: server.url, ...(server.headers.length ? { headers: hidden(server.headers) } : {}) }
      : { command: server.command[0], args: server.command.slice(1), ...(server.env.length ? { env: hidden(server.env) } : {}) };
  return JSON.stringify({ mcpServers: { [server.name]: entry } }, null, 2);
}

/** What a server's card shows as its state. `checking`: no result yet. */
export type McpState = "failing" | "sign_in" | "checking" | "connected" | "off";

export function serverState(server: McpServerCard): McpState {
  if (!server.enabled) return "off";
  return server.probe?.status ?? "checking";
}

const RANK: Record<McpState, number> = { failing: 0, sign_in: 1, checking: 2, connected: 3, off: 4 };

/** The servers that need attention first (failing, then sign in), the ones
    turned off last; by name within each. */
export function sortServers(servers: McpServerCard[]): McpServerCard[] {
  return [...servers].sort((a, b) => RANK[serverState(a)] - RANK[serverState(b)] || a.name.localeCompare(b.name));
}

/** "just now", "4 min ago", "2 h ago", "3 days ago". */
export function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return `${d} day${d > 1 ? "s" : ""} ago`;
}

/** Whether the page should test a server again when it opens: no result
    while it is unchanged, or one older than `maxAge`. */
export function stale(server: McpServerCard, now: number, maxAge = 15 * 60_000): boolean {
  return server.enabled && (!server.probe || now - server.probe.checked_ms > maxAge);
}
