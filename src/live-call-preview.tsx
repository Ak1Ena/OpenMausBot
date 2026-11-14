// Dev-only gallery of the full-screen Gemini call, served at /live-call-preview.html; not in the packaged app.
// ?bot=rinne|chief|teal|photo&state=connecting|idle|listening|speaking|thinking|muted|ended|error&skin=midnight|daylight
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

// ?bot=rinne (pink) | chief (blue) | teal | photo (an uploaded avatar: the orb takes its dominant colour)
const PHOTO = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#2b2f3a"/><circle cx="32" cy="32" r="22" fill="#e8872f"/><circle cx="26" cy="26" r="7" fill="#f6b25c"/></svg>')}`;
const BOTS: Record<string, object> = {
  rinne: { name: "Rinne", title: "Personal assistant", color: "pink" },
  chief: { name: "Chief", title: "Chief of Staff", color: "blue" },
  teal: { name: "Hana", title: "", description: "Reviews every change before it ships and keeps the checklist honest", color: "teal" },
  photo: { name: "Mika", title: "Design helper", color: "purple", avatarUrl: PHOTO, avatarCrop: "circle" },
};
const which = params.get("bot") ?? "rinne";
const bot = { id: "rinne", threadId: "t", mainThreadId: "t", tasks: [], messages: [], ...(BOTS[which] ?? BOTS.rinne) } as unknown as Bot;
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
