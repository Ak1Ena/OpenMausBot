// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { resetIncomingCalls } from "@/lib/incoming-calls";
import type { IncomingCall } from "../../shared/wire";

const f = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/state/store", () => ({
  api: f.api,
  useStore: () => ({ state: { connected: true, config: { live: { provider: "gemini" } }, bots: [{ id: "bot-1", name: "Ella" }] }, dispatch: vi.fn() }),
}));
vi.mock("@/lib/live-call-media", () => ({ startLiveCall: vi.fn(), isLiveCallRunning: () => false, useLiveMedia: () => ({ phase: "idle" }) }));
vi.mock("./Avatar", () => ({ BotAvatar: () => null }));
import { IncomingCallHost } from "./IncomingCallScreen";

const call = (): IncomingCall => ({ id: "c1", botId: "bot-1", threadId: "t-9", reason: "Deploy is stuck", urgent: false, at: 1, expiresAt: Date.now() + 45_000, status: "ringing" });
let host: HTMLDivElement;
let root: Root;
const mount = async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root.render(createElement(IncomingCallHost)));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  vi.clearAllMocks();
  setLocale("en");
  resetIncomingCalls();
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  history.replaceState(null, "", "/");
});

describe("incoming call deep link", () => {
  it("opens the ring screen from /?incomingCall=<id> and strips the param", async () => {
    history.replaceState(null, "", "/?incomingCall=c1");
    f.api.mockResolvedValue({ calls: [call()] });
    await mount();
    await vi.waitFor(() => expect(host.querySelector('[role="alertdialog"]')).not.toBeNull());
    expect(host.querySelector("h1")?.textContent).toBe("Ella");
    expect(location.search).toBe("");
  });

  it("says the call is gone when the linked call no longer rings", async () => {
    history.replaceState(null, "", "/?incomingCall=c1");
    f.api.mockResolvedValue({ calls: [] });
    await mount();
    await vi.waitFor(() => expect(host.textContent).toContain("That call is no longer ringing."));
  });
});
