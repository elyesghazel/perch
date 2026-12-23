import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fieldActions, fileCardMenu, linkActions, messageMenu, routeContextMenu, selectionMenu, terminalMenu,
  threadMenu, workspaceMenu, type FileCardMenuInput, type MessageMenuInput, type ThreadMenuInput, type WorkspaceMenuInput,
} from "../src/context-menus.ts";
import type { AgentMeta, PaneMeta, WorkspaceMeta } from "../src/protocol.ts";

const labels = (items: { label: string }[]) => items.map((i) => i.label);
const off = (items: { label: string; disabled?: boolean }[]) => items.filter((i) => i.disabled).map((i) => i.label);

const agent = (over: Partial<AgentMeta> = {}) =>
  ({ id: "a", busy: false, running: true, pending: [], settled: false, pinned: false, archived: false,
    provider: "claude", ...over }) as AgentMeta;
const pane = (a?: AgentMeta) => ({ id: 1, title: "t", agent: a }) as unknown as PaneMeta;

function thread(over: Partial<ThreadMenuInput> = {}, a: AgentMeta | undefined = agent()) {
  const calls: string[] = [];
  const log = (name: string) => () => { calls.push(name); };
  const input: ThreadMenuInput = {
    meta: pane(a), live: true, commands: true, threads: true, canMove: true, canSplit: true, instance: {},
    open: log("open"), split: log("split"), rename: log("rename"), choose: (x) => { calls.push(x); },
    mode: log("mode"), watchPr: log("watch"), copyReply: async () => "reply", fork: log("fork"),
    restore: log("restore"), close: log("close"), ...over,
  };
  return { items: threadMenu(input), calls };
}

test("agent thread menu lists every action of the issue", () => {
  const { items } = thread();
  assert.deepEqual(labels(items), [
    "Open", "Open in new pane", "Rename", "Settle thread", "Archive thread", "Pin thread",
    "Change mode", "Watch a pull request", "Copy reply", "Fork", "Close",
  ]);
  assert.deepEqual(off(items), ["Fork"], "fork is Codex-only");
  assert.equal(items.at(-1)!.danger, true);
  assert.equal(items.filter((i) => i.danger).length, 1);
});

test("a Codex pet's thread menu picks no mode: it runs in its thread's", () => {
  const pet = agent({ provider: "codex", profile: { handle: "ada" } as never });
  assert.ok(off(thread({}, pet).items).includes("Change mode"));
  assert.ok(!off(thread({}, agent({ provider: "codex" })).items).includes("Change mode"));
  assert.ok(!off(thread({}, agent({ profile: { handle: "ada" } as never })).items).includes("Change mode"));
});

test("thread menu entries run their handler", async () => {
  const { items, calls } = thread({}, agent({ provider: "codex" }));
  for (const item of items.filter((i) => i.label !== "Copy reply")) await item.run(); // Copy reply needs a clipboard
  assert.deepEqual(calls, ["open", "split", "rename", "settle", "archive", "pin", "mode", "watch", "fork", "close"]);
});

test("a pinned or settled thread offers the opposite entries", () => {
  assert.deepEqual(labels(thread({}, agent({ settled: true, pinned: true })).items).slice(3, 6),
    ["Unsettle thread", "Archive thread", "Unpin thread"]);
});

test("an archived thread only offers Restore", async () => {
  const { items, calls } = thread({}, agent({ archived: true }));
  assert.deepEqual(labels(items), ["Restore thread"]);
  await items[0].run();
  assert.deepEqual(calls, ["restore"]);
  assert.deepEqual(off(thread({ live: false }, agent({ archived: true })).items), ["Restore thread"]);
});

test("a thread that is busy, or a daemon without commands, disables what it can't do", () => {
  assert.deepEqual(off(thread({}, agent({ busy: true, provider: "codex" })).items),
    ["Settle thread", "Archive thread", "Copy reply", "Fork"]);
  assert.deepEqual(off(thread({ commands: false, instance: null }).items),
    ["Change mode", "Copy reply", "Fork", "Close"]);
  assert.ok(!labels(thread({ commands: false }).items).includes("Rename"));
  assert.ok(!labels(thread({ threads: false }).items).includes("Pin thread"));
  assert.deepEqual(off(thread({ live: false }).items).length, labels(thread().items).length - 1,
    "offline: only Open stays");
  assert.deepEqual(off(thread({ canSplit: false }).items), ["Open in new pane", "Fork"]);
});

test("a terminal pane has no agent entries", () => {
  assert.deepEqual(labels(thread({ meta: pane() }).items), ["Open", "Open in new pane", "Close"]);
});

function workspace(over: Partial<WorkspaceMenuInput> = {}) {
  const calls: unknown[] = [];
  const input: WorkspaceMenuInput = {
    ws: { id: 1 } as WorkspaceMeta, folder: "/home/me/code", live: true, diff: true, hasChanges: true,
    commands: true, instance: {},
    newAgent: (f) => { calls.push(["agent", f]); }, newTerminal: (f) => { calls.push(["term", f]); },
    openDiff: () => { calls.push("diff"); }, trust: (t) => { calls.push(["trust", t]); }, close: () => { calls.push("close"); },
    ...over,
  };
  return { items: workspaceMenu(input), calls };
}

test("workspace menu lists every action of the issue and runs them", async () => {
  const { items, calls } = workspace();
  assert.deepEqual(labels(items), [
    "New agent here", "New terminal", "Open diff", "Reveal path (copy)", "Trust folder", "Untrust folder", "Close workspace",
  ]);
  assert.deepEqual(off(items), []);
  assert.equal(items.at(-1)!.danger, true);
  for (const item of items.filter((i) => i.label !== "Reveal path (copy)")) await item.run();
  assert.deepEqual(calls, [["agent", "/home/me/code"], ["term", "/home/me/code"], "diff", ["trust", true], ["trust", false], "close"]);
});

test("workspace menu disables what its folder or daemon can't do", () => {
  assert.deepEqual(off(workspace({ folder: undefined }).items), ["New agent here", "New terminal", "Reveal path (copy)"]);
  assert.deepEqual(off(workspace({ diff: false }).items), ["Open diff"]);
  assert.deepEqual(off(workspace({ hasChanges: false }).items), ["Open diff"]);
  assert.deepEqual(labels(workspace({ commands: false }).items),
    ["New agent here", "New terminal", "Open diff", "Reveal path (copy)", "Close workspace"]);
  assert.equal(off(workspace({ live: false }).items).length, 6);
});

function message(over: Partial<MessageMenuInput> = {}) {
  const calls: string[] = [];
  const input: MessageMenuInput = {
    shown: "shown", markdown: "a\nb", live: true, rewindEdit: false, rewindTurn: false, forking: false,
    quote: (q) => { calls.push(q); }, rewind: () => { calls.push("rewind"); }, fork: () => { calls.push("fork"); }, ...over,
  };
  return { items: messageMenu(input), calls };
}

test("message menu: Copy, Copy as markdown, Quote in reply, plus Rewind where it applies", async () => {
  assert.deepEqual(labels(message().items), ["Copy", "Copy as markdown", "Quote in reply"]);
  const edit = message({ rewindEdit: true });
  assert.deepEqual(labels(edit.items), ["Copy", "Copy as markdown", "Quote in reply", "Rewind to here"]);
  await edit.items[2].run();
  await edit.items[3].run();
  assert.deepEqual(edit.calls, ["> a\n> b", "rewind"]);
  const turn = message({ rewindTurn: true });
  assert.equal(labels(turn.items).at(-1), "Rewind to here");
  await turn.items.at(-1)!.run();
  assert.deepEqual(turn.calls, ["fork"]);
  assert.deepEqual(off(message({ live: false, rewindEdit: true, forking: true }).items), ["Quote in reply", "Rewind to here"]);
});

function card(over: Partial<FileCardMenuInput> = {}) {
  const calls: string[] = [];
  const input: FileCardMenuInput = {
    preview: false, url: "https://x/f", openPreview: () => { calls.push("preview"); }, save: () => { calls.push("save"); },
    openBrowser: () => { calls.push("browser"); }, ...over,
  };
  return { items: fileCardMenu(input), calls };
}

test("file card menu: Open, Open in browser, Copy link, Download", async () => {
  const plain = card();
  assert.deepEqual(labels(plain.items), ["Open", "Open in browser", "Copy link", "Download"]);
  await plain.items[0].run();
  await plain.items[1].run();
  await plain.items[3].run();
  assert.deepEqual(plain.calls, ["save", "browser", "save"]);
  const previewable = card({ preview: true });
  await previewable.items[0].run();
  assert.deepEqual(previewable.calls, ["preview"]);
});

test("terminal menu keeps its own copy and paste", async () => {
  const calls: string[] = [];
  const items = terminalMenu({
    hasSelection: false, live: false, copy: () => { calls.push("copy"); }, paste: () => { calls.push("paste"); },
    selectAll: () => { calls.push("all"); }, clear: () => { calls.push("clear"); },
  });
  assert.deepEqual(labels(items), ["Copy", "Paste", "Select all", "Clear selection"]);
  assert.deepEqual(off(items), ["Copy", "Paste", "Clear selection"]);
  for (const item of items) await item.run();
  assert.deepEqual(calls, ["copy", "paste", "all", "clear"], "its own actions, not the page's clipboard");
});

function field(over: Record<string, unknown> = {}) {
  return { selectionStart: 0, selectionEnd: 0, type: "text", disabled: false, readOnly: false, value: "hello", ...over } as never;
}

test("text field menu: Cut, Copy, Paste, Select all", () => {
  assert.deepEqual(labels(fieldActions(field())), ["Cut", "Copy", "Paste", "Select all"]);
  assert.deepEqual(off(fieldActions(field())), ["Cut", "Copy"], "nothing selected");
  assert.deepEqual(off(fieldActions(field({ selectionEnd: 3 }))), []);
  assert.deepEqual(off(fieldActions(field({ value: "" }))), ["Cut", "Copy", "Select all"]);
  assert.deepEqual(labels(fieldActions(field({ readOnly: true }))), ["Copy", "Select all"]);
});

test("passwords, disabled and non-text fields get no menu", () => {
  assert.deepEqual(fieldActions(field({ type: "password" })), []);
  assert.deepEqual(fieldActions(field({ disabled: true })), []);
  assert.deepEqual(fieldActions(field({ selectionStart: null })), []);
});

test("selection menu copies the selected text", () => {
  assert.deepEqual(labels(selectionMenu("x")), ["Copy selection"]);
});

function link(href: string, download = false) {
  return { href, hasAttribute: (n: string) => n === "download" && download, click() {} } as never;
}

test("link menu: Open, Open in browser, Copy link; a download link offers Download", () => {
  assert.deepEqual(labels(linkActions(link("https://example.com/a"))), ["Open", "Open in browser", "Copy link"]);
  assert.deepEqual(labels(linkActions(link("https://example.com/a.zip", true))), ["Download", "Copy link"]);
});

test("a link with an unsafe target gets no menu", () => {
  assert.deepEqual(linkActions(link("javascript:alert(1)")), []);
  assert.deepEqual(linkActions(link("data:text/html,x")), []);
});

test("copy link puts the link on the clipboard", async () => {
  const written: string[] = [];
  Object.defineProperty(globalThis, "navigator", {
    value: { clipboard: { writeText: async (t: string) => { written.push(t); } } }, configurable: true,
  });
  const items = linkActions(link("https://example.com/a"));
  await items.find((i) => i.label === "Copy link")!.run();
  assert.deepEqual(written, ["https://example.com/a"]);
});

function route(target: unknown, o: { native?: boolean; menu?: boolean; element?: boolean } = {}) {
  const log = { prevented: 0, opened: 0 };
  routeContextMenu({ preventDefault: () => { log.prevented++; }, target }, {
    native: o.native ?? false, isElement: () => o.element ?? true, inMenu: () => o.menu ?? false, open: () => { log.opened++; },
  });
  return log;
}

test("the browser's own menu is prevented, also on empty space and outside elements", () => {
  assert.deepEqual(route({}), { prevented: 1, opened: 1 });
  assert.deepEqual(route({}, { element: false }), { prevented: 1, opened: 0 }, "document or window target");
  assert.deepEqual(route(null, { element: false }), { prevented: 1, opened: 0 });
});

test("a right-click on perch's own menu is prevented and does not reopen it", () => {
  assert.deepEqual(route({}, { menu: true }), { prevented: 1, opened: 0 });
});

test("only the development setting lets the browser's menu through", () => {
  assert.deepEqual(route({}, { native: true }), { prevented: 0, opened: 0 });
});
