import { useEffect, useRef, useState } from "react";
import { Phone, PhoneOff } from "lucide-react";

import { takeIncomingCallParam } from "@/lib/call-push";
import { t } from "@/lib/i18n";
import { dropIncomingCall, replaceIncomingCalls, useIncomingCalls, type IncomingAnswer } from "@/lib/incoming-calls";
import { isLiveCallRunning, startLiveCall, useLiveMedia } from "@/lib/live-call-media";
import { api, useStore } from "@/state/store";
import type { IncomingCall } from "../../shared/wire";
import { BotAvatar } from "./Avatar";

/** The full-screen ring when a bot calls. Answer starts the normal Live call in the chat the call is about. */
export function IncomingCallScreen({ call }: { call: IncomingCall }) {
  const { state, dispatch } = useStore();
  const media = useLiveMedia();
  const bot = state.bots.find((candidate) => candidate.id === call.botId);
  const name = bot?.name ?? call.botId;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answerRef = useRef<HTMLButtonElement>(null);
  const onCall = isLiveCallRunning(media.phase);

  useEffect(() => {
    answerRef.current?.focus();
    const left = call.expiresAt - Date.now();
    const timer = setTimeout(() => dropIncomingCall(call.id), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [call.id, call.expiresAt]);

  const settle = async (verb: "answer" | "decline") => {
    setBusy(true);
    setError(null);
    try {
      const body = await api<IncomingAnswer>(`/api/calls/incoming/${encodeURIComponent(call.id)}/${verb}`, { method: "POST" });
      dropIncomingCall(call.id);
      if (verb === "answer" && body.start) {
        dispatch({ type: "select", id: body.start.botId });
        void startLiveCall({ botId: body.start.botId, threadId: body.start.threadId, provider: state.config?.live?.provider });
      }
    } catch (cause) {
      // Answered elsewhere, missed, or cancelled by the bot: nothing left to answer.
      dropIncomingCall(call.id);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`ring-name-${call.id}`}
      aria-describedby={`ring-reason-${call.id}`}
      data-incoming-call={call.id}
      className="fixed inset-0 z-[1000] flex flex-col items-center justify-between gap-8 bg-canvas/95 px-6 py-[max(3rem,env(safe-area-inset-top))] pb-[max(3rem,env(safe-area-inset-bottom))] text-ink backdrop-blur-md"
    >
      <div className="text-[13px] font-medium text-ink-secondary" role="status">{call.urgent ? t("call.incoming.urgent") : t("call.incoming.label")}</div>
      <div className="flex min-w-0 max-w-[420px] flex-col items-center gap-4 text-center">
        {bot ? <BotAvatar bot={bot} state="happy" size={112} animated={false} /> : <div className="size-28 rounded-full bg-control" aria-hidden="true" />}
        <h1 id={`ring-name-${call.id}`} className="max-w-full break-words text-[28px] font-semibold leading-8">{name}</h1>
        <p id={`ring-reason-${call.id}`} className="max-w-full break-words text-[16px] leading-6 text-ink-secondary">{call.reason}</p>
        {onCall && <p className="text-[13px] text-ink-tertiary">{t("call.incoming.onCall")}</p>}
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      </div>
      <div className="flex w-full max-w-[420px] items-start justify-center gap-12">
        <button type="button" disabled={busy} onClick={() => void settle("decline")} className="flex flex-col items-center gap-2 text-[14px] text-ink disabled:opacity-50">
          <span className="flex size-16 items-center justify-center rounded-full bg-danger text-white"><PhoneOff size={26} aria-hidden="true" /></span>
          {t("call.incoming.decline")}
        </button>
        <button ref={answerRef} type="button" disabled={busy || onCall} onClick={() => void settle("answer")} className="flex flex-col items-center gap-2 text-[14px] text-ink disabled:opacity-50">
          <span className="flex size-16 items-center justify-center rounded-full bg-emerald-500 text-white"><Phone size={26} aria-hidden="true" /></span>
          {t("call.incoming.answer")}
        </button>
      </div>
    </div>
  );
}

/** Mounted once. Shows the oldest ringing call; the next one rings after it is settled. */
export function IncomingCallHost() {
  const { state } = useStore();
  const calls = useIncomingCalls();
  const [gone, setGone] = useState(false);
  // A ring notification opens `/?incomingCall=<id>`, or a window that is already open is told the id; either way the
  // server's list says whether that call still rings.
  const linked = useRef<string | null>(null);
  linked.current ??= takeIncomingCallParam();
  const refresh = (wanted: string | null) =>
    api<{ calls: IncomingCall[] }>("/api/calls/incoming")
      .then((body) => {
        replaceIncomingCalls(body.calls);
        setGone(wanted !== null && !body.calls.some((call) => call.id === wanted));
      })
      .catch(() => undefined);
  useEffect(() => {
    if (!state.connected) return;
    void refresh(linked.current);
    linked.current = null;
  }, [state.connected]);
  useEffect(() => {
    const worker = globalThis.navigator?.serviceWorker;
    if (!worker) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "call.open" && typeof event.data.callId === "string") void refresh(event.data.callId);
    };
    worker.addEventListener("message", onMessage);
    return () => worker.removeEventListener("message", onMessage);
  }, []);
  useEffect(() => {
    if (!gone) return;
    const timer = setTimeout(() => setGone(false), 6000);
    return () => clearTimeout(timer);
  }, [gone]);
  const call = calls[0];
  if (call) return <IncomingCallScreen key={call.id} call={call} />;
  return gone ? <div role="status" className="fixed inset-x-4 top-4 z-[1000] mx-auto max-w-sm rounded-xl border border-hairline bg-panel px-4 py-3 text-center text-[13px] text-ink shadow-lg">{t("call.incoming.gone")}</div> : null;
}
