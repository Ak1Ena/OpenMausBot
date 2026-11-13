// Gemini Live calls. The Gemini key never leaves the harness: the harness holds the Gemini session and the client talks to the
// harness over a WebSocket (LiveGeminiTransport). Gemini only speaks and listens; its one tool, `delegate`, hands the user's
// request to the bot, and everything the bot says back reaches Gemini as text for it to say (GeminiRelay).
import { randomBytes, timingSafeEqual } from "node:crypto";
import { WebSocket as WsClient } from "ws";
import {
  DEFAULT_GEMINI_LIVE_MODEL, DEFAULT_GEMINI_LIVE_VOICE, GEMINI_LIVE_MODELS, GEMINI_LIVE_VOICES,
  type GeminiLiveModel, type LiveGeminiClientFrame, type LiveGeminiServerFrame,
} from "../shared/live-call-wire.ts";
import type { LiveSocket } from "./live-call-controller.ts";
import { liveInstructions, liveRecentHistory, LiveSessionError, type LiveBot, type LiveEndpoint, type LiveHistoryMessage } from "./live-call.ts";

const GEMINI_SOCKET = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const SETUP_TIMEOUT_MS = 15_000;
const OUTPUT_RATE = 24_000;
const MAX_TEXT_CHARS = 4_000;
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

/** The system instruction for this call: the same one every Live provider gets, how Gemini delegates, and the recent chat. */
export function geminiInstructions(bot: LiveBot, history: LiveHistoryMessage[], { cloudHome = false }: { cloudHome?: boolean } = {}): string {
  const lines = [
    liveInstructions(bot, { cloudHome }),
    "",
    `To delegate, call the \`${GEMINI_DELEGATE_TOOL}\` tool with the user's request in their own words. It answers at once that the work has started; the result follows later as a message. Never answer a question about facts, status, work or approvals yourself.`,
    `A message that starts with ${GEMINI_UPDATE_PREFIX} is not the user speaking: it is a later result, a status note or an instruction from your work. Follow it, speaking to the user naturally, briefly and in the first person, without reading the prefix aloud.`,
    "Do not end the call yourself. When the user asks to hang up, delegate it.",
  ];
  const recent = liveRecentHistory(history);
  if (recent.length) {
    lines.push("", "The conversation so far, most recent last:");
    for (const message of recent) lines.push(`${message.role === "user" ? "User" : "You"}: ${message.text}`);
  }
  return lines.join("\n");
}

export function geminiSetup(input: { endpoint: LiveEndpoint; voice: string; instructions: string }) {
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
          description: "Hands the user's request to the assistant that does the work: looking things up, using apps and files, running tasks, approvals and anything about facts or status.",
          parameters: { type: "OBJECT", properties: { request: { type: "STRING", description: "What the user asked for, in their own words." } }, required: ["request"] },
        }],
      }],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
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
    upstream.send(geminiSetup({ endpoint: input.endpoint, voice: input.voice, instructions: geminiInstructions(input.bot, input.history, { cloudHome: input.cloudHome }) }));
    await ready;
  } catch (error) {
    const detail = error instanceof Error ? error.message : "";
    if (detail === "timeout") throw (upstream?.close(), new LiveSessionError("Gemini did not answer in time. Try the call again.", 502));
    return fail(detail);
  }
  return upstream;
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
  private readonly upstream: GeminiUpstream;
  private readonly forget: () => void;
  private readonly clock: () => number;
  private readonly startedAt: number;
  private client: GeminiClientPort | null = null;
  private playUntil = 0;
  private lastHeard = 0;

  constructor(input: { sessionId: string; token: string; upstream: GeminiUpstream; forget: () => void; clock?: () => number }) {
    this.sessionId = input.sessionId;
    this.token = Buffer.from(input.token);
    this.upstream = input.upstream;
    this.forget = input.forget;
    this.clock = input.clock ?? Date.now;
    this.startedAt = this.clock();
    input.upstream.onMessage = (message) => this.fromGemini(message);
    input.upstream.onClose = (detail) => this.upstreamClosed(detail);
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
    const toolCall = message.toolCall as { functionCalls?: Array<{ id?: unknown; name?: unknown }> } | undefined;
    for (const call of toolCall?.functionCalls ?? []) {
      const id = typeof call.id === "string" ? call.id : "";
      if (!id) continue;
      if (call.name !== GEMINI_DELEGATE_TOOL) {
        this.upstream.send({ toolResponse: { functionResponses: [{ id, name: String(call.name), response: { error: "unknown tool" } }] } });
        continue;
      }
      this.upstream.send({ toolResponse: { functionResponses: [{ id, name: GEMINI_DELEGATE_TOOL, response: { status: "started", instruction: "Say in one short sentence that you are checking. The result follows as a message; do not guess it." } }] } });
      this.deliver({ type: "session.delegation.created", delegation: { id, target: "client" }, offset_ms: this.now() });
    }
    const content = message.serverContent as {
      interrupted?: boolean;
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
      const at = this.now();
      this.deliver({ type: "session.input_transcript.delta", delta: heard, start_ms: Math.min(this.lastHeard, at), end_ms: at });
      this.lastHeard = at;
    }
    for (const part of content.modelTurn?.parts ?? []) {
      const data = part.inlineData?.data;
      if (typeof data !== "string" || !data) continue;
      this.client?.send({ type: "audio", data });
      const startMs = Math.max(this.now(), this.playUntil);
      this.playUntil = startMs + (Buffer.byteLength(data, "base64") / 2 / OUTPUT_RATE) * 1000;
      this.deliver({ type: "session.output_transcript.delta", start_ms: startMs, end_ms: this.playUntil });
    }
  }

  private upstreamClosed(detail: string): void {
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

function updateText(kind: string, content: string): string {
  if (kind === "commentary") return `${GEMINI_UPDATE_PREFIX} Tell the user this now, naturally and in your own words: ${content}`;
  if (kind === "thinking") return `${GEMINI_UPDATE_PREFIX} Status note from your work, for you to know. Mention it only if the user asks or it helps them: ${content}`;
  return `${GEMINI_UPDATE_PREFIX} Instruction: ${content}`;
}

export class GeminiRelays {
  private readonly relays = new Map<string, GeminiRelay>();

  /** A relay for a session just created; its token goes only to the client that started the call. */
  open(sessionId: string, upstream: GeminiUpstream): { relay: GeminiRelay; token: string } {
    const token = randomBytes(32).toString("base64url");
    this.relays.get(sessionId)?.close();
    const relay = new GeminiRelay({ sessionId, token, upstream, forget: () => {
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
