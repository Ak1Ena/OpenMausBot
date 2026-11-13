// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";

const f = vi.hoisted(() => ({ api: vi.fn(), dispatch: vi.fn(), live: {} as Record<string, unknown> }));
vi.mock("@/state/store", () => ({
  api: f.api,
  useStore: () => ({ state: { config: { live: f.live } }, dispatch: f.dispatch }),
}));
import { LiveProviderSettings } from "./LiveProviderSettings";

let host: HTMLDivElement;
let root: Root;
const selects = () => [...host.querySelectorAll("select")];
const pick = (select: HTMLSelectElement, value: string) => {
  select.value = value;
  flushSync(() => select.dispatchEvent(new Event("change", { bubbles: true })));
};

beforeEach(() => {
  vi.clearAllMocks();
  setLocale("en");
  f.live = { configured: false, voice: "", readTypedReplies: true, idleMinutes: 5 };
  f.api.mockResolvedValue({ live: { ...f.live, provider: "gemini" } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

it("offers Gemini Live as a provider and saves the choice", () => {
  flushSync(() => root.render(createElement(LiveProviderSettings)));
  const provider = selects()[0]!;
  expect([...provider.options].map((o) => o.value)).toEqual(["openai", "azure", "fish", "gemini"]);
  pick(provider, "gemini");
  expect(f.api).toHaveBeenCalledWith("/api/live/settings", { method: "PATCH", body: JSON.stringify({ provider: "gemini" }) });
});

it("with Gemini picked shows both models and Kore as the default voice", () => {
  f.live = { ...f.live, provider: "gemini" };
  flushSync(() => root.render(createElement(LiveProviderSettings)));
  const [, model, voice] = selects();
  expect([...model!.options].map((o) => o.value)).toEqual(["gemini-3.8-live", "gemini-3.1-flash-live-preview"]);
  expect(model!.value).toBe("gemini-3.8-live");
  expect(voice!.value).toBe("Kore");
  pick(model!, "gemini-3.1-flash-live-preview");
  expect(f.api).toHaveBeenCalledWith("/api/live/settings", { method: "PATCH", body: JSON.stringify({ geminiModel: "gemini-3.1-flash-live-preview" }) });
});
