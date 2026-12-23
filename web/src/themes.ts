// App themes: perch's own two and well-known open colour schemes mapped onto
// the design tokens. The colours live in ui/tokens.css (the app), terminal.ts
// (xterm) and src/theme.rs (the TUI); this is the list and what each offers.

export const THEMES = [
  { id: "perch", name: "Perch", dark: "Dark", light: "Light", code: "perch" },
  { id: "high_contrast", name: "High contrast", dark: "Dark", light: "Light", code: "perch" },
  { id: "catppuccin", name: "Catppuccin", dark: "Mocha", light: "Latte", code: "catppuccin" },
  { id: "tokyo_night", name: "Tokyo Night", dark: "Night", light: "Day", code: "tokyo_night" },
  { id: "rose_pine", name: "Rosé Pine", dark: "Main", light: "Dawn", code: "rose_pine" },
  { id: "gruvbox", name: "Gruvbox", dark: "Dark", light: "Light", code: "gruvbox" },
  { id: "solarized", name: "Solarized", dark: "Dark", light: "Light", code: "solarized" },
  { id: "nord", name: "Nord", dark: "Dark", light: null, code: "nord" },
  { id: "dracula", name: "Dracula", dark: "Dracula", light: "Alucard", code: "dracula" },
  { id: "one", name: "One", dark: "Dark", light: "Light", code: "one" },
  { id: "carbon", name: "Carbon", dark: "Dark", light: "Light", code: "perch" },
] as const;

export type ColorTheme = (typeof THEMES)[number]["id"];
export type ThemeInfo = (typeof THEMES)[number];

export function isColorTheme(value: unknown): value is ColorTheme {
  return THEMES.some((t) => t.id === value);
}

export function themeInfo(theme: ColorTheme): ThemeInfo {
  return THEMES.find((t) => t.id === theme) ?? THEMES[0];
}

/** A theme without a light variant shows its dark one in light mode too. */
export function darkOnly(theme: ColorTheme): boolean {
  return themeInfo(theme).light === null;
}

/** Whether the page is drawn light: what the mode asks for, if the theme has it. */
export function drawsLight(theme: ColorTheme, wantsLight: boolean): boolean {
  return wantsLight && !darkOnly(theme);
}

/** "Mocha and Latte", "Dark only": the variants a theme comes in. */
export function variantsLabel(theme: ColorTheme): string {
  const t = themeInfo(theme);
  if (t.light === null) return `${t.dark} only`;
  if (t.dark === "Dark" && t.light === "Light") return "Dark and light";
  return `${t.dark} and ${t.light}`;
}
