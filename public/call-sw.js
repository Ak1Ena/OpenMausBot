// Rings for bot calls when the app is closed. Registered only when the person turns call notifications on (Settings → Bots).
// The payload is server/call-push.ts CallPushPayload: { type, callId, botId, botName, reason, urgent, url, expiresAt }.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function payloadOf(event) {
  try {
    return event.data ? event.data.json() : null;
  } catch {
    return null;
  }
}

self.addEventListener("push", (event) => {
  const call = payloadOf(event);
  if (!call || (call.type !== "call.incoming" && call.type !== "call.test")) return;
  if (call.type === "call.test") {
    event.waitUntil(self.registration.showNotification("OpenMausBot", {
      body: "Call notifications are working on this device.",
      tag: "call-test",
      data: { type: "call.test", url: "/" },
    }));
    return;
  }
  const name = String(call.botName || "A bot");
  if (typeof call.expiresAt === "number" && call.expiresAt <= Date.now()) {
    // iOS revokes a subscription when a push shows nothing, so a ring that expired in transit still gets a quiet notice.
    event.waitUntil(self.registration.showNotification(`Missed call from ${name}`, {
      body: String(call.reason || ""),
      tag: String(call.callId),
      silent: true,
      renotify: false,
      data: { type: "call.missed", url: "/" },
    }));
    return;
  }
  event.waitUntil(self.registration.showNotification(`${name} is calling`, {
    body: String(call.reason || ""),
    tag: String(call.callId),
    requireInteraction: true,
    renotify: false,
    vibrate: call.urgent ? [300, 150, 300, 150, 300] : [200, 100, 200],
    data: { type: "call.incoming", callId: call.callId, url: call.url || `/?incomingCall=${encodeURIComponent(call.callId)}` },
    actions: [{ action: "answer", title: "Answer" }, { action: "decline", title: "Decline" }],
  }));
});

self.addEventListener("notificationclick", (event) => {
  const note = event.notification;
  const data = note.data || {};
  note.close();
  if (data.type !== "call.incoming") {
    event.waitUntil(openApp(data.url || "/", null));
    return;
  }
  if (event.action === "decline") {
    event.waitUntil(fetch(`/api/calls/incoming/${encodeURIComponent(data.callId)}/decline`, { method: "POST", credentials: "same-origin" }).catch(() => undefined));
    return;
  }
  event.waitUntil(openApp(data.url, data.callId));
});

/** Focus a window that is open and tell it which call to show; otherwise open the deep link. */
function sameOrigin(url) {
  try {
    return new URL(url, self.location.origin).origin === self.location.origin;
  } catch {
    return false;
  }
}

async function openApp(url, callId) {
  const target = url && sameOrigin(url) ? url : "/";
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const open = windows.find((client) => "focus" in client);
  if (open) {
    if (callId) open.postMessage({ type: "call.open", callId });
    return open.focus();
  }
  return self.clients.openWindow(target);
}
