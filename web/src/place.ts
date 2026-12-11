// Where the window is (a top tab, or one thread), kept in the address bar as
// `#/inbox` or `#/thread/12`, so a reload stays put and Back/Forward step
// between places. Pairing (`#pair=`) and notification (`#open=`) links are
// taken out of the address bar before this reads it.

import type { PaneId } from "./protocol";
import type { PhoneView } from "./phone";
import type { DeskView } from "./sidebar";

export type PlaceView = "newtask" | "home" | "inbox" | "overview" | "watchers" | "usage" | "search" | "threads" | "thread";

export interface Place {
  view: PlaceView;
  /** The open thread, for `thread`. */
  pane?: PaneId;
}

const VIEWS: readonly PlaceView[] = ["newtask", "home", "inbox", "overview", "watchers", "usage", "search", "threads", "thread"];

/** Read `#/<view>` or `#/thread/<pane>`; anything else is no place. */
export function parsePlace(hash: string): Place | null {
  const m = /^#\/([a-z]+)(?:\/(\d{1,15}))?$/.exec(hash);
  if (!m || !(VIEWS as readonly string[]).includes(m[1]!)) return null;
  const view = m[1] as PlaceView;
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
  return { view };
}

/** The views that show `place` on each layout. */
export function viewsOf(place: Place): { phone: PhoneView; desk: DeskView } {
  switch (place.view) {
    case "thread":
      return { phone: place.pane === undefined ? "agents" : "term", desk: "panes" };
    case "threads":
      return { phone: "agents", desk: "panes" };
    default:
      return { phone: place.view, desk: place.view };
  }
}
