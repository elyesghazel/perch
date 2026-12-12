// Auto model (#159): in the new-task box, Enter first asks the daemon which
// model the task needs (a cheap Haiku call reads the message), shows the pick
// and why, and a second Enter starts on it. Picking a model in the chip
// overrides it; editing the message drops it. The daemon only ever gets the
// resolved model, never "auto", plus how it was chosen.

import type { ModelChoice } from "./model-choice";

export type RoutedModel = "haiku" | "sonnet" | "opus";

const MODELS: readonly RoutedModel[] = ["haiku", "sonnet", "opus"];

/** The daemon's pick for one message. */
export interface RoutePick {
  model: RoutedModel;
  why: string;
  /** Nothing was picked (no CLI, a limit, a timeout, a junk answer): Sonnet. */
  fallback: boolean;
  /** The message it was picked for, trimmed. */
  text: string;
}

/** What a start sends for the route: `new_agent`'s `model_route`. */
export interface ModelRoute {
  suggested: RoutedModel;
  why: string;
  overridden?: boolean;
}

/** One line, at most 80 characters, without control characters. */
function plain(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

/** The pick in a `route_model` reply for `text`. A reply that isn't one (an
 * older daemon, a lost connection) is the fallback, with the reason: the
 * person can always still start. */
export function readPick(reply: unknown, text: string): RoutePick {
  const r = reply && typeof reply === "object" ? (reply as Record<string, unknown>) : {};
  const model = MODELS.find((m) => m === r.model);
  const why = typeof r.why === "string" ? plain(r.why) : "";
  if (r.ok === true && model) return { model, why, fallback: r.fallback === true, text: text.trim() };
  const error = typeof r.error === "string" ? plain(r.error) : "";
  return { model: "sonnet", why: error || why || "no answer from the server", fallback: true, text: text.trim() };
}

/** The pick while it still holds: the message is the one it was made for. */
export function livePick(pick: RoutePick | null, text: string): RoutePick | null {
  return pick && pick.text === text.trim() ? pick : null;
}

/** The model, effort and route a start sends: the pick, or the model picked
 * in the chip over it (`override`). The effort picked with Auto stays. */
export function autoStart(
  pick: RoutePick,
  override: ModelChoice | null,
  effort: string | null,
): { model: string | null; effort: string | null; route: ModelRoute } {
  const why = pick.why;
  if (override) {
    const overridden = override.model !== pick.model;
    return { model: override.model, effort: override.effort, route: { suggested: pick.model, why, overridden } };
  }
  return { model: pick.model, effort, route: { suggested: pick.model, why } };
}

/** What the box says under the message: the pick and why, then what Enter
 * does. `touch` is the phone wording: no Enter key there, the send button
 * starts, and the line stays short enough for one row. */
export function pickLine(pick: RoutePick, name: (id: string) => string, override: ModelChoice | null, touch = false): string {
  const picked = name(pick.model);
  if (override && override.model !== pick.model) {
    const chosen = override.model === null ? "the default model" : name(override.model);
    return touch ? `${chosen}; Auto suggested ${picked}. Send to start.` : `Starts on ${chosen}; Auto suggested ${picked}. Enter starts.`;
  }
  const why = pick.why ? ` - ${pick.why}` : "";
  if (touch) return pick.fallback ? `${picked}: Auto could not pick${why}. Send to start.` : `${picked}${why}. Send to start.`;
  return pick.fallback
    ? `${picked}: Auto model could not pick${why}. Enter starts, or pick another model.`
    : `${picked}${why}. Enter starts, or pick another model.`;
}

const KEY = "perch.autoModel";

type Store = Pick<Storage, "getItem" | "setItem">;

function storage(): Store | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Whether Auto model was the last pick in the new-task box. */
export function lastAuto(store: Store | null = storage()): boolean {
  try {
    return store?.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberAuto(on: boolean, store: Store | null = storage()) {
  try {
    store?.setItem(KEY, on ? "1" : "0");
  } catch {
    // Not saved; the pick still applies here.
  }
}
