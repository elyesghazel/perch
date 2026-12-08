import { test } from "node:test";
import assert from "node:assert/strict";
import type { KeyEventLike } from "../src/keymap.ts";
import { DELETE, MENU_KEYS, menuKeyAction, menuKeyLabel, menuKeyRows, menuKeys } from "../src/menu-keys.ts";
import type { AgentMeta, ScheduleMeta, WatcherMeta } from "../src/protocol.ts";
import { threadChoices } from "../src/threads.ts";
import { scheduleMenu, watcherMenu } from "../src/watch-menu.ts";

function ev(key: string, mods: Partial<KeyEventLike> = {}): KeyEventLike {
  const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : "";
  return {
    key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false,
    getModifierState: () => false, ...mods,
  };
}

const agent = (over: Partial<AgentMeta> = {}) =>
  ({ busy: false, pending: [], settled: false, pinned: false, archived: false, ...over }) as AgentMeta;

// The thread menu as App.tsx builds it.
function threadMenu(a: AgentMeta) {
  return [
    { label: "Open" }, { label: "Open in new pane" }, { label: "Rename" },
    ...threadChoices(a).map((c) => ({ label: c.label, disabled: c.disabled })),
    { label: "Change mode" }, { label: "Copy reply" }, { label: "Fork" }, { label: "Close", danger: true },
  ];
}

const noop = { edit() {}, remove() {}, run: async () => {}, enable: async () => {} };
const menus: Record<string, { label: string; danger?: boolean }[]> = {
  thread: threadMenu(agent()),
  "settled pinned thread": threadMenu(agent({ settled: true, pinned: true })),
  "archived thread": threadChoices(agent({ archived: true })),
  workspace: [
    { label: "New agent here" }, { label: "New terminal" }, { label: "Open diff" }, { label: "Reveal path (copy)" },
    { label: "Trust folder" }, { label: "Untrust folder" }, { label: "Close workspace", danger: true },
  ],
  terminal: [{ label: "Copy" }, { label: "Paste" }, { label: "Select all" }],
  field: [{ label: "Cut" }, { label: "Copy" }, { label: "Paste" }, { label: "Select all" }],
  link: [{ label: "Open" }, { label: "Open in browser" }, { label: "Copy link" }],
  attachment: [{ label: "Open" }, { label: "Open in browser" }, { label: "Copy link" }, { label: "Download" }],
  message: [{ label: "Copy" }, { label: "Copy as markdown" }, { label: "Quote in reply" }, { label: "Rewind to here" }],
  watcher: watcherMenu({ enabled: true, source: { type: "files", dir: "/tmp" } } as WatcherMeta, true, noop),
  schedule: scheduleMenu({ enabled: false } as ScheduleMeta, true, noop),
};

test("the thread menu gets the keys shown next to its entries", () => {
  assert.deepEqual(menuKeys(threadMenu(agent())).map((k) => k && menuKeyLabel(k)),
    ["O", "N", "R", "S", "A", "P", "M", "C", "F", "Del"]);
  assert.deepEqual(menuKeys(threadMenu(agent({ settled: true, pinned: true }))).slice(3, 6), ["s", "a", "p"]);
});

test("every entry of every context menu has a key and no menu repeats one", () => {
  for (const [name, entries] of Object.entries(menus)) {
    const keys = menuKeys(entries);
    assert.ok(keys.every(Boolean), `${name}: ${entries.filter((_, i) => !keys[i]).map((e) => e.label)}`);
    assert.equal(new Set(keys).size, keys.length, name);
  }
});

test("destructive entries take Delete, never a letter", () => {
  for (const entries of Object.values(menus)) {
    menuKeys(entries).forEach((key, i) => assert.equal(key === DELETE, !!entries[i].danger, entries[i].label));
  }
  assert.ok(!Object.values(MENU_KEYS).includes(DELETE));
  assert.deepEqual(menuKeyAction(ev("Delete"), menus.thread), { run: 9 });
  assert.equal(menuKeyAction(ev("c"), [{ label: "Close", danger: true }]), "swallow");
});

test("a key runs its entry, also with Caps Lock or a non-Latin layout", () => {
  assert.deepEqual(menuKeyAction(ev("r"), menus.thread), { run: 2 });
  assert.deepEqual(menuKeyAction(ev("R", { shiftKey: true }), menus.thread), { run: 2 });
  assert.deepEqual(menuKeyAction(ev("к", { code: "KeyR" }), menus.thread), { run: 2 });
});

test("a disabled entry ignores its key, and the key still stops there", () => {
  const busy = threadMenu(agent({ busy: true }));
  assert.equal(busy[3].label, "Settle thread");
  assert.equal(menuKeyAction(ev("s"), busy), "swallow");
  assert.equal(menuKeyAction(ev("f"), [{ label: "Fork", disabled: true }]), "swallow");
});

test("typed keys never leak past an open menu; navigation and browser keys pass", () => {
  for (const key of ["z", "1", "/", "Backspace"]) assert.equal(menuKeyAction(ev(key), menus.thread), "swallow", key);
  for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "Enter", " ", "Escape", "Tab", "Shift"]) {
    assert.equal(menuKeyAction(ev(key), menus.thread), null, key);
  }
  assert.equal(menuKeyAction(ev("r", { ctrlKey: true }), menus.thread), null);
  assert.equal(menuKeyAction(ev("r", { metaKey: true }), menus.thread), null);
  assert.equal(menuKeyAction(ev("r", { altKey: true }), menus.thread), null);
  assert.equal(menuKeyAction(ev("r", { isComposing: true }), menus.thread), null);
});

test("the shortcut overlay lists every menu key once", () => {
  const rows = menuKeyRows();
  assert.equal(new Set(rows.map((r) => r.keys)).size, rows.length);
  assert.deepEqual(rows.map((r) => r.keys), [...new Set([...Object.values(MENU_KEYS)].sort())].map(menuKeyLabel).concat("Del"));
  assert.match(rows.find((r) => r.keys === "R")!.label, /Rename/);
});
