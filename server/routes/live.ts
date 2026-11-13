// The provider key is never read or written here; without one a start answers 409 `needsKey`. A phone can never send device-revoked.
import type { IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { LiveFishRelayCommand, LiveFishRelayEvent, LiveGeminiClientFrame, LiveProvider, LiveSettings } from "../../shared/wire.ts";
import { GEMINI_LIVE_MODELS, GEMINI_LIVE_VOICES, type GeminiLiveModel } from "../../shared/live-call-wire.ts";
import type { RequestAuth } from "../request-auth.ts";
import { azureLiveDeployment, azureOpenAiRoot, LiveSessionError, MAX_SDP_BYTES } from "../live-call.ts";
import { LiveCallBusyError, type LiveCallController } from "../live-call-controller.ts";
import { RELAY_POLL_MS } from "../live-fish.ts";
import type { GeminiRelay } from "../live-gemini.ts";
import { isSameOrigin } from "../request-auth.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";
import type { Upgrades } from "./upgrades.ts";

export interface LiveRouteDeps {
  calls: Pick<LiveCallController, "start" | "end" | "current" | "deviceRevoked">;
  resolveTarget(botId: string, threadId: string | undefined): { botId: string; botName: string; threadId: string } | null;
  settings(): LiveSettings;
  saveSettings(patch: { provider?: LiveProvider; geminiModel?: GeminiLiveModel; geminiVoice?: (typeof GEMINI_LIVE_VOICES)[number]; azureEndpoint?: string; azureDeployment?: string; voice?: string; readTypedReplies?: boolean; idleMinutes?: number }): Promise<LiveSettings>;
  /** A running Fish Audio call's relay, only for the token its start answered with. */
  fishRelay(sessionId: string, token: string): { receive(events: LiveFishRelayEvent[], from?: number): void; poll(waitMs: number): Promise<{ commands: LiveFishRelayCommand[]; closed: boolean }> } | null;
  /** A running Gemini call's relay, only for the token its start answered with. */
  geminiRelay(sessionId: string, token: string): GeminiRelay | null;
  /** Where the call's audio WebSocket is accepted; the key stays here, only audio and the call's token cross it. */
  upgrades: Pick<Upgrades, "route" | "pending">;
  /** Whether the sign-in a socket was opened with still stands. */
  live(auth: RequestAuth): boolean;
}

const GEMINI_SOCKET = /^\/api\/live\/gemini\/([\w-]{1,120})$/;
const GEMINI_HELLO_MS = 10_000;
const GEMINI_MAX_FRAME_BYTES = 256 * 1024;
const GEMINI_RECHECK_MS = 5_000;
const geminiFrame = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), token: z.string().min(1).max(200) }).strict(),
  z.object({ type: z.literal("audio"), data: z.string().min(1).max(200_000).regex(/^[A-Za-z0-9+/]+={0,2}$/) }).strict(),
  z.object({ type: z.literal("end") }).strict(),
]);

const id = z.string().regex(/^[\w-]{1,120}$/);
const sessionBody = z.object({
  botId: id,
  threadId: id.optional(),
  // Not trimmed: the SDP offer goes to OpenAI byte for byte. Absent on a Fish Audio call, which has no offer.
  sdp: z.string().min(1).refine((sdp) => Buffer.byteLength(sdp) <= MAX_SDP_BYTES).optional(),
  client: z.enum(["desktop", "web", "ios", "android"]),
}).strict();
const endBody = z.object({ callId: z.string().min(1).max(120) }).strict();
const relayMs = z.number().finite().min(0).max(86_400_000);
const relayEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("connected") }).strict(),
  z.object({ type: z.literal("heard"), text: z.string().min(1).max(2_000), startMs: relayMs, endMs: relayMs }).strict(),
  z.object({ type: z.literal("spoke"), startMs: relayMs, endMs: relayMs }).strict(),
  z.object({ type: z.literal("delegate"), id: z.string().regex(/^[\w.:-]{1,120}$/), atMs: relayMs }).strict(),
  z.object({ type: z.literal("ended"), reason: z.string().regex(/^[a-z_]{0,40}$/) }).strict(),
  z.object({ type: z.literal("error"), code: z.string().regex(/^[\w.-]{1,40}$/) }).strict(),
]);
const relayBody = z.object({
  sessionId: z.string().min(1).max(200),
  token: z.string().min(1).max(200),
  events: z.array(relayEvent).max(20).optional(),
  from: z.number().int().min(0).max(1_000_000).optional(),
  wait: z.boolean().optional(),
}).strict();
// Strict, so `key` is refused rather than ignored: the key is saved only through the credential store or PUT /api/config.
const settingsBody = z.object({
  provider: z.enum(["openai", "azure", "fish", "gemini"]).optional(),
  geminiModel: z.enum(GEMINI_LIVE_MODELS).optional(),
  geminiVoice: z.enum(GEMINI_LIVE_VOICES).optional(),
  // "" clears the field. Anything else must be an https Azure OpenAI host, since the key is sent there.
  azureEndpoint: z.string().trim().max(300).refine((url) => url === "" || azureOpenAiRoot(url) !== null).optional(),
  azureDeployment: z.string().trim().max(64).refine((name) => name === "" || azureLiveDeployment(name) === name).optional(),
  voice: z.string().trim().max(40).regex(/^[a-z]*$/).optional(),
  readTypedReplies: z.boolean().optional(),
  idleMinutes: z.number().int().min(1).max(60).optional(),
}).strict();

const DEVICE_ID = /^[\w-]{1,128}$/;

/** The companion sends its own id for the phone that authenticated, never one the phone chose. */
function companionDevice(req: IncomingMessage): string | undefined {
  if (req.headers["x-openmausbot-companion"] !== "1") return undefined;
  const device = req.headers["x-openmausbot-companion-device"];
  return typeof device === "string" && DEVICE_ID.test(device) ? device : undefined;
}

async function bodyOf(req: IncomingMessage, readBody: RouteContext["readBody"]): Promise<unknown> {
  try {
    return await readBody(req);
  } catch {
    return undefined;
  }
}

export function createLiveRoutes(deps: LiveRouteDeps): RouteHandler {
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: GEMINI_MAX_FRAME_BYTES });
  deps.upgrades.route((path) => GEMINI_SOCKET.test(path));
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (!path.startsWith("/api/live/")) return PASS;

    const geminiSession = GEMINI_SOCKET.exec(path)?.[1];
    if (geminiSession) {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      const pending = deps.upgrades.pending(req);
      if (!pending) return json(res, 426, { error: "WebSocket upgrade required" });
      if (!isSameOrigin(req)) return json(res, 403, { error: "forbidden: cross-origin request" });
      if (!deps.live(auth)) return json(res, 401, { error: "Sign-in expired" });
      if (pending.socket.destroyed) return;
      pending.release();
      sockets.handleUpgrade(req, pending.socket, pending.head, (ws) => {
        let session: ReturnType<GeminiRelay["attachClient"]> | null = null;
        const hello = setTimeout(() => ws.close(4401, "hello expected"), GEMINI_HELLO_MS);
        hello.unref();
        const recheck = setInterval(() => { if (!deps.live(auth)) ws.close(4401, "sign-in expired"); }, GEMINI_RECHECK_MS);
        recheck.unref();
        ws.on("error", () => ws.terminate());
        ws.on("message", (data, isBinary) => {
          let frame: LiveGeminiClientFrame | undefined;
          try {
            const parsed = geminiFrame.safeParse(isBinary ? undefined : JSON.parse(data.toString()));
            frame = parsed.success ? parsed.data : undefined;
          } catch { /* not JSON */ }
          if (!frame) return ws.close(4400, "bad frame");
          if (!session) {
            if (frame.type !== "hello") return ws.close(4400, "hello expected");
            clearTimeout(hello);
            const relay = deps.geminiRelay(geminiSession, frame.token);
            if (!relay) return ws.close(4404, "that call is not running");
            session = relay.attachClient({
              send: (out) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(out)); },
              close: () => ws.close(1000, "replaced"),
            });
            return;
          }
          if (frame.type !== "hello") session.frame(frame);
        });
        ws.once("close", () => {
          clearTimeout(hello);
          clearInterval(recheck);
          session?.left();
        });
      });
      res.detachSocket(pending.socket);
      return;
    }

    if (method === "POST" && path === "/api/live/session") {
      const parsed = sessionBody.safeParse(await bodyOf(req, readBody));
      if (!parsed.success) return json(res, 400, { error: "The call request was not valid." });
      const target = deps.resolveTarget(parsed.data.botId, parsed.data.threadId);
      if (!target) return json(res, 404, { error: "That bot or chat does not exist." });
      try {
        const device = companionDevice(req);
        const started = await deps.calls.start({ auth, ...(device ? { device } : {}), ...target, client: parsed.data.client, ...(parsed.data.sdp ? { sdp: parsed.data.sdp } : {}) });
        return json(res, 201, { call: started.call, transport: started.fish ?? started.gemini ?? { type: "webrtc", sdp: started.sdp } });
      } catch (error) {
        if (error instanceof LiveCallBusyError) return json(res, 409, { error: error.message, activeCall: error.call });
        if (error instanceof LiveSessionError) {
          return json(res, error.status, error.status === 409 ? { error: error.message, needsKey: true } : { error: error.message });
        }
        throw error;
      }
    }

    if (method === "POST" && path === "/api/live/call/end") {
      const parsed = endBody.safeParse(await bodyOf(req, readBody));
      if (!parsed.success) return json(res, 400, { error: "The request was not valid." });
      const call = await deps.calls.end(parsed.data.callId);
      return call ? json(res, 200, { call }) : json(res, 404, { error: "That call is not running." });
    }

    if (method === "GET" && path === "/api/live/call") return json(res, 200, { call: deps.calls.current() });

    if (method === "POST" && path === "/api/live/relay") {
      const parsed = relayBody.safeParse(await bodyOf(req, readBody));
      if (!parsed.success) return json(res, 400, { error: "The call update was not valid." });
      const relay = deps.fishRelay(parsed.data.sessionId, parsed.data.token);
      if (!relay) return json(res, 404, { error: "That call is not running." });
      if (parsed.data.events?.length) relay.receive(parsed.data.events, parsed.data.from);
      return json(res, 200, await relay.poll(parsed.data.wait && !parsed.data.events?.length ? RELAY_POLL_MS : 0));
    }

    if (method === "POST" && path === "/api/live/device-revoked") {
      if (req.headers["x-openmausbot-companion"] !== "1") return json(res, 403, { error: "Only the phone companion can report an unpaired phone." });
      const device = companionDevice(req);
      if (!device) return json(res, 400, { error: "The unpaired phone was not named." });
      return json(res, 200, { call: deps.calls.deviceRevoked(device) });
    }

    if (method === "PATCH" && path === "/api/live/settings") {
      const parsed = settingsBody.safeParse(await bodyOf(req, readBody));
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path[0];
        if (field === "azureEndpoint") return json(res, 400, { error: "The Azure endpoint must be the https address of an Azure OpenAI resource, like https://my-resource.openai.azure.com." });
        if (field === "azureDeployment") return json(res, 400, { error: "The Azure deployment name may use letters, digits, '-', '_' and '.', up to 64 characters." });
        return json(res, 400, { error: "Those Live settings are not valid." });
      }
      if (!Object.keys(parsed.data).length) return json(res, 400, { error: "nothing to save" });
      return json(res, 200, { live: await deps.saveSettings(parsed.data) });
    }

    return PASS;
  };
}
