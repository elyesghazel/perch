// Where the window is (a place, or one thread), kept in the address bar as
// `#/overview` or `#/thread/12`, so a reload stays put and Back/Forward step
// between places. Pairing (`#pair=`) and notification (`#open=`) links are
// taken out of the address bar before this reads it. `#/home` is the Home
// assistant's screen; with Home off the app shows Overview for it.

import type { PaneId } from "./protocol";
import type { PhoneView } from "./phone";
import type { DeskView } from "./sidebar";

export type PlaceView = "newtask" | "overview" | "home" | "automations" | "usage" | "pets" | "search" | "threads" | "thread";

export interface Place {
  view: PlaceView;
  /** The open thread, for `thread`. */
  pane?: PaneId;
  /** Overview scrolled to Needs you: where an old `#/inbox` link lands (#314). */
  needs?: true;
}

const VIEWS: readonly PlaceView[] = ["newtask", "overview", "home", "automations", "usage", "pets", "search", "threads", "thread"];

/** Old names of a place, so links from before a rename still land (#313). */
const ALIASES: Readonly<Record<string, Place>> = {
  watchers: { view: "automations" },
  profiles: { view: "pets" },
  inbox: { view: "overview", needs: true },
};

/** Read `#/<view>` or `#/thread/<pane>`; anything else is no place. */
export function parsePlace(hash: string): Place | null {
  const m = /^#\/([a-z]+)(?:\/(\d{1,15}))?$/.exec(hash);
  if (!m) return null;
  const alias = Object.hasOwn(ALIASES, m[1]!) ? ALIASES[m[1]!] : undefined;
  if (alias) return m[2] === undefined ? { ...alias } : null;
  const view = m[1] as PlaceView;
  if (!VIEWS.includes(view)) return null;
  if (m[2] === undefined) return { view };
  const pane = Number(m[2]);
  return view === "thread" && Number.isSafeInteger(pane) ? { view, pane } : null;
}

export function placeHash(place: Place): string {
  return place.view === "thread" && place.pane !== undefined ? `#/thread/${place.pane}` : `#/${place.view}`;
}

/** The place a phone or desktop view shows; `focused` is the open thread. */
export function placeOf(phone: boolean, phoneView: PhoneView, deskView: DeskView, focused: PaneId | null): Place {
  const view = phone ? phoneView : deskView;
  if (view === "term" || view === "panes") return focused === null ? { view: phone ? "threads" : "thread" } : { view: "thread", pane: focused };
  if (view === "agents") return { view: "threads" };
  if (view === "watchers") return { view: "automations" };
  return { view };
}

/** The views that show `place` on each layout. */
export function viewsOf(place: Place): { phone: PhoneView; desk: DeskView } {
  switch (place.view) {
    case "thread":
      return { phone: place.pane === undefined ? "agents" : "term", desk: "panes" };
    case "threads":
      return { phone: "agents", desk: "panes" };
    case "automations":
      return { phone: "watchers", desk: "watchers" };
    default:
      return { phone: place.view, desk: place.view };
  }
}
