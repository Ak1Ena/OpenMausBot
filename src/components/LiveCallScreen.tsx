import { useEffect, useState } from "react";
import { ChevronLeft, Mic, MicOff, PhoneOff } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import {
  hangUpLiveCall, setLiveMuted, setLiveScreenMinimized, useLiveMedia, type LiveMediaState,
} from "@/lib/live-call-media";
import { useStore } from "@/state/store";
import { BotAvatar } from "./Avatar";

export type LiveScreenMode = "connecting" | "listening" | "speaking" | "thinking" | "muted" | "ended";

/** The screen is for Gemini calls: while one runs, and for the few seconds its ending notice shows. */
export function liveScreenShown(media: LiveMediaState): boolean {
  if (media.provider !== "gemini" || media.minimized) return false;
  if (media.phase === "starting" || media.phase === "live" || media.phase === "ending") return true;
  return (media.phase === "ended" || media.phase === "failed") && Boolean(media.notice);
}

export function liveScreenMode(media: LiveMediaState): LiveScreenMode {
  if (media.phase === "ended" || media.phase === "failed" || media.phase === "ending") return "ended";
  if (media.phase === "starting") return "connecting";
  if (media.screen?.tool) return "thinking";
  if (media.screen?.speaking) return "speaking";
  return media.muted ? "muted" : "listening";
}

function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The full-screen call, after the Rinne Gemini call page: an orb, one status line, live captions, mute and end. */
export function LiveCallScreen({ preview, fallbackName }: {
  /** The dev gallery shows a fixed call; the app leaves this out. */ preview?: LiveMediaState;
  /** Only the gallery: the name to show when the store has no such bot. */ fallbackName?: string;
} = {}) {
  const live = useLiveMedia();
  const media = preview ?? live;
  const { state } = useStore();
  const [now, setNow] = useState(() => Date.now());
  const shown = liveScreenShown(media);
  useEffect(() => {
    if (!shown || media.startedAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [shown, media.startedAt]);
  if (!shown) return null;

  const bot = state.bots.find((candidate) => candidate.id === media.botId);
  const name = bot?.name ?? fallbackName ?? "";
  const mode = liveScreenMode(media);
  const screen = media.screen;
  const failed = media.phase === "failed";
  const status = mode === "ended"
    ? media.notice ?? t("call.screen.ended")
    : mode === "connecting" ? t("call.screen.startingStatus")
    : mode === "thinking" ? t("call.screen.working", { name })
    : mode === "speaking" ? t("call.screen.speaking")
    : mode === "muted" ? t("call.screen.muted")
    : media.startedAt === null ? t("call.screen.subtitle") : t("call.screen.listening");
  const level = mode === "listening" ? screen?.level ?? 0 : 0;
  const muteLabel = media.muted ? t("call.live.unmute") : t("call.live.mute");
  const grey = mode === "muted" || mode === "ended";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("call.live.with", { name })}
      data-live-screen=""
      data-state={mode}
      className="fixed inset-0 z-[900] flex h-dvh flex-col overflow-hidden bg-app text-ink select-none"
    >
      <header className="flex-none pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-14 max-w-[640px] items-center justify-between px-4">
          <button
            type="button"
            aria-label={t("call.screen.back")}
            title={t("call.screen.back")}
            onClick={() => setLiveScreenMinimized(true)}
            className="grid size-9 place-items-center rounded-lg text-ink-secondary hover:bg-control hover:text-ink"
          >
            <ChevronLeft size={20} aria-hidden="true" />
          </button>
          <span className="font-mono text-[13px] tabular-nums text-ink-secondary" data-live-timer="">
            {clock(media.startedAt === null ? 0 : now - media.startedAt)}
          </span>
          <span className="size-9" aria-hidden="true" />
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 px-4">
        <div className="relative grid size-[200px] flex-none place-items-center" aria-hidden="true">
          <div className="live-ring live-ring-outer absolute -inset-[22px] rounded-full border border-transparent transition-colors" />
          <div
            className="live-ring absolute inset-0 rounded-full border border-hairline transition-[transform,border-color] duration-75"
            style={{ transform: level ? `scale(${1 + level * 0.12})` : undefined }}
          />
          <div
            data-live-orb=""
            className={cn(
              "relative z-10 grid size-[120px] place-items-center overflow-hidden rounded-full text-[44px] font-bold transition-[filter,opacity] duration-300",
              !bot && "bg-accent text-accent-ink",
              grey && "opacity-55 grayscale",
            )}
          >
            {bot ? <BotAvatar bot={bot} size={120} animated={!grey} /> : name.trim().charAt(0).toUpperCase() || "·"}
          </div>
        </div>

        <div className="w-full max-w-[560px] text-center">
          <h1 className="text-[24px] font-semibold tracking-tight">{name}</h1>
          <p
            role="status"
            aria-live="polite"
            className={cn("mt-0.5 min-h-[22px] text-[14px]", failed ? "text-danger" : "text-ink-secondary")}
          >
            {status}
          </p>
          {screen?.tool && mode === "thinking" && (
            <div
              data-live-tool=""
              className="mx-auto mt-2.5 w-fit max-w-full truncate rounded-lg border border-hairline bg-control px-2.5 py-1.5 font-mono text-[12.5px] text-ink-secondary"
              title={screen.tool}
            >
              {t("call.screen.tool", { label: screen.tool })}
            </div>
          )}
        </div>

        <div className="flex min-h-[72px] w-full max-w-[560px] flex-col gap-1.5 text-center text-[14.5px]" aria-live="polite">
          {screen?.userLine && <div data-live-caption="user" className="line-clamp-2 break-words text-ink-secondary">{screen.userLine}</div>}
          {screen?.botLine && <div data-live-caption="model" className="line-clamp-2 break-words">{screen.botLine}</div>}
        </div>
      </main>

      <footer className="flex-none px-4 pb-[max(28px,calc(env(safe-area-inset-bottom)+16px))] pt-4">
        <div className="flex items-start justify-center gap-[22px]">
          <div className="flex flex-col items-center">
            <button
              type="button"
              aria-pressed={media.muted}
              aria-label={muteLabel}
              disabled={mode === "ended" || mode === "connecting"}
              onClick={() => setLiveMuted(!media.muted)}
              className={cn(
                "grid size-[60px] place-items-center rounded-full border transition-transform active:scale-95 disabled:opacity-40",
                media.muted ? "border-ink bg-ink text-app" : "border-hairline bg-control text-ink",
              )}
            >
              {media.muted ? <MicOff size={24} aria-hidden="true" /> : <Mic size={24} aria-hidden="true" />}
            </button>
            <span className="mt-1.5 text-[11.5px] text-ink-tertiary">{muteLabel}</span>
          </div>
          <div className="flex flex-col items-center">
            <button
              type="button"
              aria-label={t("call.live.hangUp")}
              disabled={media.phase === "ending" || mode === "ended"}
              onClick={() => void hangUpLiveCall()}
              className="grid size-[68px] place-items-center rounded-full border border-danger bg-danger text-danger-ink transition-transform active:scale-95 disabled:opacity-40"
            >
              <PhoneOff size={26} aria-hidden="true" />
            </button>
            <span className="mt-1.5 text-[11.5px] text-ink-tertiary">{t("call.screen.end")}</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
