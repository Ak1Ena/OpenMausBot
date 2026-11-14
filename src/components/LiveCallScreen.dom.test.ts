// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { NEW_SCREEN, type LiveMediaState } from "@/lib/live-call-media";

const f = vi.hoisted(() => ({ media: {} as unknown, hangUp: vi.fn(), mute: vi.fn(), minimize: vi.fn() }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: { bots: [{ id: "bot-1", name: "Ella", title: "Chief of Staff", description: "Runs the team", color: "blue" }] } }) }));
vi.mock("@/lib/live-call-media", async (original) => ({
  ...(await original<typeof import("@/lib/live-call-media")>()),
  useLiveMedia: () => f.media,
  hangUpLiveCall: f.hangUp,
  setLiveMuted: f.mute,
  setLiveScreenMinimized: f.minimize,
}));
import { LiveCallScreen, liveScreenMode, liveScreenShown } from "./LiveCallScreen";

const media = (patch: Partial<LiveMediaState> = {}): LiveMediaState => ({
  phase: "live", callId: "c", botId: "bot-1", threadId: "t", provider: "gemini", startedAt: Date.now(), muted: false, caption: "", heard: "",
  notice: null, needsKey: false, busyWith: null, action: null, hangingUp: false, screen: { ...NEW_SCREEN }, ...patch,
});
let host: HTMLDivElement;
let root: Root;
const render = (m: LiveMediaState) => {
  f.media = m;
  flushSync(() => root.render(createElement(LiveCallScreen)));
};
const state = () => host.querySelector("[data-live-screen]")?.getAttribute("data-state");

beforeEach(() => {
  vi.clearAllMocks();
  setLocale("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

describe("full-screen Live call", () => {
  it("only shows for Gemini calls that are not tucked away", () => {
    expect(liveScreenShown(media())).toBe(true);
    expect(liveScreenShown(media({ provider: "fish" }))).toBe(false);
    expect(liveScreenShown(media({ minimized: true }))).toBe(false);
    expect(liveScreenShown(media({ phase: "idle" }))).toBe(false);
    expect(liveScreenShown(media({ phase: "ended", notice: "Call ended." }))).toBe(true);
    render(media({ provider: "fish" }));
    expect(host.querySelector("[data-live-screen]")).toBeNull();
  });

  it("maps the call to the orb's state", () => {
    expect(liveScreenMode(media({ phase: "starting", startedAt: null }))).toBe("connecting");
    expect(liveScreenMode(media())).toBe("listening");
    expect(liveScreenMode(media({ screen: { ...NEW_SCREEN, speaking: true } }))).toBe("speaking");
    expect(liveScreenMode(media({ screen: { ...NEW_SCREEN, speaking: true, tool: "x" } }))).toBe("thinking");
    expect(liveScreenMode(media({ muted: true }))).toBe("muted");
    expect(liveScreenMode(media({ phase: "ended", notice: "Call ended." }))).toBe("ended");
    expect(liveScreenMode(media({ startedAt: null }))).toBe("idle");
  });

  it("shows the bot, its status, both captions and the tool chip while it works", () => {
    render(media({ screen: { ...NEW_SCREEN, userLine: "Check the deploy", botLine: "On it.", tool: "check the deploy" } }));
    expect(state()).toBe("thinking");
    expect(host.querySelector("h1")?.textContent).toBe("Ella");
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Ella is working…");
    expect(host.querySelector('[data-live-caption="user"]')?.textContent).toBe("Check the deploy");
    expect(host.querySelector('[data-live-caption="model"]')?.textContent).toBe("On it.");
    expect(host.querySelector("[data-live-tool]")?.textContent).toBe("→ check the deploy");
    render(media());
    expect(host.querySelector("[data-live-tool]")).toBeNull();
  });

  it("mute, end and back call into the call", () => {
    render(media());
    host.querySelector<HTMLButtonElement>('button[aria-label="Mute"]')!.click();
    expect(f.mute).toHaveBeenCalledWith(true);
    host.querySelector<HTMLButtonElement>('button[aria-label="Hang up"]')!.click();
    expect(f.hangUp).toHaveBeenCalled();
    host.querySelector<HTMLButtonElement>('button[aria-label="Back to chat"]')!.click();
    expect(f.minimize).toHaveBeenCalledWith(true);
  });

  it("draws a glowing orb with no letter or avatar in it, its scale following the mic level", () => {
    render(media({ screen: { ...NEW_SCREEN, level: 0.5 } }));
    const orb = host.querySelector("[data-live-orb]")!;
    expect(orb.querySelector(".live-orb-body")).not.toBeNull();
    expect(orb.textContent).toBe("");
    expect(orb.querySelector("img, [data-avatar]")).toBeNull();
    expect(orb.querySelector<HTMLElement>(".live-orb-scale")!.style.getPropertyValue("--orb-level")).toBe("0.5");
    render(media({ muted: true, screen: { ...NEW_SCREEN, level: 0.5 } }));
    expect(host.querySelector<HTMLElement>(".live-orb-scale")!.style.getPropertyValue("--orb-level")).toBe("0");
  });

  it("puts the bot's role under its name, and colours the orb from the bot's colour", () => {
    render(media());
    const lines = [...host.querySelectorAll("h1, [data-live-byline], [role=status]")].map((node) => node.textContent);
    expect(lines).toEqual(["Ella", "Chief of Staff", "Listening…"]);
    expect(host.querySelector<HTMLElement>("[data-live-orb]")!.style.getPropertyValue("--orb-base")).toBe("var(--identity-blue)");
  });
});
