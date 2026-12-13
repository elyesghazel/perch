import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ago,
  emptyForm,
  fillForm,
  formChange,
  formOf,
  formProblem,
  isUrl,
  joinCommand,
  nameFromCommand,
  nameFromUrl,
  pasteNote,
  readPaste,
  serverJson,
  sortServers,
  splitCommand,
  splitFolders,
  stale,
} from "../src/mcp-edit.ts";
import type { McpServerCard } from "../src/protocol.ts";

test("commands split on spaces and keep quoted parts", () => {
  assert.deepEqual(splitCommand("npx -y @acme/server"), ["npx", "-y", "@acme/server"]);
  assert.deepEqual(splitCommand(`run --name "two words" ''`), ["run", "--name", "two words", ""]);
  assert.deepEqual(splitCommand("  "), []);
  const words = ["srv", "two words", `say "hi"`, ""];
  assert.deepEqual(splitCommand(joinCommand(words)), words);
  assert.equal(isUrl("https://mcp.example.test/mcp"), true);
  assert.equal(isUrl("mcp-server"), false);
  assert.deepEqual(splitFolders("/a, /b\n/c"), ["/a", "/b", "/c"]);
});

test("a pasted command fills the name from the package it runs", () => {
  const fill = readPaste("npx -y harbor-db-mcp --readonly")!;
  assert.equal(fill.kind, "command");
  assert.equal(fill.name, "harbor-db");
  assert.equal(fill.command, "npx -y harbor-db-mcp --readonly");
  assert.equal(pasteNote(fill), "Read as a local command. Name and command are filled in below.");
  assert.equal(nameFromCommand(splitCommand("npx -y @scope/server-files@1.2.0 /tmp")), "files");
  assert.equal(nameFromCommand(splitCommand("/opt/tools/notes-mcp --stdio")), "notes");
  assert.equal(nameFromCommand(splitCommand("python3 ./tools/ledger.py")), "ledger");
  assert.equal(nameFromCommand(splitCommand("docker run -i --rm ghcr.io/acme/tickets-mcp-server")), "tickets");
});

test("variables before a command become env rows", () => {
  const fill = readPaste("NOTES_DIR=/srv/notes NOTES_TOKEN='a b' notes-mcp --stdio")!;
  assert.deepEqual(fill.env, [["NOTES_DIR", "/srv/notes"], ["NOTES_TOKEN", "a b"]]);
  assert.equal(fill.command, "notes-mcp --stdio");
  assert.equal(pasteNote(fill), "Read as a local command. Name, command and 2 variables are filled in below.");
});

test("a pasted URL fills the name from its host", () => {
  const fill = readPaste("  https://mcp.tracker.example/v1 ")!;
  assert.deepEqual([fill.kind, fill.name, fill.url], ["url", "tracker", "https://mcp.tracker.example/v1"]);
  assert.equal(pasteNote(fill), "Read as a URL. Name and URL are filled in below.");
  assert.equal(nameFromUrl("http://127.0.0.1:8080/ledger/mcp"), "ledger");
  assert.equal(nameFromUrl("http://localhost:3000/mcp"), "local");
});

test("a pasted JSON config fills command, args and env", () => {
  const fill = readPaste(`{"mcpServers": {"Field Notes": {"command": "npx", "args": ["-y", "fieldnotes-mcp", "--root", "/srv/my notes"], "env": {"NOTES_KEY": "k1"}}}}`)!;
  assert.equal(fill.read, "json");
  assert.equal(fill.name, "field-notes");
  assert.equal(fill.command, `npx -y fieldnotes-mcp --root "/srv/my notes"`);
  assert.deepEqual(fill.env, [["NOTES_KEY", "k1"]]);
  assert.equal(pasteNote(fill), "Read as JSON. Name, command and 1 variable are filled in below.");
  // A part copied from inside a config, and a remote entry with headers.
  const part = readPaste(`"tracker": {"type": "http", "url": "https://mcp.tracker.example/v1", "headers": {"Authorization": "Bearer t"}},`)!;
  assert.deepEqual([part.name, part.kind, part.url], ["tracker", "url", "https://mcp.tracker.example/v1"]);
  assert.deepEqual(part.headers, [["Authorization", "Bearer t"]]);
  assert.equal(readPaste(`{"nothing": 1}`), null);
  assert.equal(readPaste("{not json"), null);
});

test("an agent's own mcp add command is read too", () => {
  const claude = readPaste("claude mcp add --transport stdio -e DB_URL=postgres://h/db harbor -- uvx harbor-db-mcp --readonly")!;
  assert.deepEqual([claude.name, claude.command], ["harbor", "uvx harbor-db-mcp --readonly"]);
  assert.deepEqual(claude.env, [["DB_URL", "postgres://h/db"]]);
  const remote = readPaste(`claude mcp add --transport http tracker https://mcp.tracker.example/v1 --header "Authorization: Bearer t"`)!;
  assert.deepEqual([remote.name, remote.kind, remote.url], ["tracker", "url", "https://mcp.tracker.example/v1"]);
  assert.deepEqual(remote.headers, [["Authorization", "Bearer t"]]);
  const codex = readPaste("codex mcp add notes --env NOTES_DIR=/srv/notes -- notes-mcp")!;
  assert.deepEqual([codex.name, codex.command], ["notes", "notes-mcp"]);
  assert.deepEqual(codex.env, [["NOTES_DIR", "/srv/notes"]]);
  const json = readPaste(`claude mcp add-json ledger '{"command":"ledger-mcp","args":["--ro"]}'`)!;
  assert.deepEqual([json.name, json.command], ["ledger", "ledger-mcp --ro"]);
});

function card(over: Partial<McpServerCard>): McpServerCard {
  return { name: "x", kind: "command", command: ["x"], url: null, env: [], headers: [], projects: [], enabled: true, agents: ["claude", "codex"], probe: null, ...over };
}

const probe = (status: "connected" | "sign_in" | "failing", checked_ms = 0) => ({ status, reason: "", tools: [], checked_ms, took_ms: 5 });

test("servers that need attention come first, the ones turned off last", () => {
  const list = [
    card({ name: "a-ok", probe: probe("connected") }),
    card({ name: "b-off", enabled: false, probe: probe("failing") }),
    card({ name: "c-new" }),
    card({ name: "d-sign", probe: probe("sign_in") }),
    card({ name: "e-bad", probe: probe("failing") }),
    card({ name: "a-bad", probe: probe("failing") }),
  ];
  assert.deepEqual(sortServers(list).map((s) => s.name), ["a-bad", "e-bad", "d-sign", "c-new", "a-ok", "b-off"]);
});

test("a new server's change has everything, an edit only what changed", () => {
  const form = fillForm(emptyForm(), readPaste("HARBOR_DB_URL=pg://x uvx harbor-db-mcp")!);
  assert.equal(formProblem(form), null);
  assert.deepEqual(formChange(form), { command: ["uvx", "harbor-db-mcp"], env_set: { HARBOR_DB_URL: "pg://x" } });
  assert.deepEqual(formChange({ ...form, agents: ["claude"], everyFolder: false, folders: ["/srv/a"] }), {
    command: ["uvx", "harbor-db-mcp"], projects: ["/srv/a"], agents: ["claude"], env_set: { HARBOR_DB_URL: "pg://x" },
  });
  const saved = card({ name: "harbor-db", command: ["uvx", "harbor-db-mcp"], env: ["HARBOR_DB_URL", "OLD"] });
  const edit = formOf(saved);
  assert.deepEqual(formChange(edit, saved), {});
  edit.agents = ["codex"];
  edit.env = [{ name: "HARBOR_DB_URL", value: "", saved: true }, { name: "NEW_KEY", value: "v", saved: false }];
  assert.deepEqual(formChange(edit, saved), { agents: ["codex"], env_set: { NEW_KEY: "v" }, env_remove: ["OLD"] });
  // A command server switched to a URL.
  assert.deepEqual(formChange({ ...formOf(saved), kind: "url", url: "https://h.test/mcp", env: [] }, saved), { url: "https://h.test/mcp" });
  assert.equal(formProblem({ ...edit, agents: [] }), "Share it with at least one agent, or turn it off.");
  assert.equal(formProblem({ ...edit, name: "Bad Name" }), "A name is lowercase letters, digits, - and _.");
});

test("copy as JSON never holds a secret, and old results are tested again", () => {
  const json = JSON.parse(serverJson(card({ name: "db", command: ["db-mcp", "--ro"], env: ["DB_TOKEN"] })));
  assert.deepEqual(json, { mcpServers: { db: { command: "db-mcp", args: ["--ro"], env: { DB_TOKEN: "<set in perch>" } } } });
  const now = 100 * 60_000;
  assert.equal(ago(now - 5_000, now), "just now");
  assert.equal(ago(now - 4 * 60_000, now), "4 min ago");
  assert.equal(ago(now - 3 * 3_600_000, now), "3 h ago");
  assert.equal(stale(card({}), now), true);
  assert.equal(stale(card({ probe: probe("connected", now - 60_000) }), now), false);
  assert.equal(stale(card({ probe: probe("connected", now - 20 * 60_000) }), now), true);
  assert.equal(stale(card({ enabled: false }), now), false);
});
