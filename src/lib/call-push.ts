// Call notifications on this device: the Web Push subscription for rings when the app is closed.
// Routes are server/routes/call-push.ts; the worker is public/call-sw.js.
import { api } from "@/state/store";

export const CALL_SW_URL = "/call-sw.js";
/** The deep link a ring notification opens (server/call-push.ts callPayload). */
export const INCOMING_CALL_PARAM = "incomingCall";

export type CallPushSupport = "ok" | "unsupported" | "needs-home-screen";

interface Env {
  userAgent: string;
  maxTouchPoints: number;
  standalone: boolean;
  hasPush: boolean;
}

export function pushEnvironment(): Env {
  const nav = globalThis.navigator as Navigator & { standalone?: boolean };
  return {
    userAgent: nav?.userAgent ?? "",
    maxTouchPoints: nav?.maxTouchPoints ?? 0,
    standalone: nav?.standalone === true || globalThis.matchMedia?.("(display-mode: standalone)")?.matches === true,
    hasPush: Boolean(nav && "serviceWorker" in nav && globalThis.window && "PushManager" in globalThis.window && "Notification" in globalThis.window),
  };
}

/** iOS only delivers Web Push to a site added to the Home Screen (16.4+); there the API is missing in a plain tab. */
export function callPushSupport(env: Env = pushEnvironment()): CallPushSupport {
  const ios = /iPhone|iPad|iPod/.test(env.userAgent) || (/Macintosh/.test(env.userAgent) && env.maxTouchPoints > 1);
  if (ios && !env.standalone) return "needs-home-screen";
  return env.hasPush ? "ok" : "unsupported";
}

export function urlBase64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = (value + "=".repeat((4 - (value.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let at = 0; at < raw.length; at += 1) out[at] = raw.charCodeAt(at);
  return out;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration(CALL_SW_URL);
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** Asks for permission, subscribes with the server's key and tells the server. Resolves "denied" when the person says no. */
export async function enableCallPush(): Promise<"on" | "denied"> {
  if ((await Notification.requestPermission()) !== "granted") return "denied";
  await navigator.serviceWorker.register(CALL_SW_URL, { scope: "/" });
  const registration = await navigator.serviceWorker.ready;
  const { publicKey } = await api<{ publicKey: string }>("/api/calls/push/key");
  const subscription = (await registration.pushManager.getSubscription())
    ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(publicKey) }));
  await api("/api/calls/push/subscription", { method: "POST", body: JSON.stringify(subscription.toJSON()) });
  return "on";
}

export async function disableCallPush(): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  const endpoint = subscription.endpoint;
  await subscription.unsubscribe();
  await api("/api/calls/push/subscription", { method: "DELETE", body: JSON.stringify({ endpoint }) }).catch(() => undefined);
}

export function sendTestCallPush(): Promise<{ sent: number; pruned: number; failed: number }> {
  return api("/api/calls/push/test", { method: "POST" });
}

/** The call id a deep link names, removed from the address bar so a reload does not ring it again. */
export function takeIncomingCallParam(): string | null {
  const url = new URL(globalThis.location.href);
  const id = url.searchParams.get(INCOMING_CALL_PARAM);
  if (id === null) return null;
  url.searchParams.delete(INCOMING_CALL_PARAM);
  globalThis.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  return id;
}
