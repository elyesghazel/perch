// One xterm.js terminal per visible pane: a snapshot first, then live output
// frames, at the PTY's size (whoever owns it). WebGL on desktops when the
// browser gives us a context; xterm's DOM renderer otherwise, after a context
// loss, and on touch devices (iOS drops WebGL contexts in the background, and
// a phone shows one small pane at a time).

import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import type { ColorTheme } from "./appearance";
import { TERM_THEMES } from "./term-themes";
import { detectMac } from "./keymap";
import type { Frame, PaneId } from "./protocol";
import { clipboardKey, selectedText, type TerminalClipboardPrefs } from "./terminal-clipboard";
import { toast } from "./ui";

interface Position {
  epoch: number;
  offset: number;
}

export interface TermEvents {
  /** Keystrokes for this pane. */
  input(pane: PaneId, data: string | Uint8Array): void;
  /** The output had a gap: subscribe again for a fresh snapshot. */
  resync(pane: PaneId): void;
}

const copied = () => toast.ok("Copied", { id: "copied" });

export type Renderer = "webgl" | "dom";

export interface SizeInfo {
  rows: number;
  cols: number;
  /** The client sizing the PTY: null for none, undefined until the daemon says. */
  owner: number | null | undefined;
  /** This window's own client id. */
  me: number | null;
}

// The app palette: inset surface, off-white text, amber cursor; ANSI colours
// follow the state colours (green done, red error, amber needs you, blue working).
const dark: ITheme = {
  background: "#0b0b0c",
  foreground: "#ededed",
  cursor: "#ededed",
  cursorAccent: "#0b0b0c",
  selectionBackground: "#ffffff26",
  black: "#232325",
  red: "#ef6b63",
  green: "#6fbf8e",
  yellow: "#e0b056",
  blue: "#7fa6e0",
  magenta: "#c49be0",
  cyan: "#6fc3c9",
  white: "#a1a1a6",
  brightBlack: "#7d7d84",
  brightRed: "#f58b84",
  brightGreen: "#8fd4a8",
  brightYellow: "#ecc67e",
  brightBlue: "#9dbcea",
  brightMagenta: "#d4b4ea",
  brightCyan: "#8fd6db",
  brightWhite: "#ededed",
};

const light: ITheme = {
  background: "#f7f7f8",
  foreground: "#171717",
  cursor: "#171717",
  cursorAccent: "#f7f7f8",
  selectionBackground: "#0000001f",
  black: "#171717",
  red: "#c4281f",
  green: "#1e7a44",
  yellow: "#a46a00",
  blue: "#2f62b8",
  magenta: "#8a3fb0",
  cyan: "#0f7a80",
  white: "#737373",
  brightBlack: "#525252",
  brightRed: "#a8221a",
  brightGreen: "#18663a",
  brightYellow: "#8a5900",
  brightBlue: "#28539c",
  brightMagenta: "#733494",
  brightCyan: "#0c666b",
  brightWhite: "#3a3a3c",
};

export function termTheme(isLight: boolean, theme: ColorTheme): ITheme {
  if (theme !== "perch" && theme !== "high_contrast") {
    const scheme = TERM_THEMES[theme];
    return (isLight && scheme.light) || scheme.dark;
  }
  const palette = isLight ? light : dark;
  if (theme === "perch") return palette;
  const foreground = isLight ? "#000000" : "#ffffff";
  return {
    ...palette,
    foreground,
    cursor: foreground,
    brightBlack: isLight ? "#4a4a4a" : "#bcbcbc",
    selectionBackground: isLight ? "#0000003d" : "#ffffff42",
  };
}

async function writeClipboard(doc: Document, text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // A webview can expose the API but deny the operation.
  }
  const before = doc.activeElement;
  const field = doc.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.tabIndex = -1;
  field.setAttribute("aria-hidden", "true");
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  doc.body.append(field);
  try {
    field.select();
    field.setSelectionRange(0, field.value.length);
    if (!doc.execCommand("copy")) throw new Error("Could not copy to the clipboard.");
  } finally {
    field.remove();
    if (before instanceof HTMLElement) before.focus({ preventScroll: true });
  }
}

export class PaneTerminal {
  readonly term: Terminal;
  renderer: Renderer = "dom";
  private fit = new FitAddon();
  private pending: (Position & { rows: number; cols: number }) | null = null;
  private position: Position | null = null;
  private owner: number | null | undefined;
  private clipboardListeners = new AbortController();
  private columnSelection = false;
  private pasteEvents = 0;
  private pasteTimer: number | undefined;
  /** Called when the PTY's size or its owner changes. */
  onInfo: (info: SizeInfo) => void = () => {};
  me: number | null = null;

  constructor(
    readonly host: HTMLElement,
    readonly pane: PaneId,
    private events: TermEvents,
    fontSize: number,
    theme: ITheme,
    private clipboardState: () => { clipboard: TerminalClipboardPrefs; live: boolean },
    webgl = !window.matchMedia("(pointer: coarse)").matches,
  ) {
    this.term = new Terminal({
      fontFamily: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, "DejaVu Sans Mono", monospace',
      fontSize,
      scrollback: 5000,
      cursorBlink: true,
      allowProposedApi: false,
      macOptionClickForcesSelection: true,
      wordSeparator: " ()[]{}'\"`<>",
      theme,
    });
    this.term.loadAddon(this.fit);
    this.term.open(host);
    this.bindClipboard();
    host.dataset.fontSize = String(fontSize);
    if (webgl) this.loadWebgl();
    else this.host.dataset.renderer = "dom";
    // The daemon answers DA1, DA2 and DSR itself (#129): swallow them here,
    // or the pane gets a second reply (and one more per snapshot replay).
    const answered: [{ prefix?: string; final: string }, number[]][] = [
      [{ final: "c" }, [0]],
      [{ prefix: ">", final: "c" }, [0]],
      [{ final: "n" }, [5, 6]],
      [{ prefix: "?", final: "n" }, [6]],
    ];
    for (const [id, params] of answered) {
      this.term.parser.registerCsiHandler(id, (p) => params.includes(Number(p[0] ?? 0)));
    }
    this.term.onData((data) => this.events.input(this.pane, data));
    this.term.onBinary((data) => {
      const bytes = Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff);
      this.events.input(this.pane, bytes);
    });
  }

  private bindClipboard() {
    const mac = detectMac();
    const capture = { capture: true, signal: this.clipboardListeners.signal };
    const element = this.term.element!;
    let heldSmartCopy = false;
    this.term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      if (!event.repeat) heldSmartCopy = false;
      const { smartCtrlC } = this.clipboardState().clipboard;
      const action = clipboardKey(event, mac, smartCtrlC, this.term.hasSelection() || heldSmartCopy);
      if (!action) return true;
      if (action === "paste" && !event.repeat) {
        // Let the browser or webview deliver a native paste first. This also
        // works over plain HTTP, where the async clipboard API is unavailable.
        const pasted = this.pasteEvents;
        window.clearTimeout(this.pasteTimer);
        this.pasteTimer = window.setTimeout(() => {
          if (pasted === this.pasteEvents && this.term.textarea === this.host.ownerDocument.activeElement) {
            void this.pasteClipboard().catch(() =>
              toast.error("Couldn't paste", { id: "paste", body: "This browser doesn't let perch read the clipboard here. Use the system Paste command instead." }));
          }
        }, 0);
        return false;
      }
      event.preventDefault();
      if (!event.repeat) {
        heldSmartCopy = action === "copy-and-clear";
        this.copyWithFeedback(heldSmartCopy);
      }
      return false;
    });

    element.addEventListener("paste", (event) => {
      this.pasteEvents++;
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData?.getData("text/plain");
      if (text && this.clipboardState().live) this.term.paste(text);
    }, capture);
    element.addEventListener("copy", (event) => {
      if (!event.clipboardData || !this.term.hasSelection()) return;
      event.preventDefault();
      event.stopPropagation();
      const text = this.selectionText();
      if (!text) return;
      event.clipboardData.setData("text/plain", text);
      copied();
    }, capture);
    // A drag changes the selection on every move: copy once it settles.
    let selectTimer: number | undefined;
    this.clipboardListeners.signal.addEventListener("abort", () => window.clearTimeout(selectTimer));
    this.term.onSelectionChange(() => {
      window.clearTimeout(selectTimer);
      if (!this.clipboardState().clipboard.copyOnSelect) return;
      selectTimer = window.setTimeout(() => {
        if (this.term.hasSelection()) this.copyWithFeedback(false);
      }, 250);
    });
    element.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || !event.detail) return;
      const mouseTracking = this.term.modes.mouseTrackingMode !== "none";
      if (mac && mouseTracking && event.shiftKey && !event.altKey) {
        // xterm forces selection with Option on macOS and Shift elsewhere.
        // Route Shift through the same public mouse path when a TUI owns it.
        event.preventDefault();
        event.stopImmediatePropagation();
        element.dispatchEvent(new MouseEvent("mousedown", {
          bubbles: true, cancelable: true, view: event.view, detail: event.detail,
          clientX: event.clientX, clientY: event.clientY, button: event.button, buttons: event.buttons,
          altKey: true, shiftKey: true, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
        }));
      } else if (mouseTracking ? (mac ? event.altKey : event.shiftKey) : !event.shiftKey) {
        // xterm exposes the selection endpoints but not its selection mode.
        this.columnSelection = !mac && event.altKey && event.detail === 1;
      }
    }, capture);
  }

  private selectionText(): string {
    const range = this.term.getSelectionPosition();
    return range ? selectedText(this.term.buffer.active, range, this.columnSelection) : "";
  }

  async copySelection(clear = false) {
    const text = this.selectionText();
    if (clear) this.term.clearSelection();
    if (!text) return;
    await writeClipboard(this.host.ownerDocument, text);
    if (this.host.isConnected) copied();
  }

  private copyWithFeedback(clear: boolean) {
    void this.copySelection(clear).catch(() => {
      if (this.host.isConnected) {
        toast.error("Couldn't copy", { id: "copied", body: "This browser doesn't let perch use the clipboard here. Select the text and use the system Copy command." });
      }
    });
  }

  async pasteClipboard() {
    if (!this.clipboardState().live) return;
    const doc = this.host.ownerDocument;
    const before = doc.activeElement;
    const pasted = this.pasteEvents;
    const current = () => this.host.isConnected && this.clipboardState().live &&
      doc.activeElement === before && this.pasteEvents === pasted;
    const text = await navigator.clipboard?.readText?.().catch(() => undefined);
    if (!current()) return;
    this.focus();
    if (text !== undefined) {
      if (text) this.term.paste(text);
    } else if (!doc.execCommand("paste")) {
      // Some webviews only allow the browser/OS to initiate a paste event.
      throw new Error("Use the system Paste command.");
    }
  }

  selectAll() {
    this.columnSelection = false;
    this.term.selectAll();
  }

  private loadWebgl() {
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        webgl.dispose();
        this.renderer = "dom";
        this.host.dataset.renderer = "dom";
      });
      this.term.loadAddon(webgl);
      this.renderer = "webgl";
    } catch {
      // No WebGL2 context: xterm keeps its DOM renderer.
      this.renderer = "dom";
    }
    this.host.dataset.renderer = this.renderer;
  }

  /** Forget the screen; the snapshot after the next subscribe redraws it. */
  reset() {
    this.pending = null;
    this.position = null;
    this.owner = undefined;
    this.term.reset();
  }

  /** The cells that fit the container, for `resize_report`. */
  proposed(): { rows: number; cols: number } | null {
    // Hidden (another view is showing): keep the last size.
    if (this.host.clientWidth === 0 || this.host.clientHeight === 0) return null;
    const dims = this.fit.proposeDimensions();
    if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return null;
    return { rows: Math.max(2, dims.rows), cols: Math.max(2, dims.cols) };
  }

  snapshotBegin(epoch: number, offset: number, rows: number, cols: number) {
    this.pending = { epoch, offset, rows, cols };
  }

  frame(frame: Frame, snapshot: boolean) {
    if (snapshot) {
      const pending = this.pending;
      if (!pending || pending.offset !== frame.offset) return;
      this.pending = null;
      this.term.reset();
      this.resizeTo(pending.rows, pending.cols);
      this.term.write(frame.bytes);
      this.position = { epoch: pending.epoch, offset: pending.offset };
      this.report();
      return;
    }
    // Same rules as the TUI's PaneView::apply_output.
    const position = this.position;
    if (!position || this.pending || frame.offset <= position.offset) return;
    const unread = frame.offset - position.offset;
    if (unread > frame.bytes.length) {
      this.position = null;
      this.events.resync(this.pane);
      return;
    }
    this.term.write(frame.bytes.subarray(frame.bytes.length - unread));
    position.offset = frame.offset;
  }

  /** The PTY changed size: every view follows it, owner or not. */
  size(epoch: number, rows: number, cols: number, owner: number | null) {
    if (!this.position) return;
    this.resizeTo(rows, cols);
    this.position.epoch = epoch;
    this.owner = owner;
    this.report();
  }

  private report() {
    this.onInfo({ rows: this.term.rows, cols: this.term.cols, owner: this.owner, me: this.me });
  }

  /** An arrow key as the pane's cursor mode expects it, optionally with Ctrl. */
  arrow(dir: "A" | "B" | "C" | "D", ctrl: boolean): string {
    if (ctrl) return `\x1b[1;5${dir}`;
    return this.term.modes.applicationCursorKeysMode ? `\x1bO${dir}` : `\x1b[${dir}`;
  }

  setFontSize(size: number) {
    if (this.term.options.fontSize !== size) this.term.options.fontSize = size;
    this.host.dataset.fontSize = String(size);
  }

  focus() {
    this.term.focus();
  }

  dispose() {
    this.clipboardListeners.abort();
    window.clearTimeout(this.pasteTimer);
    this.term.dispose();
  }

  private resizeTo(rows: number, cols: number) {
    rows = Math.max(1, rows);
    cols = Math.max(1, cols);
    if (rows !== this.term.rows || cols !== this.term.cols) this.term.resize(cols, rows);
  }
}

/** The terminals on screen, by pane, so connection events find theirs. */
export class Terminals {
  private map = new Map<PaneId, PaneTerminal>();
  /** Called when a terminal comes or goes, or its box changes size. */
  onLayout: () => void = () => {};

  /** This window's client id, from the daemon's welcome. */
  me: number | null = null;

  add(term: PaneTerminal) {
    term.me = this.me;
    this.map.get(term.pane)?.dispose();
    this.map.set(term.pane, term);
    this.onLayout();
  }

  remove(term: PaneTerminal) {
    if (this.map.get(term.pane) === term) this.map.delete(term.pane);
    term.dispose();
    this.onLayout();
  }

  setMe(me: number) {
    this.me = me;
    for (const term of this.map.values()) term.me = me;
  }

  get(pane: PaneId): PaneTerminal | undefined {
    return this.map.get(pane);
  }

  all(): PaneTerminal[] {
    return [...this.map.values()];
  }
}
