/* Platinum Creator Hub Web Push service worker.
   Shows notifications even when the installed web app is closed. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
const allowed = new Set(["dashboard","leaderboard","campaigns","arrangedBattles","sponsors","banHelp"]);
self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const view = allowed.has(data.view) ? data.view : "dashboard";
  const title = typeof data.title === "string" ? data.title : "Platinum Creator Hub";
  const body = typeof data.body === "string" ? data.body : "You have a new update.";
  const url = "/?view=" + encodeURIComponent(view);
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: "/platinum-panther-logo.webp",
    badge: "/platinum-panther-logo.webp",
    tag: "platinum-alert-" + (data.id || Date.now()),
    data: { url },
    vibrate: [90, 40, 90],
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin);
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type:"window", includeUncontrolled:true });
    for (const client of clients) {
      if (new URL(client.url).origin === url.origin) {
        await client.focus();
        await client.navigate(url.href);
        return;
      }
    }
    await self.clients.openWindow(url.href);
  })());
});
