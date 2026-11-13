// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { DEFAULT_CALL_POLICY } from "../../shared/call-policy";

const f = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/state/store", () => ({
  api: f.api,
  useStore: () => ({ state: { bots: [{ id: "ella", name: "Ella" }, { id: "noah", name: "Noah" }] }, dispatch: vi.fn() }),
}));
import { CallPolicySettings } from "./CallPolicySettings";

let host: HTMLDivElement;
let root: Root;
const switchFor = (name: string) => host.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="Let ${name} call you"]`)!;

beforeEach(async () => {
  vi.clearAllMocks();
  setLocale("en");
  f.api.mockImplementation(async (_path: string, init?: RequestInit) => (init?.body ? JSON.parse(String(init.body)) : DEFAULT_CALL_POLICY));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root.render(createElement(CallPolicySettings)));
  await vi.waitFor(() => expect(switchFor("Ella").disabled).toBe(false));
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

describe("CallPolicySettings", () => {
  it("starts with every bot off", () => {
    expect(switchFor("Ella").getAttribute("aria-checked")).toBe("false");
    expect(switchFor("Noah").getAttribute("aria-checked")).toBe("false");
    expect(host.textContent).toContain("Cannot call you");
  });

  it("allows one bot with a PUT of the whole policy, leaving the other off", async () => {
    switchFor("Ella").click();
    await vi.waitFor(() => expect(switchFor("Ella").getAttribute("aria-checked")).toBe("true"));
    const [path, init] = f.api.mock.calls.at(-1)!;
    expect(path).toBe("/api/calls/policy");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toMatchObject({ allowedBotIds: ["ella"], maxPerBotPerHour: 2, maxPerDay: 6 });
    expect(switchFor("Noah").getAttribute("aria-checked")).toBe("false");
  });

  it("turns quiet hours off and hides their times", async () => {
    expect(host.querySelectorAll('input[type="time"]')).toHaveLength(2);
    host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Quiet hours"]')!.click();
    await vi.waitFor(() => expect(host.querySelectorAll('input[type="time"]')).toHaveLength(0));
    expect(JSON.parse(f.api.mock.calls.at(-1)![1].body).quietHours.enabled).toBe(false);
  });

  it("shows a failed save", async () => {
    f.api.mockRejectedValueOnce(new Error("That call policy is not valid."));
    switchFor("Noah").click();
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toBe("That call policy is not valid."));
  });
});
