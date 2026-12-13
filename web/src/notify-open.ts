// Tapping a notification opens its thread (#179). The service worker hands
// the pane over in one of two ways: a link `/#open=<pane>&env=<name>` when it
// has to start perch, or a `perch-open` message to a window that is already
// there. Either way the app waits for the daemon's state, then picks a place.

import type { PaneId } from "./protocol";

export interface OpenRequest {
  pane: PaneId;
  /** The environment the notification came from, when the daemon named it. */
  env: string | null;
}

const MAX_ENV = 64;

function pane(value: unknown): PaneId | null {
  const n = typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function env(value: unknown): string | null {
  return typeof value === "string" && value && value.length <= MAX_ENV ? value : null;
}

/** Read `#open=<pane>[&env=<name>]`. */
export function parseOpenLink(hash: string): OpenRequest | null {
  if (!hash.startsWith("#open=")) return null;
  const params = new URLSearchParams(hash.slice(1));
  const id = pane(params.get("open"));
  return id === null ? null : { pane: id, env: env(params.get("env")) };
}

/** The link from a cold start, taken out of the address bar at once so a
 * reload doesn't open the thread again. */
export function takeOpenLink(): OpenRequest | null {
  if (typeof location === "undefined") return null;
  const request = parseOpenLink(location.hash);
  if (request) history.replaceState(null, "", location.pathname + location.search);
  return request;
}

/** A message from the service worker, checked field by field. */
export function openMessage(data: unknown): OpenRequest | null {
  const raw = data as { t?: unknown; pane?: unknown; env?: unknown } | null;
  if (!raw || raw.t !== "perch-open") return null;
  const id = pane(raw.pane);
  return id === null ? null : { pane: id, env: env(raw.env) };
}

export type OpenPlace =
  | { to: "needs"; pane: PaneId }
  | { to: "thread"; pane: PaneId }
  | { to: "gone"; note: string }
  | { to: "elsewhere"; note: string };

/** Where a tapped notification lands: its card on Overview while the thread
 * waits for an answer, else the thread, else Overview with a note. */
export function openPlace(
  request: OpenRequest,
  here: { env: string; open(pane: PaneId): boolean; waiting(pane: PaneId): boolean },
): OpenPlace {
  if (request.env !== null && here.env && request.env !== here.env) {
    return {
      to: "elsewhere",
      note: `That notification is from ${request.env}, and this window shows ${here.env}.`,
    };
  }
  if (here.waiting(request.pane)) return { to: "needs", pane: request.pane };
  if (here.open(request.pane)) return { to: "thread", pane: request.pane };
  return { to: "gone", note: "The thread from that notification is gone." };
}
