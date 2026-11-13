// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";

const f = vi.hoisted(() => ({ support: "ok", subscribed: false, enable: vi.fn(), disable: vi.fn(), test: vi.fn() }));
vi.mock("@/lib/call-push", () => ({
  callPushSupport: () => f.support,
  currentSubscription: async () => (f.subscribed ? {} : null),
  enableCallPush: f.enable,
  disableCallPush: f.disable,
  sendTestCallPush: f.test,
}));
import { CallNotificationSettings } from "./CallNotificationSettings";

let host: HTMLDivElement;
let root: Root;
const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!;
const mount = async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root.render(createElement(CallNotificationSettings)));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  vi.clearAllMocks();
  setLocale("en");
  f.support = "ok";
  f.subscribed = false;
  f.enable.mockResolvedValue("on");
  f.test.mockResolvedValue({ sent: 2, pruned: 0, failed: 0 });
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

describe("CallNotificationSettings", () => {
  it("turns notifications on through the permission prompt and then lets the person send a test", async () => {
    await mount();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    const testButton = [...host.querySelectorAll("button")].find((b) => b.textContent === "Send test")!;
    expect(testButton.disabled).toBe(true);
    toggle().click();
    await vi.waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
    expect(f.enable).toHaveBeenCalledOnce();
    testButton.click();
    await vi.waitFor(() => expect(host.textContent).toContain("Sent to 2 device(s)."));
  });

  it("shows a subscribed device as on and turns it off", async () => {
    f.subscribed = true;
    await mount();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    toggle().click();
    await vi.waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("false"));
    expect(f.disable).toHaveBeenCalledOnce();
  });

  it("says so when the person refuses the permission", async () => {
    f.enable.mockResolvedValue("denied");
    await mount();
    toggle().click();
    await vi.waitFor(() => expect(host.textContent).toContain("Notifications were not allowed"));
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  it("tells an iPhone browser tab to add the site to the Home Screen first, and keeps the switch off", async () => {
    f.support = "needs-home-screen";
    await mount();
    expect(host.textContent).toContain("add this site to your Home Screen first");
    expect(toggle().disabled).toBe(true);
  });
});
