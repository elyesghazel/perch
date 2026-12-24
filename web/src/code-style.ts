// How code blocks in chat look (#176): the syntax colours, line wrap and the
// code font size. A per-browser choice, kept in localStorage, which can be
// missing or throw (private windows, blocked storage); the defaults apply then.

import { type ColorTheme, isColorTheme, themeInfo } from "./themes.ts";
import { readStored } from "./stored.ts";

/** "app" follows the app theme (themes.ts); the rest are fixed palettes in
 * ui/tokens.css with a dark and a light variant each. */
export const CODE_THEMES = [
  { id: "perch", name: "Perch" },
  { id: "app", name: "Match app theme" },
  { id: "github", name: "GitHub" },
  { id: "one", name: "One" },
  { id: "solarized", name: "Solarized" },
  { id: "gruvbox", name: "Gruvbox" },
  { id: "catppuccin", name: "Catppuccin" },
  { id: "tokyo_night", name: "Tokyo Night" },
  { id: "rose_pine", name: "Rosé Pine" },
  { id: "dracula", name: "Dracula" },
] as const;

export type CodeTheme = (typeof CODE_THEMES)[number]["id"];

/** The palette code blocks use under an app theme with "Match app theme":
 * its sibling code theme. Nord's is dark only, like Nord itself. */
export function codeThemeFor(theme: ColorTheme): string {
  return themeInfo(theme).code;
}

export const CODE_SIZE_MIN = 10;
export const CODE_SIZE_MAX = 18;

export interface CodeStyle {
  theme: CodeTheme;
  wrap: boolean;
  /** Pixels before the UI zoom; null follows the chat text. */
  size: number | null;
}

export const DEFAULT_CODE_STYLE: CodeStyle = { theme: "perch", wrap: false, size: null };

const KEY = "perch.code";

/** A stored value as a code style; anything unknown falls back to the default. */
export function readCodeStyle(value: unknown): CodeStyle {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return DEFAULT_CODE_STYLE;
  const { theme, wrap, size } = value as Record<string, unknown>;
  return {
    theme: CODE_THEMES.some((t) => t.id === theme) ? (theme as CodeTheme) : DEFAULT_CODE_STYLE.theme,
    wrap: wrap === true,
    size: typeof size === "number" && Number.isInteger(size) && size >= CODE_SIZE_MIN && size <= CODE_SIZE_MAX
      ? size
      : null,
  };
}

export function loadCodeStyle(): CodeStyle {
  return readStored(KEY, (raw) => readCodeStyle(JSON.parse(raw ?? "null")), DEFAULT_CODE_STYLE);
}

export function saveCodeStyle(style: CodeStyle) {
  try {
    localStorage.setItem(KEY, JSON.stringify(style));
  } catch {
    // Not saved; still applied for this page.
  }
  applyCodeStyle(style);
}

/** Sets the theme, wrap and size on the page; tokens.css and styles.css do
 * the rest. "Match app theme" reads the app theme from the root's data-theme,
 * so call it again when that changes. */
export function applyCodeStyle(style: CodeStyle, root: HTMLElement = document.documentElement) {
  const appTheme = root.dataset.theme;
  const theme = style.theme === "app"
    ? codeThemeFor(isColorTheme(appTheme) ? appTheme : "perch")
    : style.theme;
  if (theme === "perch") delete root.dataset.codeTheme;
  else root.dataset.codeTheme = theme;
  if (style.wrap) root.dataset.codeWrap = "";
  else delete root.dataset.codeWrap;
  if (style.size === null) root.style.removeProperty("--code-fs");
  else root.style.setProperty("--code-fs", `calc(${style.size}px * var(--zoom))`);
}

/** Applies the saved style now and whenever another tab changes it. */
export function initCodeStyle() {
  applyCodeStyle(loadCodeStyle());
  window.addEventListener("storage", (event) => {
    if (event.key === KEY || event.key === null) applyCodeStyle(loadCodeStyle());
  });
}
