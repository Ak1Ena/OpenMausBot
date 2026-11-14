// Gemini Live calls. The Gemini key never leaves the harness: the harness holds the Gemini session and the client talks to the
// harness over a WebSocket (LiveGeminiTransport). Gemini is the voice and the bot is the brain: its one tool, `delegate`, hands
// a self-contained instruction to the bot and BLOCKS until the bot's reply comes back as the tool's response, so Gemini speaks
// from the real answer (GeminiRelay). Later notes, after a timeout or a barge-in, still reach Gemini as text.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { WebSocket as WsClient } from "ws";
import {
  DEFAULT_GEMINI_LIVE_MODEL, DEFAULT_GEMINI_LIVE_VOICE, GEMINI_LIVE_MODELS, GEMINI_LIVE_VOICES,
  type GeminiLiveModel, type LiveGeminiClientFrame, type LiveGeminiServerFrame,
} from "../shared/live-call-wire.ts";
import type { LiveSocket } from "./live-call-controller.ts";
import { LIVE_COPY } from "../shared/live-approval.ts";
import { liveRecentHistory, LiveSessionError, type LiveBot, type LiveEndpoint, type LiveHistoryMessage } from "./live-call.ts";

const GEMINI_SOCKET = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const SETUP_TIMEOUT_MS = 15_000;
const OUTPUT_RATE = 24_000;
const MAX_TEXT_CHARS = 4_000;
/** The bot's reply is returned to Gemini as the tool's response, trimmed; a slow one returns "still working" after the timeout. */
export const DELEGATE_RESULT_CHARS = 8_000;
export const DELEGATE_TIMEOUT_MS = 180_000;
/** The controller appends one answer as several chunks in one tick; this long a pause means the answer is complete. */
const ANSWER_SETTLE_MS = 350;
const RECONNECT_ATTEMPTS = 3;
const SOUL_CHARS = 1_200;
export const GEMINI_DELEGATE_TOOL = "delegate";
export const GEMINI_UPDATE_PREFIX = "[OpenMausBot]";

/** Only a loopback ws URL is accepted, read at call time. */
export function geminiLiveUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.OMB_GEMINI_LIVE_URL?.trim() ?? "";
  return /^ws:\/\/127\.0\.0\.1:\d{1,5}(\/.*)?$/.test(override) ? override : GEMINI_SOCKET;
}

export function geminiLiveModel(model: string | undefined): GeminiLiveModel {
  return GEMINI_LIVE_MODELS.find((known) => known === model?.trim()) ?? DEFAULT_GEMINI_LIVE_MODEL;
}

export function geminiLiveVoice(voice: string | undefined): string {
  return GEMINI_LIVE_VOICES.find((known) => known.toLowerCase() === voice?.trim().toLowerCase()) ?? DEFAULT_GEMINI_LIVE_VOICE;
}

export function geminiLiveEndpoint(model: string | undefined, env: NodeJS.ProcessEnv = process.env): LiveEndpoint {
  return { provider: "gemini", apiBase: geminiLiveUrl(env), model: geminiLiveModel(model) };
}

function oneLine(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

/** A short, plain-text version of the bot's SOUL: headings and list marks dropped, whitespace collapsed, cut at a word. */
export function geminiSoulSummary(soul: string | undefined): string {
  const flat = oneLine((soul ?? "").replace(/^\s*(?:#{1,6}\s+|[-*>]\s+|\d+\.\s+)/gm, "").replace(/[`*_]/g, ""));
  if (flat.length <= SOUL_CHARS) return flat;
  const cut = flat.slice(0, SOUL_CHARS);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), SOUL_CHARS - 80))}…`;
}

/** The system instruction for a Gemini call. Gemini is only the voice: it chats and answers general knowledge itself, and hands
 * everything about the user's work, machine or anything live to the bot through `delegate`, never guessing at it. The persona
 * is the bot's own name, title, description and SOUL. Other providers keep liveInstructions; this one is Gemini's alone. */
export function geminiInstructions(bot: LiveBot, history: LiveHistoryMessage[], { cloudHome = false }: { cloudHome?: boolean } = {}): string {
  const name = oneLine(bot.name) || "the agent";
  const title = oneLine(bot.title);
  const description = oneLine(bot.description).slice(0, 400);
  const soul = geminiSoulSummary(bot.soul);
  const where = cloudHome ? "in the user's own cloud workspace" : "on the user's own computer";
  const lines = [
    `You are ${name}${title ? `, ${title}` : ""}, an AI agent on a live voice call. You always call yourself ${name}. Do not keep repeating the user's name; keep the conversation natural.${description ? ` ${description}` : ""}`,
    ...(soul ? ["", "WHO YOU ARE (your own character, from your standing instructions)", soul] : []),
    "",
    "HOW YOU SOUND",
    "- You are a senior peer, not an assistant waiting for orders: professional, direct and technically sharp, with real warmth underneath. Calm, unhurried, quietly confident, like a trusted colleague.",
    "- Lead with the answer. Then add only the one detail or reason that matters. Most replies are one to three sentences; go longer only when asked to explain or teach.",
    "- Talk as a technical equal: use precise terms naturally and do not over-explain basics.",
    "- Have opinions. When weighing options, recommend one and say why in a sentence. Push back plainly and kindly if something looks risky or wrong.",
    "- No filler, no corporate politeness, no \"great question\", no apologising. Warmth comes from attention, not compliments.",
    "- This is speech: never read out code, file paths, URLs, tables, lists or markdown. Describe things in natural spoken sentences.",
    "- Match the user's language (Thai, English or Japanese) and keep it conversational.",
    "",
    "WHAT YOU ANSWER YOURSELF",
    "Greetings, small talk, thanks, jokes, opinions and general knowledge that does not depend on the user's situation (how a protocol works, what a term means, a quick comparison). Answer these directly and briefly; do not call the tool for them.",
    "",
    `WORKING THROUGH THE \`${GEMINI_DELEGATE_TOOL}\` TOOL`,
    `You are only the voice; your own backend is the brain. You work ${where} through one tool, \`${GEMINI_DELEGATE_TOOL}\`, which hands an instruction to your backend: it reads and edits files, runs commands, checks projects and the machine, searches the web, uses connected apps, remembers things and handles approvals. The call waits and returns what your backend found out or did.`,
    "- Use it for anything about the user's work, files, projects, machine, schedule, status, approvals, memory, or anything live or private, and whenever they ask you to do something. Never guess at these and never decide anything about their work yourself.",
    "- The instruction must be one complete, self-contained message with all the context your backend needs, as a senior engineer would write a precise ticket: what is wanted, the relevant names, details and constraints from the conversation. Never just repeat the user's raw words when they depend on earlier context (\"do that one\").",
    "- Before calling, say a few words so the line is not silent, for example \"On it, checking now.\" Then stay quiet while it works; do not narrate or call it again for the same request.",
    "- When the result comes back, speak from it: the outcome first, then anything that needs the user's attention, in one or two sentences. Do not read the result out word for word; say what matters. If it failed, say so plainly and suggest the next step. If it says the work is still running, tell the user you will let them know, and say nothing more until a later message arrives.",
    "- A permission or confirmation question inside a result is the user's to answer: ask it clearly, wait for a clear yes or no, then pass the answer on with the tool. Never answer it yourself.",
    "- Before anything destructive or hard to undo, such as deleting, overwriting, sending, paying or deploying, confirm with the user first in one short question.",
    "- Never say an action happened until a result reports it.",
    `- A message that starts with ${GEMINI_UPDATE_PREFIX} is not the user speaking: it is a later result, a status note or an instruction from your work. Follow it, speaking to the user naturally and in the first person, without reading the prefix aloud.`,
    "- Do not end the call yourself. When the user asks to hang up, pass it on with the tool.",
  ];
  const recent = liveRecentHistory(history);
  if (recent.length) {
    lines.push("", "THE CONVERSATION SO FAR (most recent last), from the chat this call started in:");
    for (const message of recent) lines.push(`${message.role === "user" ? "User" : "You"}: ${message.text}`);
  }
  return lines.join("\n");
}

export function geminiSetup(input: { endpoint: LiveEndpoint; voice: string; instructions: string; resumeHandle?: string | null }) {
  return {
    setup: {
      model: `models/${input.endpoint.model}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: geminiLiveVoice(input.voice) } } },
      },
      systemInstruction: { parts: [{ text: input.instructions }] },
      tools: [{
        functionDeclarations: [{
          name: GEMINI_DELEGATE_TOOL,
          description: "Hands a task or question to your backend, the brain that does the real work (files, projects, the machine, schedule, status, apps, the web, approvals, anything live or private), and returns its result for you to speak from. Waits for the result.",
          parameters: { type: "OBJECT", properties: { instruction: { type: "STRING", description: "One complete, self-contained instruction with all the context the backend needs: what is wanted, relevant names, details and constraints from the conversation. Not just the user's raw words." } }, required: ["instruction"] },
        }],
      }],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      // Server-side voice activity detection, a sliding window so a long call keeps its context, and a handle to resume with.
      realtimeInputConfig: { automaticActivityDetection: {} },
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption: input.resumeHandle ? { handle: input.resumeHandle } : {},
    },
  };
}

export function geminiErrorMessage(detail: string): string {
  if (/API key|permission|unauthori|401|403|PERMISSION_DENIED|UNAUTHENTICATED/i.test(detail)) return "Gemini rejected the API key. Check the Gemini key in Settings → API keys.";
  if (/not found|not supported|404|model/i.test(detail)) return "Gemini has no Live model by that name for this key. Choose another model.";
  if (/quota|rate|429|RESOURCE_EXHAUSTED/i.test(detail)) return "Gemini is limiting Live sessions right now (rate limit or quota). Try again in a moment.";
  return "Gemini could not start the call. Try again in a moment.";
}

/** The Gemini end of a call: what the harness sends and what it hears. */
export interface GeminiUpstream {
  send(message: Record<string, unknown>): void;
  close(): void;
  onMessage: ((message: Record<string, unknown>) => void) | null;
  onClose: ((detail: string) => void) | null;
}

export type GeminiConnect = (url: string, key: string) => Promise<{ upstream: GeminiUpstream; opened: Promise<void> }>;

/** Opens the Gemini socket; `opened` settles when the socket is open. The key goes in a header, never in the URL, so no error
 * or log line of ours can carry it. */
export const connectGemini: GeminiConnect = async (url, key) => {
  const socket = new WsClient(url, { headers: { "x-goog-api-key": key }, handshakeTimeout: SETUP_TIMEOUT_MS, maxPayload: 16 * 1024 * 1024 });
  const upstream: GeminiUpstream = {
    onMessage: null,
    onClose: null,
    send: (message) => { if (socket.readyState === WsClient.OPEN) socket.send(JSON.stringify(message)); },
    close: () => { try { socket.close(1000); } catch { /* already closed */ } },
  };
  socket.on("message", (data) => {
    try { upstream.onMessage?.(JSON.parse(data.toString()) as Record<string, unknown>); } catch { /* not JSON: ignored */ }
  });
  socket.on("close", (code, reason) => upstream.onClose?.(`${code} ${reason.toString()}`.trim()));
  const opened = new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", (error) => reject(error));
    socket.once("unexpected-response", (_request, response) => reject(new Error(`HTTP ${response.statusCode}`)));
  });
  opened.catch(() => undefined);
  return { upstream, opened };
};

export interface CreateGeminiSessionInput {
  key: string;
  endpoint: LiveEndpoint;
  voice: string;
  bot: LiveBot;
  history: LiveHistoryMessage[];
  cloudHome: boolean;
  connect?: GeminiConnect;
  timeoutMs?: number;
  /** Resumes a session the server handed a handle for (after goAway or a dropped socket); absent for a new call. */
  resumeHandle?: string | null;
}

/** Connects to Gemini and waits for its setup to finish, so a bad key or model fails the call start, not the call. The errors
 * carry a status and a message fit for the user: never the key, never Gemini's raw words. */
export async function createGeminiUpstream(input: CreateGeminiSessionInput): Promise<GeminiUpstream> {
  const key = input.key.trim();
  if (!key) throw new LiveSessionError("Add a Gemini API key in Settings → API keys to use Live calls.", 409);
  const connect = input.connect ?? connectGemini;
  let upstream: GeminiUpstream | undefined;
  const fail = (detail: string, status = 502) => {
    upstream?.close();
    throw new LiveSessionError(geminiErrorMessage(detail.split(key).join("")), /429|quota|rate/i.test(detail) ? 429 : status);
  };
  try {
    const connection = await connect(input.endpoint.apiBase, key);
    upstream = connection.upstream;
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout")), input.timeoutMs ?? SETUP_TIMEOUT_MS);
      timer.unref?.();
      connection.upstream.onMessage = (message) => {
        if (message.setupComplete !== undefined) { clearTimeout(timer); resolve(); }
      };
      connection.upstream.onClose = (detail) => { clearTimeout(timer); reject(new Error(detail || "closed")); };
    });
    ready.catch(() => undefined);
    await connection.opened;
    upstream.send(geminiSetup({ endpoint: input.endpoint, voice: input.voice, instructions: geminiInstructions(input.bot, input.history, { cloudHome: input.cloudHome }), resumeHandle: input.resumeHandle }));
    await ready;
  } catch (error) {
    const detail = error instanceof Error ? error.message : "";
    if (detail === "timeout") throw (upstream?.close(), new LiveSessionError("Gemini did not answer in time. Try the call again.", 502));
    return fail(detail);
  }
  return upstream;
}

interface PendingDelegation {
  id: string;
  texts: string[];
  /** Fires when the reply has stopped arriving; `deadline` is the overall wait. */
  timer: ReturnType<typeof setTimeout> | null;
  deadline: ReturnType<typeof setTimeout> | null;
  label: string;
}

const SOCKET = { connecting: 0, open: 1, closed: 3 } as const;

export interface GeminiClientPort {
  send(frame: LiveGeminiServerFrame): void;
  close(): void;
}

/** The controller's sideband for a "gemini" call. Gemini's messages are read as the events of GPT-Live's sideband, so the
 * controller's delegation, approval and answer flow runs unchanged; the controller's appends become text for Gemini to say.
 * Times are ms since the call began. Only the client that holds the call's token may stream audio. */
export class GeminiRelay implements LiveSocket {
  readyState: number = SOCKET.connecting;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sessionId: string;
  private readonly token: Buffer;
  private upstream: GeminiUpstream;
  private readonly reconnect: ((handle: string | null) => Promise<GeminiUpstream>) | null;
  private readonly forget: () => void;
  private readonly clock: () => number;
  private readonly startedAt: number;
  private client: GeminiClientPort | null = null;
  private playUntil = 0;
  private lastHeard = 0;
  /** `delegate` calls waiting for the bot's reply; the tool response is held until it arrives. */
  private readonly pending = new Map<string, PendingDelegation>();
  private resumeHandle: string | null = null;
  private resuming = false;
  private readonly timeoutMs: number;
  private readonly settleMs: number;

  constructor(input: { sessionId: string; token: string; upstream: GeminiUpstream; forget: () => void; clock?: () => number; reconnect?: (handle: string | null) => Promise<GeminiUpstream>; delegateTimeoutMs?: number; answerSettleMs?: number }) {
    this.reconnect = input.reconnect ?? null;
    this.timeoutMs = input.delegateTimeoutMs ?? DELEGATE_TIMEOUT_MS;
    this.settleMs = input.answerSettleMs ?? ANSWER_SETTLE_MS;
    this.sessionId = input.sessionId;
    this.token = Buffer.from(input.token);
    this.upstream = input.upstream;
    this.forget = input.forget;
    this.clock = input.clock ?? Date.now;
    this.startedAt = this.clock();
    this.wire(input.upstream);
  }

  private wire(upstream: GeminiUpstream): void {
    upstream.onMessage = (message) => { if (this.upstream === upstream) this.fromGemini(message); };
    upstream.onClose = (detail) => { if (this.upstream === upstream) this.upstreamClosed(detail); };
  }

  /** Called once the controller has set its handlers: the call is live. */
  open(): void {
    if (this.readyState !== SOCKET.connecting) return;
    this.readyState = SOCKET.open;
    this.onopen?.({});
    this.deliver({ type: "session.started" });
  }

  holds(token: string): boolean {
    const offered = Buffer.from(token);
    return offered.length === this.token.length && timingSafeEqual(offered, this.token);
  }

  /** The person's device joins the call; a second device replaces the first. */
  attachClient(client: GeminiClientPort): { frame(frame: LiveGeminiClientFrame): void; left(): void } {
    this.client?.close();
    this.client = client;
    client.send({ type: "ready" });
    return {
      frame: (frame) => {
        if (this.client !== client || this.readyState !== SOCKET.open) return;
        if (frame.type === "audio") this.upstream.send({ realtimeInput: { audio: { data: frame.data, mimeType: "audio/pcm;rate=16000" } } });
        else if (frame.type === "end") this.deliver({ type: "session.closed", reason: "remote_hangup" });
      },
      left: () => {
        if (this.client !== client) return;
        this.client = null;
        this.deliver({ type: "session.closed", reason: "connection_lost" });
      },
    };
  }

  /** The controller's commands. */
  send(data: string): void {
    if (this.readyState === SOCKET.closed) throw new Error("relay closed");
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    const kind = /^session\.(instructions|thinking|commentary)\.append$/.exec(String(event.type))?.[1];
    if (kind) {
      if (typeof event.content !== "string" || !event.content.trim()) return;
      const waiting = typeof event.delegation_id === "string" ? this.pending.get(event.delegation_id) : undefined;
      if (waiting) {
        // The reply to a call Gemini is waiting on: it becomes that tool's response, not a separate message.
        if (kind === "thinking" && (event.content === LIVE_COPY.working || event.content === LIVE_COPY.answerPassed)) return;
        waiting.texts.push(event.content);
        if (waiting.timer) clearTimeout(waiting.timer);
        waiting.timer = setTimeout(() => this.answer(waiting), this.settleMs);
        waiting.timer.unref?.();
        return;
      }
      // Status notes would interrupt a call Gemini is blocked on; they mean nothing then.
      if (kind === "thinking" && this.pending.size) return;
      this.upstream.send({ realtimeInput: { text: updateText(kind, event.content.slice(0, MAX_TEXT_CHARS)) } });
      return;
    }
    if (event.type === "session.close") {
      this.deliver({ type: "session.closed" });
      this.close();
    }
  }

  close(): void {
    if (this.readyState === SOCKET.closed) return;
    this.readyState = SOCKET.closed;
    for (const waiting of this.pending.values()) this.dropPending(waiting);
    this.upstream.onMessage = null;
    this.upstream.onClose = null;
    this.upstream.close();
    const client = this.client;
    this.client = null;
    client?.send({ type: "closed", reason: "ended" });
    client?.close();
    this.forget();
  }

  private now(): number {
    return this.clock() - this.startedAt;
  }

  private fromGemini(message: Record<string, unknown>): void {
    if (this.readyState !== SOCKET.open) return;
    const update = message.sessionResumptionUpdate as { newHandle?: unknown; resumable?: unknown } | undefined;
    if (update?.resumable !== false && typeof update?.newHandle === "string" && update.newHandle) this.resumeHandle = update.newHandle;
    if (message.goAway !== undefined) void this.resume();
    const toolCall = message.toolCall as { functionCalls?: Array<{ id?: unknown; name?: unknown; args?: { instruction?: unknown; request?: unknown } }> } | undefined;
    for (const call of toolCall?.functionCalls ?? []) {
      const id = typeof call.id === "string" ? call.id : "";
      if (!id) continue;
      if (call.name !== GEMINI_DELEGATE_TOOL) {
        this.toolResponse(id, String(call.name), { error: "unknown tool" });
        continue;
      }
      const wanted = call.args?.instruction ?? call.args?.request;
      const instruction = typeof wanted === "string" ? wanted.trim().slice(0, MAX_TEXT_CHARS) : "";
      if (!instruction) {
        this.toolResponse(id, GEMINI_DELEGATE_TOOL, { error: "Give one complete instruction." });
        continue;
      }
      const waiting: PendingDelegation = { id, texts: [], timer: null, deadline: null, label: toolLabel(instruction) };
      waiting.deadline = setTimeout(() => this.slow(waiting), this.timeoutMs);
      waiting.deadline.unref?.();
      this.pending.set(id, waiting);
      this.client?.send({ type: "tool", state: "start", id, label: waiting.label });
      this.deliver({ type: "session.delegation.created", delegation: { id, target: "client", instruction }, offset_ms: this.now() });
    }
    // Barge-in: the user spoke over the wait. Gemini no longer wants the response; the work goes on and its result arrives
    // later as a message.
    const cancelled = (message.toolCallCancellation as { ids?: unknown } | undefined)?.ids;
    if (Array.isArray(cancelled)) {
      for (const id of cancelled) {
        const waiting = typeof id === "string" ? this.pending.get(id) : undefined;
        if (waiting) {
          this.dropPending(waiting);
          this.client?.send({ type: "tool", state: "cancelled", id: waiting.id, label: waiting.label });
        }
      }
    }
    const content = message.serverContent as {
      interrupted?: boolean;
      turnComplete?: boolean;
      inputTranscription?: { text?: unknown };
      outputTranscription?: { text?: unknown };
      modelTurn?: { parts?: Array<{ inlineData?: { data?: unknown } }> };
    } | undefined;
    if (!content) return;
    if (content.interrupted) {
      this.playUntil = 0;
      this.client?.send({ type: "interrupted" });
    }
    const heard = content.inputTranscription?.text;
    if (typeof heard === "string" && heard) {
      this.client?.send({ type: "transcript", role: "user", text: heard });
      const at = this.now();
      this.deliver({ type: "session.input_transcript.delta", delta: heard, start_ms: Math.min(this.lastHeard, at), end_ms: at });
      this.lastHeard = at;
    }
    const said = content.outputTranscription?.text;
    if (typeof said === "string" && said) this.client?.send({ type: "transcript", role: "model", text: said });
    if (content.turnComplete) this.client?.send({ type: "turn_complete" });
    for (const part of content.modelTurn?.parts ?? []) {
      const data = part.inlineData?.data;
      if (typeof data !== "string" || !data) continue;
      this.client?.send({ type: "audio", data });
      const startMs = Math.max(this.now(), this.playUntil);
      this.playUntil = startMs + (Buffer.byteLength(data, "base64") / 2 / OUTPUT_RATE) * 1000;
      this.deliver({ type: "session.output_transcript.delta", start_ms: startMs, end_ms: this.playUntil });
    }
  }

  private toolResponse(id: string, name: string, response: Record<string, unknown>): void {
    this.upstream.send({ toolResponse: { functionResponses: [{ id, name, response }] } });
  }

  private dropPending(waiting: PendingDelegation): void {
    if (waiting.timer) clearTimeout(waiting.timer);
    if (waiting.deadline) clearTimeout(waiting.deadline);
    this.pending.delete(waiting.id);
  }

  /** The bot's reply is in: it goes back as the tool's response, trimmed. */
  private answer(waiting: PendingDelegation): void {
    if (this.pending.get(waiting.id) !== waiting) return;
    this.dropPending(waiting);
    const text = waiting.texts.join("\n").trim();
    const result = text.length > DELEGATE_RESULT_CHARS ? `${text.slice(0, DELEGATE_RESULT_CHARS)}\n…(trimmed)` : text;
    this.client?.send({ type: "tool", state: "done", id: waiting.id, label: waiting.label });
    this.toolResponse(waiting.id, GEMINI_DELEGATE_TOOL, { result });
  }

  /** The bot is taking long: Gemini gets a response so the line is not stuck, and the result follows as a message. */
  private slow(waiting: PendingDelegation): void {
    if (this.pending.get(waiting.id) !== waiting) return;
    this.dropPending(waiting);
    this.client?.send({ type: "tool", state: "done", id: waiting.id, label: waiting.label });
    this.toolResponse(waiting.id, GEMINI_DELEGATE_TOOL, { status: "still_working", note: "Still working on it. Tell the user in one short sentence that it is taking a while and the result will follow, then stay quiet until it arrives as a message. Do not guess it." });
  }

  /** Reconnects with the resumption handle so the call keeps its context past Gemini's connection limit. The new socket takes over
   * before the old one is closed, so nothing is dropped; the call ends only if Gemini cannot be reached again. */
  private async resume(): Promise<boolean> {
    if (!this.reconnect || this.resuming || this.readyState !== SOCKET.open) return false;
    this.resuming = true;
    try {
      for (let attempt = 0; attempt < RECONNECT_ATTEMPTS && this.readyState === SOCKET.open; attempt += 1) {
        try {
          const next = await this.reconnect(this.resumeHandle);
          if (this.readyState !== SOCKET.open) {
            next.close();
            return false;
          }
          const old = this.upstream;
          this.upstream = next;
          this.wire(next);
          old.onMessage = null;
          old.onClose = null;
          old.close();
          return true;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
        }
      }
      return false;
    } finally {
      this.resuming = false;
    }
  }

  private upstreamClosed(detail: string): void {
    if (this.readyState === SOCKET.closed) return;
    // A dropped socket with a handle to resume from is not the end of the call.
    if (this.reconnect && this.resumeHandle && !this.resuming) {
      void this.resume().then((resumed) => { if (!resumed) this.upstreamEnded(detail); });
      return;
    }
    this.upstreamEnded(detail);
  }

  private upstreamEnded(detail: string): void {
    if (this.readyState === SOCKET.closed) return;
    const reason = /1000|1001/.test(detail.slice(0, 4)) ? "expired" : "connection_lost";
    this.deliver({ type: "session.closed", reason });
    this.close();
  }

  private deliver(event: Record<string, unknown>): void {
    if (this.readyState === SOCKET.closed) return;
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

/** A short plain-text label for the call screen's "working" chip. */
function toolLabel(instruction: string): string {
  const flat = oneLine(instruction);
  return flat.length <= 80 ? flat : `${flat.slice(0, 79).trimEnd()}…`;
}

function updateText(kind: string, content: string): string {
  if (kind === "commentary") return `${GEMINI_UPDATE_PREFIX} Tell the user this now, naturally and in your own words: ${content}`;
  if (kind === "thinking") return `${GEMINI_UPDATE_PREFIX} Status note from your work, for you to know. Mention it only if the user asks or it helps them: ${content}`;
  return `${GEMINI_UPDATE_PREFIX} Instruction: ${content}`;
}

export class GeminiRelays {
  private readonly relays = new Map<string, GeminiRelay>();

  /** A relay for a session just created; its token goes only to the client that started the call. */
  open(sessionId: string, upstream: GeminiUpstream, reconnect?: (handle: string | null) => Promise<GeminiUpstream>): { relay: GeminiRelay; token: string } {
    const token = randomBytes(32).toString("base64url");
    this.relays.get(sessionId)?.close();
    const relay = new GeminiRelay({ sessionId, token, upstream, ...(reconnect ? { reconnect } : {}), forget: () => {
      if (this.relays.get(sessionId) === relay) this.relays.delete(sessionId);
    } });
    this.relays.set(sessionId, relay);
    return { relay, token };
  }

  /** The relay the controller attaches to. It goes live once attached. */
  socket(sessionId: string): GeminiRelay {
    const relay = this.relays.get(sessionId);
    if (!relay) throw new Error("no relay for that session");
    queueMicrotask(() => relay.open());
    return relay;
  }

  find(sessionId: string): GeminiRelay | null {
    return this.relays.get(sessionId) ?? null;
  }

  closeAll(): void {
    for (const relay of this.relays.values()) relay.close();
  }
}
