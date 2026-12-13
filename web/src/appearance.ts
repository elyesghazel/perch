import { type ColorTheme, isColorTheme } from "./themes.ts";

export type ColorMode = "system" | "light" | "dark";
export type { ColorTheme };

export interface Appearance {
  mode: ColorMode;
  theme: ColorTheme;
  chat_size: number | null;
  terminal_size: number | null;
}

export type AppearanceEdit =
  | { field: "mode"; value: ColorMode }
  | { field: "theme"; value: ColorTheme }
  | { field: "chat_size" | "terminal_size"; value: number | null }
  | { field: "import"; value: Appearance };

export const DEFAULT_APPEARANCE: Appearance = {
  mode: "system",
  theme: "perch",
  chat_size: null,
  terminal_size: null,
};

export const FONT_MIN = 10;
export const FONT_MAX = 28;
export const APPEARANCE_MAX_BYTES = 1024;

function isFontSize(value: unknown): value is number | null {
  return value === null ||
    (typeof value === "number" && Number.isInteger(value) && value >= FONT_MIN && value <= FONT_MAX);
}

/** A theme name a newer perch may know: short lowercase words. */
const THEME_NAME = /^[a-z][a-z0-9_]{0,31}$/;

/** The daemon's appearance. A theme this client does not know (one a newer
 * client picked) shows as Perch; with `strict`, as for an imported file, it
 * makes the whole value invalid instead. */
export function readAppearance(value: unknown, strict = false): Appearance | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { mode, theme, chat_size, terminal_size } = value as Record<string, unknown>;
  if (
    (mode !== "system" && mode !== "light" && mode !== "dark") ||
    !isFontSize(chat_size) ||
    !isFontSize(terminal_size)
  ) return null;
  if (isColorTheme(theme)) return { mode, theme, chat_size, terminal_size };
  if (strict || typeof theme !== "string" || !THEME_NAME.test(theme)) return null;
  return { mode, theme: DEFAULT_APPEARANCE.theme, chat_size, terminal_size };
}

export function importAppearance(text: string): Appearance | null {
  try {
    const file = JSON.parse(text);
    if (!file || file.version !== 1 || Object.keys(file).length !== 2) return null;
    const appearance = readAppearance(file.appearance, true);
    return appearance && Object.keys(file.appearance).length === 4 ? appearance : null;
  } catch {
    return null;
  }
}

export function exportAppearance(appearance: Appearance): string {
  return JSON.stringify({ version: 1, appearance }, null, 2) + "\n";
}
