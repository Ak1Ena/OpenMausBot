import { randomUUID } from "node:crypto";
import { productName } from "./brand.ts";
import type { LiveCallDeps } from "./live-call-controller.ts";
import { openLiveSocket } from "./live-call-controller.ts";
import { createLiveSession, liveAttachUrl, type LiveBot, type LiveEndpoint, type LiveHistoryMessage } from "./live-call.ts";
import { fishLiveCallRefusal, geminiLiveCallRefusal } from "./live-access.ts";
import { createGeminiUpstream, GeminiRelays, type GeminiConnect } from "./live-gemini.ts";
import { DEFAULT_GEMINI_LIVE_VOICE } from "../shared/live-call-wire.ts";
import type { LiveConfig } from "./live-config.ts";
import { createFishLiveSession, endFishLiveSession, fishKeyPrint, FishRelays, setUpFishAgent } from "./live-fish.ts";
import type { LiveRouteDeps } from "./routes/live.ts";

export interface LiveSessionWiringInput {
  bot(botId: string): LiveBot;
  history(threadId: string): LiveHistoryMessage[];
  cloudHome: boolean;
  othersOnLoopback(): boolean;
  /** Saves the Fish Audio agent the harness set up, with the account it belongs to. */
  saveFishAgent(agent: Required<Pick<LiveConfig, "fishAgentId" | "fishAgentFor">>): void;
  /** The name a person reads, which names the Fish agent on their account; the brand's own by default. */
  productName?(): string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  /** Opens the Gemini socket; tests pass a fake. */
  geminiConnect?: GeminiConnect;
}

/** How a Live call's session starts and is followed, per provider: GPT-Live's WebRTC session and sideband on OpenAI or
 * Azure, or a Fish Audio agent session followed through its client's relay. */
export function liveSessionWiring(input: LiveSessionWiringInput): {
  calls: Pick<LiveCallDeps, "fishRefusal" | "geminiRefusal" | "createSession" | "openSocket" | "attachUrl">;
  fishRelay: LiveRouteDeps["fishRelay"];
  geminiRelay: LiveRouteDeps["geminiRelay"];
} {
  const relays = new FishRelays();
  const geminiRelays = new GeminiRelays();
  const env = input.env ?? process.env;
  const fetchImpl = input.fetchImpl ?? fetch;

  const setUpAgent = async (key: string, endpoint: LiveEndpoint): Promise<LiveEndpoint> => {
    const fishAgentId = await setUpFishAgent(key, endpoint, (input.productName ?? productName)(), fetchImpl);
    input.saveFishAgent({ fishAgentId, fishAgentFor: fishKeyPrint(key) });
    return { ...endpoint, model: fishAgentId };
  };

  const startFish = async (key: string, endpoint: LiveEndpoint, botId: string, threadId: string) => {
    const session = { key, bot: input.bot(botId), history: input.history(threadId), cloudHome: input.cloudHome, fetchImpl };
    let agent = endpoint.model ? endpoint : await setUpAgent(key, endpoint);
    try {
      return { agent, token: await createFishLiveSession({ ...session, endpoint: agent }) };
    } catch (error) {
      // An agent removed on Fish Audio is set up again, unless the operator chose it.
      const gone = (error as { fishStatus?: number }).fishStatus === 404 && endpoint.model !== "" && !env.OMB_FISH_LIVE_AGENT_ID?.trim();
      if (!gone) throw error;
      agent = await setUpAgent(key, endpoint);
      return { agent, token: await createFishLiveSession({ ...session, endpoint: agent }) };
    }
  };

  return {
    fishRelay: (sessionId, token) => relays.find(sessionId, token),
    geminiRelay: (sessionId, token) => {
      const relay = geminiRelays.find(sessionId);
      return relay?.holds(token) ? relay : null;
    },
    calls: {
      fishRefusal: (auth) => fishLiveCallRefusal(auth, { othersOnLoopback: input.othersOnLoopback() }),
      geminiRefusal: (auth) => geminiLiveCallRefusal(auth, { othersOnLoopback: input.othersOnLoopback() }),
      createSession: async ({ key, endpoint, sdp, botId, threadId, voice }) => {
        if (endpoint.provider === "gemini") {
          const session = { key, endpoint, voice: voice || DEFAULT_GEMINI_LIVE_VOICE, bot: input.bot(botId), history: input.history(threadId), cloudHome: input.cloudHome, ...(input.geminiConnect ? { connect: input.geminiConnect } : {}) };
          const upstream = await createGeminiUpstream(session);
          const sessionId = `gemini_${randomUUID()}`;
          const { token } = geminiRelays.open(sessionId, upstream, (resumeHandle) => createGeminiUpstream({ ...session, resumeHandle }));
          return { sessionId, gemini: { type: "gemini", path: `/api/live/gemini/${sessionId}`, token, inputRate: 16000, outputRate: 24000 } };
        }
        if (endpoint.provider !== "fish") {
          return createLiveSession({ key, endpoint, sdp, voice, bot: input.bot(botId), history: input.history(threadId), cloudHome: input.cloudHome });
        }
        const { agent, token: session } = await startFish(key, endpoint, botId, threadId);
        const { token } = relays.open(session.session_id, () => endFishLiveSession(session.session_id, key, agent, fetchImpl));
        return { sessionId: session.session_id, fish: { type: "fish", session, relayToken: token } };
      },
      openSocket: (url, key, endpoint) => endpoint.provider === "gemini" ? geminiRelays.socket(url) : endpoint.provider === "fish" ? relays.socket(url) : openLiveSocket(url, key, endpoint),
      attachUrl: (sessionId, endpoint) => endpoint.provider === "fish" || endpoint.provider === "gemini" ? sessionId : liveAttachUrl(sessionId, endpoint),
    },
  };
}
