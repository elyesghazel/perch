// The start screen and the Home assistant switch. Overview opens first on
// every device. Home is optional: `agents.home` on the daemon turns it on or
// off; unset, it stays on only where a Home thread already exists, so an
// install that used Home keeps it and a new one starts without it.

import type { PaletteItem } from "./palette-order.ts";

export type StartScreen = "overview" | "home";

const KEY = "perch.start";

/** Whether the Home assistant is on: the daemon's `agents.home` when set,
 * else whether this daemon already has a Home thread. */
export function homeAssistantOn(setting: unknown, homeThread: boolean): boolean {
  return typeof setting === "boolean" ? setting : homeThread;
}

/** The saved start screen; anything else, or nothing saved, is Overview.
 * Home opens first only while the assistant is on: the app shows Overview
 * for it otherwise. */
export function readStart(raw: string | null): StartScreen {
  return raw === "home" ? "home" : "overview";
}

export function loadStart(): StartScreen {
  try {
    return readStart(localStorage.getItem(KEY));
  } catch {
    return "overview";
  }
}

export function saveStart(start: StartScreen): void {
  try {
    localStorage.setItem(KEY, start);
  } catch {
    // Not kept; this window still follows the choice.
  }
}

/** The palette's view entries: Overview always, Home only while it is on. */
export function viewItems(o: {
  needs: number;
  assistant: boolean;
  keys?: string;
  overview(): void;
  home(): void;
}): PaletteItem[] {
  const items: PaletteItem[] = [
    {
      id: "overview",
      icon: "grid",
      group: "View",
      label: "Overview",
      hint: o.needs ? `${o.needs} need you` : "what needs you, running, done",
      keywords: "home start needs you inbox",
      keys: o.keys,
      run: o.overview,
    },
  ];
  if (o.assistant) {
    items.push({ id: "home", icon: "logo", group: "View", label: "Home", hint: "the Home assistant thread", opens: true, run: o.home });
  }
  return items;
}
