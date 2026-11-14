/** A Live call as the wire carries it: its state, the record a finished call
 * leaves, and the non-secret Live settings. Types only; `wire.ts` re-exports them. */

/** Which app holds the microphone of a Live call: the desktop app (its own
 * page or a server's page in it), a web browser, or a phone. Self-declared;
 * for display and logs only. The phone apps show a value they do not know as
 * "another device". */
export type LiveClient = "desktop" | "web" | "ios" | "android";
export type LiveCallStatus = "connecting" | "live" | "ending" | "ended";
/** Why a call ended. "signed-out": the sign-in or paired phone that started
 * it was signed out, revoked or unpaired. A client that does not know a
 * reason shows the call's `error` text, or plain "Call ended.". */
export type LiveEndReason =
  | "hung-up" | "idle" | "expired" | "content" | "remote-hangup" | "connection-lost"
  | "sideband-lost" | "deleted" | "shutdown" | "signed-out" | "error";

/** The one Live call a harness runs. Never carries the key or any speech. */
export interface LiveCallState {
  callId: string;
  botId: string;
  threadId: string;
  client: LiveClient;
  voice: string;
  /** epoch ms when the session was created */
  startedAt: number;
  status: LiveCallStatus;
  endReason?: LiveEndReason;
  /** short, user-facing; present when the call ended on a problem */
  error?: string;
}

/** One finished Live call, written once when a call that went live ends. Never carries speech. */
export interface LiveCallRecord {
  callId: string;
  botId: string;
  client: LiveClient;
  /** epoch ms, = LiveCallState.startedAt */
  startedAt: number;
  /** epoch ms when the call ended */
  endedAt: number;
  /** whole seconds: OpenAI usage seconds when given, else wall clock */
  seconds: number;
  endReason: LiveEndReason;
  /** only when LLM thread titles are on and the engine can generateText */
  title?: string;
}

/** Who runs a Live call's voice session: OpenAI itself, a GPT-Live deployment on the user's own Azure OpenAI / Foundry
 * resource, or a Fish Audio Live 3 agent the harness sets up on the person's Fish Audio account, whose session the client joins with Fish's SDK. */
export type LiveProvider = "openai" | "azure" | "fish" | "gemini";

/** Gemini Live models a call may use; the first is the default. */
export const GEMINI_LIVE_MODELS = ["gemini-3.8-live", "gemini-3.1-flash-live-preview"] as const;
export type GeminiLiveModel = typeof GEMINI_LIVE_MODELS[number];
export const DEFAULT_GEMINI_LIVE_MODEL: GeminiLiveModel = "gemini-3.8-live";
export const DEFAULT_GEMINI_LIVE_VOICE = "Kore";
/** The built-in Gemini voices a call may use, as Gemini names them. */
export const GEMINI_LIVE_VOICES = [
  "Kore", "Puck", "Charon", "Zephyr", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe", "Enceladus", "Iapetus",
  "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar", "Alnilam", "Schedar",
  "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat",
] as const;

/** `live`: the key saved for Live calls only; `openai`: the OpenAI API key from Settings → API keys, used when there is no `live` key;
 * `fishAudio`: the Fish Audio key from Settings → API keys, the only key a Fish Audio call uses; `gemini`: the Gemini key from
 * Settings → API keys, the only key a Gemini call uses. */
export type LiveKeySource = "live" | "openai" | "fishAudio" | "gemini";

/** Non-secret Live settings, as GET /api/config and PATCH /api/live/settings report them. */
export interface LiveSettings {
  /** A Live call has everything it needs: a key (`keySource` says which; never the key itself), and for Azure a valid endpoint and deployment. */
  configured: boolean;
  keySource?: LiveKeySource;
  /** Absent means "openai". With "azure" only the `live` key is used and with "fish" only the Fish Audio key, never the OpenAI API key. */
  provider?: LiveProvider;
  /** The Azure resource endpoint as saved, e.g. `https://my-resource.openai.azure.com`. Not a secret. */
  azureEndpoint?: string;
  /** The Azure deployment of gpt-live-1; empty means "gpt-live-1". */
  azureDeployment?: string;
  /** A GPT-Live voice; on a "gemini" call, `geminiVoice` is used instead. */
  voice: string;
  /** Present with provider "gemini". Absent means DEFAULT_GEMINI_LIVE_MODEL. */
  geminiModel?: GeminiLiveModel;
  /** Present with provider "gemini". Absent means DEFAULT_GEMINI_LIVE_VOICE. */
  geminiVoice?: string;
  readTypedReplies: boolean;
  idleMinutes: number;
}

/** The single-use token Fish Audio returns for one agent session (Fish API v1 `LiveKitSessionToken`), passed verbatim to
 * `AgentSession.start({ sessionToken })` of `@fishaudio/agent-client` 1.x. Holds no API key. */
export interface LiveFishSessionToken {
  transport: "livekit";
  session_id: string;
  /** ISO time by which the client must join */
  expires_at: string;
  max_duration_seconds: number;
  livekit_url: string;
  token: string;
}

/** A "fish" call's transport, answered only to the client that started the call: Fish's session token, and the token
 * that client presents on POST /api/live/relay, the call's only route for what it heard and for the bot's replies. */
export interface LiveFishTransport {
  type: "fish";
  session: LiveFishSessionToken;
  relayToken: string;
}

/** What the client of a "fish" call reports on POST /api/live/relay. Times are ms since the client joined the session. */
export type LiveFishRelayEvent =
  | { type: "connected" }
  | { type: "heard"; text: string; startMs: number; endMs: number }
  | { type: "spoke"; startMs: number; endMs: number }
  | { type: "delegate"; id: string; atMs: number }
  | { type: "ended"; reason: string }
  | { type: "error"; code: string };

/** What the harness hands the client of a "fish" call: words for the agent to speak or know (`kind` as on GPT-Live), or the end of the call. */
export type LiveFishRelayCommand =
  | { type: "append"; kind: "instructions" | "thinking" | "commentary"; content: string; delegationId: string | null }
  | { type: "close" };

/** A "gemini" call's transport, answered only to the client that started the call. The Gemini key stays on the harness, which
 * holds the Gemini session: the client opens a WebSocket to `path` on the harness (same origin, same sign-in) and presents
 * `token` as its first frame, then streams microphone audio and plays the harness's audio frames back. */
export interface LiveGeminiTransport {
  type: "gemini";
  /** Path of the call's WebSocket, e.g. `/api/live/gemini/<sessionId>`. */
  path: string;
  token: string;
  /** PCM16 mono sample rate the client sends. */
  inputRate: 16000;
  /** PCM16 mono sample rate of the audio frames the client plays. */
  outputRate: 24000;
}

/** Frames of a "gemini" call's WebSocket. Audio is base64 PCM16 little-endian. The first client frame must be `hello`. */
export type LiveGeminiClientFrame =
  | { type: "hello"; token: string }
  | { type: "audio"; data: string }
  | { type: "end" };
export type LiveGeminiServerFrame =
  | { type: "ready" }
  | { type: "audio"; data: string }
  | { type: "interrupted" }
  /** What was said, for captions: `user` is the person's speech as Gemini heard it, `model` what the voice says. Pieces of one turn arrive in order. */
  | { type: "transcript"; role: "user" | "model"; text: string }
  /** The voice finished its turn: the current caption is complete. */
  | { type: "turn_complete" }
  /** The bot is working on something Gemini handed it: `start` when it begins, `done` when the result reaches Gemini (or the wait timed out and the result follows later), `cancelled` when the person spoke over the wait. `label` is a short plain-text summary for a "working" chip. */
  | { type: "tool"; state: "start" | "done" | "cancelled"; id: string; label: string }
  | { type: "closed"; reason: string };
