import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_COPY } from "../shared/live-approval.ts";
import { DEFAULT_GEMINI_LIVE_MODEL } from "../shared/live-call-wire.ts";
import type { LiveGeminiServerFrame } from "../shared/live-call-wire.ts";
import { GeminiRelay, geminiInstructions, geminiSetup, geminiSoulSummary, type GeminiUpstream } from "./live-gemini.ts";

function fakeUpstream() {
  const sent: Array<Record<string, any>> = [];
  const upstream: GeminiUpstream = { onMessage: null, onClose: null, send: (m) => { sent.push(m); }, close: vi.fn() };
  return { upstream, sent, say: (m: Record<string, unknown>) => upstream.onMessage?.(m) };
}

function setup(extra: Partial<ConstructorParameters<typeof GeminiRelay>[0]> = {}) {
  const up = fakeUpstream();
  const events: Array<Record<string, any>> = [];
  const frames: LiveGeminiServerFrame[] = [];
  const relay = new GeminiRelay({ sessionId: "s", token: "t", upstream: up.upstream, forget: () => {}, answerSettleMs: 10, ...extra });
  relay.onmessage = (e) => events.push(JSON.parse(String(e.data)));
  relay.open();
  relay.attachClient({ send: (f) => frames.push(f), close: () => {} });
  const append = (kind: string, content: string, delegation_id: string | null) => relay.send(JSON.stringify({ type: `session.${kind}.append`, delegation_id, content }));
  const call = (id: string, args: Record<string, unknown>) => up.say({ toolCall: { functionCalls: [{ id, name: "delegate", args }] } });
  const responses = () => up.sent.filter((m) => m.toolResponse).flatMap((m) => m.toolResponse.functionResponses);
  return { ...up, relay, events, frames, append, call, responses };
}

describe("Gemini delegate", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("holds the tool response until the bot's reply, then returns it as the result", async () => {
    const t = setup();
    t.call("c1", { instruction: "List today's calendar and open tasks for the user." });
    expect(t.events.find((e) => e.type === "session.delegation.created")?.delegation).toEqual({ id: "c1", target: "client", instruction: "List today's calendar and open tasks for the user." });
    expect(t.responses()).toEqual([]);
    t.append("thinking", LIVE_COPY.working, "c1");
    t.append("commentary", "You have two meetings.", "c1");
    t.append("commentary", "Then the review is due.", "c1");
    await vi.advanceTimersByTimeAsync(50);
    expect(t.responses()).toEqual([{ id: "c1", name: "delegate", response: { result: "You have two meetings.\nThen the review is due." } }]);
    expect(t.sent.some((m) => m.realtimeInput?.text)).toBe(false);
    expect(t.frames.filter((f) => f.type === "tool").map((f) => (f as { state: string }).state)).toEqual(["start", "done"]);
  });

  it("trims a long result", async () => {
    const t = setup();
    t.call("c1", { instruction: "x" });
    t.append("commentary", "a".repeat(20_000), "c1");
    await vi.advanceTimersByTimeAsync(50);
    expect(t.responses()[0].response.result.length).toBeLessThan(8_100);
    expect(t.responses()[0].response.result).toContain("(trimmed)");
  });

  it("answers still_working after the timeout, and the late result then arrives as text", async () => {
    const t = setup({ delegateTimeoutMs: 1000 });
    t.call("c1", { instruction: "slow job" });
    await vi.advanceTimersByTimeAsync(1100);
    expect(t.responses()[0].response.status).toBe("still_working");
    t.append("commentary", "Done, it passed.", "c1");
    expect(t.sent.at(-1)?.realtimeInput.text).toContain("Done, it passed.");
  });

  it("drops the wait on barge-in: no response, later result goes out as text", async () => {
    const t = setup();
    t.call("c1", { instruction: "job" });
    t.say({ toolCallCancellation: { ids: ["c1"] } });
    expect(t.frames.some((f) => f.type === "tool" && f.state === "cancelled")).toBe(true);
    t.append("commentary", "Result.", "c1");
    await vi.advanceTimersByTimeAsync(50);
    expect(t.responses()).toEqual([]);
    expect(t.sent.at(-1)?.realtimeInput.text).toContain("Result.");
  });

  it("rejects an empty instruction and unknown tools", () => {
    const t = setup();
    t.call("c1", {});
    t.say({ toolCall: { functionCalls: [{ id: "c2", name: "other", args: {} }] } });
    expect(t.responses().map((r) => Object.keys(r.response))).toEqual([["error"], ["error"]]);
    expect(t.events.some((e) => e.type === "session.delegation.created")).toBe(false);
  });

  it("holds back status notes while a call is waiting", () => {
    const t = setup();
    t.call("c1", { instruction: "job" });
    t.append("thinking", "Status note", null);
    expect(t.sent.some((m) => m.realtimeInput?.text)).toBe(false);
  });

  it("sends captions and turn_complete to the client", () => {
    const t = setup();
    t.say({ serverContent: { inputTranscription: { text: "hi" }, outputTranscription: { text: "hello" }, turnComplete: true } });
    expect(t.frames).toEqual(expect.arrayContaining([{ type: "transcript", role: "user", text: "hi" }, { type: "transcript", role: "model", text: "hello" }, { type: "turn_complete" }]));
  });
});

describe("Gemini reconnect", () => {
  it("resumes with the latest handle on goAway and keeps using the new socket", async () => {
    const first = fakeUpstream();
    const second = fakeUpstream();
    const reconnect = vi.fn(async () => second.upstream);
    const relay = new GeminiRelay({ sessionId: "s", token: "t", upstream: first.upstream, forget: () => {}, reconnect });
    relay.open();
    first.say({ sessionResumptionUpdate: { newHandle: "h1", resumable: true } });
    first.say({ sessionResumptionUpdate: { newHandle: "h2", resumable: true } });
    first.say({ goAway: { timeLeft: "10s" } });
    await new Promise((r) => setTimeout(r, 20));
    expect(reconnect).toHaveBeenCalledWith("h2");
    expect(first.upstream.close).toHaveBeenCalled();
    relay.attachClient({ send: () => {}, close: () => {} }).frame({ type: "audio", data: "AAAA" });
    expect(second.sent[0].realtimeInput.audio.data).toBe("AAAA");
  });

  it("ends the call if a dropped socket cannot be resumed", async () => {
    const first = fakeUpstream();
    const relay = new GeminiRelay({ sessionId: "s", token: "t", upstream: first.upstream, forget: () => {}, reconnect: async () => { throw new Error("no"); } });
    const events: string[] = [];
    relay.onmessage = (e) => events.push(JSON.parse(String(e.data)).type);
    relay.open();
    first.say({ sessionResumptionUpdate: { newHandle: "h", resumable: true } });
    first.upstream.onClose?.("1006");
    await new Promise((r) => setTimeout(r, 2500));
    expect(events).toContain("session.closed");
  }, 10_000);
});

describe("Gemini setup and prompt", () => {
  const endpoint = { provider: "gemini" as const, apiBase: "wss://x", model: DEFAULT_GEMINI_LIVE_MODEL };
  it("declares `instruction` and the Rinne-style session config", () => {
    const { setup: s } = geminiSetup({ endpoint, voice: "Kore", instructions: "i" });
    const decl = s.tools[0].functionDeclarations[0];
    expect(Object.keys(decl.parameters.properties)).toEqual(["instruction"]);
    expect(decl.parameters.required).toEqual(["instruction"]);
    expect(s.realtimeInputConfig).toEqual({ automaticActivityDetection: {} });
    expect(s.contextWindowCompression).toEqual({ slidingWindow: {} });
    expect(s.sessionResumption).toEqual({});
    expect(geminiSetup({ endpoint, voice: "Kore", instructions: "i", resumeHandle: "h" }).setup.sessionResumption).toEqual({ handle: "h" });
  });

  it("builds the persona from name, title, description and SOUL, and lets Gemini handle small talk", () => {
    const text = geminiInstructions({ name: "Noah", title: "Backend", description: "Writes code.", soul: "# Rules\n- Talk like a human teammate.\n- Short." }, [{ role: "user", text: "ship it" }, { role: "assistant", text: "Shipped." }]);
    expect(text).toContain("You are Noah, Backend");
    expect(text).toContain("Talk like a human teammate. Short.");
    expect(text).toContain("User: ship it");
    expect(text).toContain("You: Shipped.");
    expect(text).toMatch(/small talk/);
    expect(text).not.toMatch(/Never answer a question about facts/);
  });

  it("summarises a long SOUL", () => {
    expect(geminiSoulSummary("word ".repeat(1000)).length).toBeLessThanOrEqual(1_201);
    expect(geminiSoulSummary(undefined)).toBe("");
  });
});
