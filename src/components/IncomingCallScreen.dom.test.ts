// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { applyIncomingFrame, resetIncomingCalls } from "@/lib/incoming-calls";
import type { IncomingCall } from "../../shared/wire";

const f = vi.hoisted(() => ({ api: vi.fn(), dispatch: vi.fn(), start: vi.fn(), running: false }));
vi.mock("@/state/store", () => ({
  api: f.api,
  useStore: () => ({ state: { connected: true, config: { live: { provider: "gemini" } }, bots: [{ id: "bot-1", name: "Ella" }] }, dispatch: f.dispatch }),
}));
vi.mock("@/lib/live-call-media", () => ({
  startLiveCall: f.start,
  isLiveCallRunning: () => f.running,
  useLiveMedia: () => ({ phase: f.running ? "live" : "idle" }),
}));
vi.mock("./Avatar", () => ({ BotAvatar: () => null }));
import { IncomingCallHost } from "./IncomingCallScreen";

const call = (patch: Partial<IncomingCall> = {}): IncomingCall => ({
  id: "c1", botId: "bot-1", threadId: "t-9", reason: "The deploy is stuck", urgent: false, at: 1, expiresAt: Date.now() + 45_000, status: "ringing", ...patch,
});
let host: HTMLDivElement;
let root: Root;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  f.running = false;
  f.api.mockResolvedValue({ calls: [] });
  setLocale("en");
  resetIncomingCalls();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root.render(createElement(IncomingCallHost)));
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

describe("incoming call ring screen", () => {
  it("shows nothing until a bot rings, then the bot, the reason and two buttons", async () => {
    expect(host.querySelector("[data-incoming-call]")).toBeNull();
    flushSync(() => applyIncomingFrame(call()));
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(host.querySelector("h1")?.textContent).toBe("Ella");
    expect(host.textContent).toContain("The deploy is stuck");
    expect(button("Answer")).toBeTruthy();
    expect(button("Decline")).toBeTruthy();
  });

  it("answering starts the Live call in the returned bot and thread", async () => {
    f.api.mockResolvedValueOnce({ call: call({ status: "answered" }), start: { botId: "bot-1", threadId: "t-9" } });
    flushSync(() => applyIncomingFrame(call()));
    button("Answer").click();
    await vi.waitFor(() => expect(f.start).toHaveBeenCalledWith({ botId: "bot-1", threadId: "t-9", provider: "gemini" }));
    expect(f.api).toHaveBeenLastCalledWith("/api/calls/incoming/c1/answer", { method: "POST" });
    expect(f.dispatch).toHaveBeenCalledWith({ type: "select", id: "bot-1" });
    await tick();
    expect(host.querySelector("[data-incoming-call]")).toBeNull();
  });

  it("declining posts decline and starts no call", async () => {
    flushSync(() => applyIncomingFrame(call()));
    button("Decline").click();
    await vi.waitFor(() => expect(f.api).toHaveBeenLastCalledWith("/api/calls/incoming/c1/decline", { method: "POST" }));
    await tick();
    expect(f.start).not.toHaveBeenCalled();
    expect(host.querySelector("[data-incoming-call]")).toBeNull();
  });

  it("goes away when the bot cancels, and marks an urgent call", () => {
    flushSync(() => applyIncomingFrame(call({ urgent: true })));
    expect(host.textContent).toContain("Urgent call");
    flushSync(() => applyIncomingFrame(call({ status: "cancelled" })));
    expect(host.querySelector("[data-incoming-call]")).toBeNull();
  });

  it("holds Answer while another Live call is running", () => {
    f.running = true;
    flushSync(() => applyIncomingFrame(call()));
    expect(button("Answer").disabled).toBe(true);
    expect(button("Decline").disabled).toBe(false);
  });
});
