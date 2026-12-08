// perch service worker (#35): shows Web Push notifications from the daemon
// and opens their thread when one is tapped (#179). It caches nothing and
// never talks to the daemon itself; the payload is only text for the
// notification, the pane it is about and the environment's name.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data?.json() ?? {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = typeof data.title === "string" && data.title ? data.title.slice(0, 120) : "perch";
  const body = typeof data.body === "string" ? data.body.slice(0, 400) : "";
  const pane = Number.isSafeInteger(data.pane) && data.pane >= 0 ? data.pane : null;
  const env = typeof data.env === "string" && data.env && data.env.length <= 64 ? data.env : null;
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icon-192.png",
      tag: pane === null ? "perch" : `perch-pane-${pane}`,
      // Sound off in Settings, Notifications (#85).
      silent: data.silent === true,
      data: { pane, env },
    }),
  );
});

/** Where a cold start goes: the app reads and drops the hash (notify-open.ts). */
function openLink(pane, env) {
  if (pane === null) return "/";
  return env === null ? `/#open=${pane}` : `/#open=${pane}&env=${encodeURIComponent(env)}`;
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data ?? {};
  const pane = Number.isSafeInteger(data.pane) && data.pane >= 0 ? data.pane : null;
  const env = typeof data.env === "string" && data.env ? data.env : null;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (!open) return self.clients.openWindow(openLink(pane, env));
      // perch is open, in front or in the background: tell it which thread.
      // A page the system froze gets the message when it wakes.
      if (pane !== null) open.postMessage({ t: "perch-open", pane, env });
      try {
        await open.focus();
      } catch {
        // Some browsers refuse focus here; opening the link still brings
        // perch up, and the page opens the thread once whichever way it hears.
        return self.clients.openWindow(openLink(pane, env));
      }
    })(),
  );
});
