// Dev-only gallery of the full-screen Gemini call, served at /live-call-preview.html; not in the packaged app.
// ?state=connecting|idle|listening|speaking|thinking|muted|ended|error&skin=midnight|daylight
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LiveCallScreen } from "@/components/LiveCallScreen";
import { NEW_SCREEN, type LiveMediaState } from "@/lib/live-call-media";
import { applySkinChoice, SKIN_IDS, type SkinId } from "@/lib/skins";
import { initialState, StoreContext, type AppState, type Bot } from "@/state/store";
import "./styles.css";

const params = new URLSearchParams(location.search);
const view = params.get("state") ?? "listening";
const skin = params.get("skin") ?? "midnight";
applySkinChoice(SKIN_IDS.includes(skin as SkinId) ? (skin as SkinId) : "midnight");

const bot = { id: "rinne", name: "Rinne", color: "teal", threadId: "t", mainThreadId: "t", tasks: [], messages: [] } as unknown as Bot;
const base: LiveMediaState = {
  phase: "live", callId: "c", botId: "rinne", threadId: "t", provider: "gemini", startedAt: Date.now() - 84_000, muted: false,
  caption: "", heard: "", notice: null, needsKey: false, busyWith: null, action: null, hangingUp: false, screen: { ...NEW_SCREEN },
};
const talk = { userLine: "Can you check why the deploy is stuck?", botLine: "Sure, let me look at that for you." };
const SHOWN: Record<string, Partial<LiveMediaState>> = {
  connecting: { phase: "starting", startedAt: null },
  idle: { startedAt: null },
  listening: { screen: { ...NEW_SCREEN, ...talk, level: 0.6 } },
  speaking: { screen: { ...NEW_SCREEN, ...talk, speaking: true } },
  thinking: { screen: { ...NEW_SCREEN, userLine: talk.userLine, botLine: "One sec, I'm checking.", tool: "check why the deploy is stuck" } },
  muted: { muted: true, screen: { ...NEW_SCREEN, ...talk } },
  ended: { phase: "ended", notice: "Call ended.", screen: { ...NEW_SCREEN, ...talk } },
  error: { phase: "failed", notice: "Call dropped: the audio could not connect." },
};

const state = { ...initialState, bots: [bot] } as AppState;
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <StoreContext.Provider value={{ state, dispatch: () => undefined } as never}>
      <LiveCallScreen preview={{ ...base, ...(SHOWN[view] ?? {}) }} />
    </StoreContext.Provider>
  </StrictMode>,
);
