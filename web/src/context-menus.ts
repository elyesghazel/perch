// The items of every perch context menu, as plain functions of what they need,
// so tests can check each menu without a browser (#108).
import type { ContextAction } from "./context-menu";
import { safeHref } from "./markdown.ts";
import { inheritsMode } from "./mode-badge.ts";
import type { PaneMeta, ThreadAction, WorkspaceMeta } from "./protocol";
import { threadChoices } from "./threads.ts";

export async function copyContextText(text: string | Promise<string>) {
  if (!navigator.clipboard) {
    if (typeof text !== "string") void text.catch(() => undefined);
    throw new Error("Clipboard is unavailable in this window.");
  }
  if (typeof text === "string") {
    await navigator.clipboard.writeText(text);
  } else if (typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
    // Start the clipboard operation in the click, even if the data is still loading.
    await navigator.clipboard.write([new ClipboardItem({
      "text/plain": text.then((value) => new Blob([value], { type: "text/plain" })),
    })]);
  } else {
    await navigator.clipboard.writeText(await text);
  }
}

export function fieldActions(field: HTMLInputElement | HTMLTextAreaElement): ContextAction[] {
  // Passwords and non-text controls keep keyboard editing. Never read or copy a password here.
  if (field.selectionStart === null || field.type === "password" || field.disabled) return [];
  const selected = () => field.value.slice(field.selectionStart!, field.selectionEnd!);
  const items: ContextAction[] = [
    { label: "Copy", icon: "copy", disabled: !selected(), run: () => copyContextText(selected()) },
    { label: "Select all", icon: "listCheck", disabled: !field.value, run: () => { field.focus(); field.select(); } },
  ];
  if (!field.readOnly) {
    items.splice(0, 0, {
      label: "Cut", icon: "x", disabled: !selected(),
      run: async () => {
        const start = field.selectionStart;
        const end = field.selectionEnd;
        const value = field.value;
        const active = document.activeElement;
        await copyContextText(selected());
        if (!field.isConnected || field.disabled || field.readOnly || field.value !== value ||
            field.selectionStart !== start || field.selectionEnd !== end || document.activeElement !== active) return;
        field.focus();
        document.execCommand("delete");
      },
    });
    items.splice(2, 0, {
      label: "Paste", icon: "clipboard",
      run: async () => {
        const value = field.value;
        const start = field.selectionStart;
        const end = field.selectionEnd;
        const active = document.activeElement;
        if (!navigator.clipboard) throw new Error("Clipboard is unavailable in this window.");
        const text = await navigator.clipboard.readText();
        if (!field.isConnected || field.disabled || field.readOnly || field.value !== value ||
            field.selectionStart !== start || field.selectionEnd !== end ||
            document.activeElement !== active) return;
        field.focus();
        document.execCommand("insertText", false, text);
      },
    });
  }
  return items;
}

export function linkActions(anchor: HTMLAnchorElement): ContextAction[] {
  const href = safeHref(anchor.href);
  if (!href) return [];
  return [
    { label: anchor.hasAttribute("download") ? "Download" : "Open", icon: "file",
      run: () => { if (safeHref(anchor.href) === href) anchor.click(); } },
    ...(!anchor.hasAttribute("download") ? [
      { label: "Open in browser", icon: "external", run: () => { window.open(href, "_blank", "noopener,noreferrer"); } },
    ] as ContextAction[] : []),
    { label: "Copy link", icon: "copy", run: () => copyContextText(href) },
  ];
}


const threadIcons = { settle: "check", archive: "archive", restore: "refresh", pin: "pin", unpin: "pin" } as const;

export interface ThreadMenuInput {
  meta: PaneMeta;
  live: boolean;
  /** The daemon accepts menu commands and thread actions. */
  commands: boolean;
  threads: boolean;
  canMove: boolean;
  /** Another pane is focused and this one may be split next to it. */
  canSplit: boolean;
  /** The daemon instance the menu was built for; closing needs one. */
  instance: unknown;
  open(): void;
  split(): void | Promise<void>;
  rename(): void;
  choose(action: ThreadAction): void | Promise<void>;
  mode(): void;
  watchPr(): void;
  copyReply(): Promise<string>;
  fork(): void | Promise<void>;
  restore(): void | Promise<void>;
  close(): void;
}

export function threadMenu(i: ThreadMenuInput): ContextAction[] {
  const { meta, live } = i;
  const agent = meta.agent;
  if (agent?.archived) {
    return [{ label: "Restore thread", icon: "refresh", disabled: !live, run: i.restore }];
  }
  const actions: ContextAction[] = [
    { label: "Open", icon: "chat", run: i.open },
    { label: "Open in new pane", icon: "split", disabled: !live || !i.canMove || !i.canSplit, run: i.split },
  ];
  if (agent && i.commands) actions.push({ label: "Rename", icon: "pencil", disabled: !live, run: i.rename });
  if (agent && i.threads) {
    actions.push(...threadChoices(agent).map((choice) => ({
      label: choice.label, icon: threadIcons[choice.action], disabled: !live || choice.disabled,
      run: () => i.choose(choice.action),
    })));
  }
  if (agent) {
    actions.push(
      // A Codex pet runs in its thread's mode: none to pick on it.
      { label: "Change mode", icon: "shield",
        disabled: !live || !agent.running || !i.commands || inheritsMode(agent.provider, agent.profile), run: i.mode },
      { label: "Watch a pull request", icon: "branch", disabled: !live, run: i.watchPr },
      { label: "Copy reply", icon: "copy", disabled: !live || !i.commands || agent.busy,
        run: () => copyContextText(i.copyReply()) },
      { label: "Fork", icon: "branch", disabled: !live || !i.commands || agent.provider !== "codex" || agent.busy,
        run: i.fork },
    );
  }
  actions.push({ label: "Close", icon: "x", danger: true, disabled: !live || !i.commands || !i.instance, run: i.close });
  return actions;
}

export interface WorkspaceMenuInput {
  ws: WorkspaceMeta;
  /** The focused pane's folder. */
  folder: string | null | undefined;
  live: boolean;
  diff: boolean;
  /** A worktree or project, so there is a diff to show. */
  hasChanges: boolean;
  commands: boolean;
  instance: unknown;
  newAgent(folder: string): void;
  newTerminal(folder: string | undefined): void;
  openDiff(): void;
  trust(trusted: boolean): void | Promise<void>;
  close(): void;
}

export function workspaceMenu(i: WorkspaceMenuInput): ContextAction[] {
  const { folder, live } = i;
  const actions: ContextAction[] = [
    { label: "New agent here", icon: "plus", disabled: !live || !folder, run: () => { if (folder) i.newAgent(folder); } },
    { label: "New terminal", icon: "term", disabled: !live || !folder, run: () => i.newTerminal(folder ?? undefined) },
    { label: "Open diff", icon: "branch", disabled: !live || !i.diff || !i.hasChanges, run: i.openDiff },
    { label: "Reveal path (copy)", icon: "copy", disabled: !folder, run: () => copyContextText(folder ?? "") },
  ];
  if (i.commands && i.instance) {
    for (const trusted of [true, false]) {
      actions.push({ label: trusted ? "Trust folder" : "Untrust folder", icon: "shield", disabled: !live,
        run: () => i.trust(trusted) });
    }
  }
  actions.push({ label: "Close workspace", icon: "x", danger: true, disabled: !live, run: i.close });
  return actions;
}

export interface MessageMenuInput {
  /** Rendered text of the message, as shown. */
  shown: string;
  markdown: string;
  live: boolean;
  rewindEdit: boolean;
  /** A rewind point of this message's turn, when it ends one. */
  rewindTurn: boolean;
  forking: boolean;
  quote(text: string): void;
  rewind(): void;
  fork(): void | Promise<void>;
}

export function messageMenu(i: MessageMenuInput): ContextAction[] {
  const actions: ContextAction[] = [
    { label: "Copy", icon: "copy", run: () => copyContextText(i.shown) },
    { label: "Copy as markdown", icon: "copy", run: () => copyContextText(i.markdown) },
    { label: "Quote in reply", icon: "chat", disabled: !i.live,
      run: () => i.quote(i.markdown.split("\n").map((line) => `> ${line}`).join("\n")) },
  ];
  if (i.rewindEdit) actions.push({ label: "Rewind to here", icon: "back", disabled: i.forking, run: i.rewind });
  if (i.rewindTurn) actions.push({ label: "Rewind to here", icon: "back", disabled: i.forking, run: i.fork });
  return actions;
}

export interface FileCardMenuInput {
  /** The card has a preview, which "Open" shows instead of saving. */
  preview: boolean;
  url: string;
  openPreview(): void;
  save(): void | Promise<void>;
  openBrowser(): void;
}

export function fileCardMenu(i: FileCardMenuInput): ContextAction[] {
  return [
    { label: "Open", icon: "file", run: () => { if (i.preview) i.openPreview(); else return i.save(); } },
    { label: "Open in browser", icon: "external", run: i.openBrowser },
    { label: "Copy link", icon: "link", run: () => copyContextText(i.url) },
    { label: "Download", icon: "download", run: i.save },
  ];
}

/** The terminal keeps its own copy and paste; the selection is the terminal's. */
export interface TerminalMenuInput {
  hasSelection: boolean;
  live: boolean;
  copy(): void | Promise<void>;
  paste(): void | Promise<void>;
  selectAll(): void;
  clear(): void;
}

export function terminalMenu(i: TerminalMenuInput): ContextAction[] {
  return [
    { label: "Copy", icon: "copy", disabled: !i.hasSelection, run: i.copy },
    { label: "Paste", icon: "clipboard", disabled: !i.live, run: i.paste },
    { label: "Select all", icon: "listCheck", run: i.selectAll },
    { label: "Clear selection", icon: "x", disabled: !i.hasSelection, run: i.clear },
  ];
}

export function selectionMenu(text: string): ContextAction[] {
  return [{ label: "Copy selection", icon: "copy", run: () => copyContextText(text) }];
}

/** The page's contextmenu handler. The browser's own menu never opens, with or
 * without a perch menu under the pointer; only a dev build's setting lets it. */
export function routeContextMenu(
  event: { preventDefault(): void; target: unknown },
  o: { native: boolean; isElement(target: unknown): boolean; inMenu(target: unknown): boolean; open(): void },
) {
  if (o.native) return;
  event.preventDefault();
  if (!o.isElement(event.target) || o.inMenu(event.target)) return;
  o.open();
}
