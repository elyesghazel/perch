// Keep this browser's Web Push subscription known to the daemon (#85). The
// daemon drops a subscription when the push service answers 404/410, keeps
// only the newest 20, and loses them all with its state directory; a browser
// may also replace its subscription on its own. Then pushes stop without a
// word. So whenever the app connects, a browser that already has permission
// and a subscription for the daemon's current key hands it over again. It
// never asks for permission or subscribes anew: that stays in Settings.

import type { ReplyResult, Request } from "./protocol";

type Ask = (req: Request) => Promise<ReplyResult>;

export interface BrowserSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  /** The VAPID key it was made for, base64url, when the browser says. */
  key: string | null;
}

export type Resync = "sent" | "none" | "other-key" | "refused";

function b64url(bytes: ArrayBuffer): string {
  let raw = "";
  for (const byte of new Uint8Array(bytes)) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The subscription of perch's service worker, if this browser has one and
 * notifications are allowed. */
export async function browserSubscription(): Promise<BrowserSubscription | null> {
  if (typeof window === "undefined" || !window.isSecureContext) return null;
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return null;
  if (Notification.permission !== "granted") return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return null;
  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return null;
  const key = sub.options.applicationServerKey;
  return { endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth, key: key ? b64url(key) : null };
}

const okReply = (result: ReplyResult) =>
  !("Err" in result) && (result.Ok as { ok?: boolean } | null)?.ok === true;

/** Hand the browser's subscription to the daemon again. A view-only device or
 * a loopback session is refused by the daemon; that is fine. */
export async function resyncPush(
  request: Ask,
  subscription: () => Promise<BrowserSubscription | null> = browserSubscription,
): Promise<Resync> {
  const sub = await subscription().catch(() => null);
  if (!sub) return "none";
  const status = await request({ op: "notify_status" });
  if (!okReply(status)) return "refused";
  const key = (status as { Ok: { push?: { key?: string } } }).Ok.push?.key;
  // Made for an older key: every push would be refused. Settings resubscribes.
  if (!key || (sub.key !== null && sub.key !== key)) return "other-key";
  const reply = await request({ op: "push_subscribe", endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth });
  return okReply(reply) ? "sent" : "refused";
}

export type PushState = "unsupported" | "blocked" | "on" | "open-only" | "off";

/** What Web Push really does on this device. A permission alone only covers
 * notifications the open page shows itself; push needs a subscription the
 * daemon holds, which only a successful hand-over proves. */
export function pushState(
  supported: boolean,
  permission: NotificationPermission | "unsupported",
  resync: Resync,
  subscriptions: number,
): PushState {
  if (permission === "denied") return "blocked";
  if (!supported) return "unsupported";
  if (permission !== "granted") return "off";
  return resync === "sent" && subscriptions > 0 ? "on" : "open-only";
}
