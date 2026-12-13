// What the phone's chrome shows (#128). The Terminal view fills the screen
// while a pane is open, but with none open it must not be a dead end.

import type { PhoneView } from "./phone.tsx";

/** The bottom bar hides only on a terminal that has a pane to show. */
export function showTabBar(view: PhoneView, hasPane: boolean): boolean {
  return view !== "term" || !hasPane;
}

/** The back arrow in the header: only on a terminal with a pane. */
export function showBackArrow(view: PhoneView, hasPane: boolean): boolean {
  return view === "term" && hasPane;
}

/** The ways out of an empty Terminal view, most likely first. */
export const emptyTerminalActions: { view: PhoneView; label: string; primary?: boolean }[] = [
  { view: "agents", label: "Open a thread", primary: true },
  { view: "overview", label: "Overview" },
];
