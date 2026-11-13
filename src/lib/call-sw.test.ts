import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

type Listener = (event: Record<string, unknown>) => void;

function worker() {
  const listeners: Record<string, Listener> = {};
  const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
  const windows: Array<{ focus: () => unknown; postMessage: (m: unknown) => void }> = [];
  const self = {
    addEventListener: (type: string, fn: Listener) => { listeners[type] = fn; },
    location: { origin: "https://app.example" },
    skipWaiting: () => undefined,
    clients: { claim: () => undefined, matchAll: async () => windows, openWindow: vi.fn(async () => null) },
    registration: { showNotification: async (title: string, options: Record<string, unknown>) => { shown.push({ title, options }); } },
  };
  const fetchMock = vi.fn(async () => ({}));
  runInNewContext(readFileSync(new URL("../../public/call-sw.js", import.meta.url), "utf8"), { self, fetch: fetchMock, URL, Date, encodeURIComponent, String, Promise });
  const waits: Promise<unknown>[] = [];
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    listeners[type]!({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits.splice(0));
  };
  return { shown, windows, self, fetchMock, dispatch };
}
const push = (data: unknown) => ({ data: { json: () => data } });
const ring = (patch = {}) => ({ type: "call.incoming", callId: "c1", botId: "b", botName: "Ella", reason: "Deploy is stuck", urgent: false, url: "/?incomingCall=c1", expiresAt: Date.now() + 30_000, ...patch });

describe("call service worker", () => {
  it("rings with the bot's name, the reason, Answer and Decline, tagged with the call", async () => {
    const w = worker();
    await w.dispatch("push", push(ring()));
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]!.title).toBe("Ella is calling");
    expect(w.shown[0]!.options).toMatchObject({ body: "Deploy is stuck", tag: "c1", requireInteraction: true });
    expect((w.shown[0]!.options.actions as Array<{ action: string }>).map((a) => a.action)).toEqual(["answer", "decline"]);
  });

  it("shows a quiet missed-call notice for a ring that expired, and nothing for anything it does not know", async () => {
    const w = worker();
    await w.dispatch("push", push(ring({ expiresAt: Date.now() - 1 })));
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]!.title).toBe("Missed call from Ella");
    expect(w.shown[0]!.options).toMatchObject({ tag: "c1", silent: true });
    expect(w.shown[0]!.options.requireInteraction).toBeUndefined();
    expect(w.shown[0]!.options.actions).toBeUndefined();
    await w.dispatch("push", push({ type: "other" }));
    expect(w.shown).toHaveLength(1);
  });

  it("shows a plain notification for a test", async () => {
    const w = worker();
    await w.dispatch("push", push({ ...ring(), type: "call.test" }));
    expect(w.shown[0]!.title).toBe("OpenMausBot");
    expect(w.shown[0]!.options.requireInteraction).toBeUndefined();
    expect((w.shown[0]!.options.data as { type: string }).type).toBe("call.test");
  });

  it("Decline posts the decline and opens nothing", async () => {
    const w = worker();
    const close = vi.fn();
    await w.dispatch("notificationclick", { action: "decline", notification: { close, data: { type: "call.incoming", callId: "c1", url: "/?incomingCall=c1" } } });
    expect(close).toHaveBeenCalled();
    expect(w.fetchMock).toHaveBeenCalledWith("/api/calls/incoming/c1/decline", { method: "POST", credentials: "same-origin" });
    expect(w.self.clients.openWindow).not.toHaveBeenCalled();
  });

  it("opens the app's own page instead of a link to another site", async () => {
    for (const url of ["https://evil.example/x", "//evil.example/x", "javascript:alert(1)"]) {
      const w = worker();
      await w.dispatch("notificationclick", { action: "", notification: { close: vi.fn(), data: { type: "call.incoming", callId: "c1", url } } });
      expect(w.self.clients.openWindow, url).toHaveBeenCalledWith("/");
    }
    const same = worker();
    await same.dispatch("notificationclick", { action: "", notification: { close: vi.fn(), data: { type: "call.incoming", callId: "c1", url: "https://app.example/?incomingCall=c1" } } });
    expect(same.self.clients.openWindow).toHaveBeenCalledWith("https://app.example/?incomingCall=c1");
  });

  it("a tap opens the deep link when no window is open, and focuses the window when one is", async () => {
    const w = worker();
    const note = { close: vi.fn(), data: { type: "call.incoming", callId: "c1", url: "/?incomingCall=c1" } };
    await w.dispatch("notificationclick", { action: "", notification: note });
    expect(w.self.clients.openWindow).toHaveBeenCalledWith("/?incomingCall=c1");
    const open = { focus: vi.fn(), postMessage: vi.fn() };
    w.windows.push(open);
    await w.dispatch("notificationclick", { action: "answer", notification: note });
    expect(open.postMessage).toHaveBeenCalledWith({ type: "call.open", callId: "c1" });
    expect(open.focus).toHaveBeenCalled();
  });
});
