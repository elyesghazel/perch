// Keeping a paired browser signed in (#180). The pairing cookie is HttpOnly,
// so the page never sees it: it asks the daemon to set it again with a fresh
// Max-Age while the device is in use. The daemon refuses a browser device that
// went unused for 30 days, and a revoked one at once.

const KEY = "perch.session";
/** Renew at most this often: once a few hours keeps a 30-day cookie topped up
 * without a request on every focus. */
export const RENEW_EVERY = 6 * 60 * 60 * 1000;

type Saved = { paired?: boolean; renewed?: number };

export type Renewal = "renewed" | "session" | "expired" | "refused" | "offline";

function read(storage: Storage | undefined): Saved {
  try {
    const raw = JSON.parse(storage?.getItem(KEY) ?? "null") as Saved | null;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function write(storage: Storage | undefined, saved: Saved) {
  try {
    storage?.setItem(KEY, JSON.stringify(saved));
  } catch {
    // Private mode: renewal still works, only the throttle and the note go.
  }
}

function local(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** Whether this browser was connected once: a pairing form it shows later
 * means the pairing ended, not that it never had one. */
export function wasPaired(storage = local()): boolean {
  return read(storage).paired === true;
}

export function due(storage = local(), now = Date.now()): boolean {
  const renewed = read(storage).renewed;
  return typeof renewed !== "number" || now - renewed >= RENEW_EVERY || renewed > now;
}

/** Ask the daemon to extend this browser's pairing. Only `renewed` and
 * `session` count as a renewal for the throttle. */
export async function renew(
  fetcher: typeof fetch = fetch,
  storage = local(),
  now = Date.now(),
): Promise<Renewal> {
  let response: Response;
  try {
    response = await fetcher("/session", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return "offline";
  }
  if (response.ok) {
    const body = (await response.json().catch(() => null)) as { session?: boolean } | null;
    write(storage, { paired: true, renewed: now });
    return body?.session ? "session" : "renewed";
  }
  if (response.status === 401) {
    const body = (await response.json().catch(() => null)) as { expired?: boolean } | null;
    return body?.expired ? "expired" : "refused";
  }
  return "offline";
}

/** Renew when the last renewal is old enough. */
export async function renewIfDue(fetcher: typeof fetch = fetch, storage = local(), now = Date.now()) {
  if (!due(storage, now)) return null;
  return renew(fetcher, storage, now);
}

/** The connection is live: this browser is paired. */
export function notePaired(storage = local()) {
  const saved = read(storage);
  if (!saved.paired) write(storage, { ...saved, paired: true });
}

export const SIGNED_OUT =
  "This device was signed out: its pairing ended or it was removed in Settings or with " +
  "perch devices revoke. Pair it again with a new code.";

const EXPIRED =
  "This device was signed out: its pairing expired after 30 days without use. " +
  "Pair it again with a new code.";

const LOCAL_ENDED =
  "This session ended with the daemon: a browser paired on the local address is kept in " +
  "memory only, so a restart signs it out. Pair it again with a new code.";

type Place = Pick<Location, "protocol" | "hostname">;

/** Whether this page was opened on the loopback address over plain http, the
 * only place a pairing is a memory-only local session. */
export function onLocalAddress(loc: Place = location): boolean {
  return loc.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(loc.hostname);
}

/** What a dropped or refused connection means, from asking the daemon about
 * this browser's cookie: `null` while the daemon is unreachable or still knows
 * the browser (keep retrying), else the text for the pairing form. */
export async function endedNotice(
  fetcher: typeof fetch = fetch,
  storage = local(),
  now = Date.now(),
  loc: Place = location,
): Promise<string | null> {
  const result = await renew(fetcher, storage, now);
  if (result === "expired") return EXPIRED;
  if (result === "refused") return onLocalAddress(loc) ? LOCAL_ENDED : SIGNED_OUT;
  return null;
}
