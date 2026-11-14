// Dev-only gallery of the full-screen Gemini call, served at /live-call-preview.html; not in the packaged app.
// ?avatar=photo|mascot|none&state=connecting|idle|listening|speaking|thinking|muted|ended|error&skin=midnight|daylight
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

const PHOTO = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb199"/><stop offset="1" stop-color="#d6436a"/></linearGradient></defs><rect width="120" height="120" fill="url(#g)"/><circle cx="60" cy="48" r="20" fill="#fff" fill-opacity=".9"/><path d="M20 120c4-28 22-40 40-40s36 12 40 40z" fill="#fff" fill-opacity=".9"/></svg>')}`;
// ?avatar=photo (default) | mascot (the app's default avatar) | none (the initial)
const avatar = params.get("avatar") ?? "photo";
const bot = { id: "rinne", name: "Rinne", color: "teal", threadId: "t", mainThreadId: "t", tasks: [], messages: [], ...(avatar === "photo" ? { avatarUrl: PHOTO, avatarCrop: "circle" } : {}) } as unknown as Bot;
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

const state = { ...initialState, bots: avatar === "none" ? [] : [bot] } as AppState;
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <StoreContext.Provider value={{ state, dispatch: () => undefined } as never}>
      <LiveCallScreen fallbackName="Rinne" preview={{ ...base, ...(SHOWN[view] ?? {}) }} />
    </StoreContext.Provider>
  </StrictMode>,
);
