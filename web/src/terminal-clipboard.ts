import type { IBuffer, IBufferRange } from "@xterm/xterm";

export interface TerminalClipboardPrefs {
  smartCtrlC: boolean;
  copyOnSelect: boolean;
}

type ClipboardKey = Pick<KeyboardEvent, "key" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey" | "isComposing">;

/** Leave regular terminal input to xterm, including Ctrl+C with no selection. */
export function clipboardKey(
  event: ClipboardKey, mac: boolean, smartCtrlC: boolean, selected: boolean,
): "copy" | "copy-and-clear" | "paste" | null {
  if (event.altKey || event.isComposing) return null;
  const key = event.key.toLowerCase();
  const ctrl = event.ctrlKey && !event.metaKey;
  const dedicated = (ctrl && event.shiftKey) || (mac && event.metaKey && !event.ctrlKey && !event.shiftKey);
  if (dedicated && key === "c") return "copy";
  if (dedicated && key === "v") return "paste";
  if (key === "c" && ctrl && !event.shiftKey && smartCtrlC && selected) return "copy-and-clear";
  return null;
}

/** xterm's selection positions are zero-based, with an exclusive end column. */
export function selectedText(buffer: Pick<IBuffer, "getLine">, { start, end }: IBufferRange, column: boolean): string {
  const lines: string[] = [];
  for (let row = start.y; row <= end.y; row++) {
    const line = buffer.getLine(row);
    if (!line) break;
    const from = column ? Math.min(start.x, end.x) : row === start.y ? start.x : 0;
    const to = column ? Math.max(start.x, end.x) : row === end.y ? end.x : undefined;
    // Drop unused cells (including the gap before a wide glyph wraps).
    // Actual spaces at a wrap stay until the whole logical line is joined.
    const text = line.translateToString(true, from, to);
    if (!column && line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.map((line) => line.replace(/[ \t]+$/, "")).join("\n");
}
