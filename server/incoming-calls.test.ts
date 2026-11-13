import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CALL_POLICY, type CallPolicy, type IncomingCall } from "../shared/call-policy.ts";
import { callPolicyFrom, IncomingCalls } from "./incoming-calls.ts";

const noon = Date.parse("2026-11-14T12:00:00Z");
function setup(policy: Partial<CallPolicy> = {}) {
  const sent: IncomingCall[] = [];
  let now = noon;
  const calls = new IncomingCalls({
    policy: () => ({ ...DEFAULT_CALL_POLICY, timeZone: "UTC", ...policy }),
    target: (botId, threadId) => botId === "chief" ? { botName: "Chief", threadId: threadId ?? "t1" } : null,
    broadcast: (call) => sent.push(call),
    now: () => now,
  });
  return { calls, sent, advance: (ms: number) => { now += ms; } };
}

afterEach(() => vi.useRealTimers());

describe("incoming calls", () => {
  it("is off by default", () => {
    const { calls, sent } = setup();
    expect(calls.request({ botId: "chief", reason: "Deploy failed" }).verdict.decision).toBe("blocked");
    expect(sent).toEqual([]);
    expect(callPolicyFrom(undefined).allowedBotIds).toEqual([]);
  });

  it("rings an allowed bot once, and answering settles it", () => {
    const { calls, sent } = setup({ allowedBotIds: ["chief"] });
    const first = calls.request({ botId: "chief", reason: "Deploy failed" });
    expect(first.call?.status).toBe("ringing");
    expect(calls.request({ botId: "chief", reason: "again" }).call?.id).toBe(first.call?.id);
    expect(sent).toHaveLength(1);
    expect(calls.settle(first.call!.id, "answered")?.status).toBe("answered");
    expect(calls.settle(first.call!.id, "declined")).toBeNull();
    expect(sent.map((c) => c.status)).toEqual(["ringing", "answered"]);
  });

  it("misses an unanswered call", () => {
    vi.useFakeTimers();
    const { calls, sent } = setup({ allowedBotIds: ["chief"] });
    calls.request({ botId: "chief", reason: "Hello" });
    vi.advanceTimersByTime(46_000);
    expect(sent.at(-1)?.status).toBe("missed");
    expect(calls.ringing()).toEqual([]);
  });

  it("rate-limits a bot and refuses an unknown one", () => {
    const { calls } = setup({ allowedBotIds: ["chief"], maxPerBotPerHour: 1 });
    const first = calls.request({ botId: "chief", reason: "one" });
    calls.settle(first.call!.id, "declined");
    expect(calls.request({ botId: "chief", reason: "two" }).verdict.decision).toBe("rate-limited");
    expect(calls.request({ botId: "nobody", reason: "x" }).verdict.decision).toBe("blocked");
  });
});
