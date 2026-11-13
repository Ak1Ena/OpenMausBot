import { describe, expect, it } from "vitest";
import { DEFAULT_CALL_POLICY, decideIncomingCall, inQuietHours, type CallPolicy } from "./call-policy.ts";

const at = (iso: string) => Date.parse(iso);
const policy = (over: Partial<CallPolicy> = {}): CallPolicy => ({ ...DEFAULT_CALL_POLICY, allowedBotIds: ["chief"], timeZone: "UTC", ...over });
const ask = (p: CallPolicy, now: string, extra: { urgent?: boolean; reason?: string; rang?: Array<{ botId: string; at: number }>; botId?: string } = {}) =>
  decideIncomingCall({ policy: p, request: { botId: extra.botId ?? "chief", reason: extra.reason ?? "Deploy failed", urgent: extra.urgent }, botName: "Chief", rang: extra.rang ?? [], now: at(now) });

describe("incoming call policy", () => {
  it("is off for every bot by default", () => {
    expect(decideIncomingCall({ policy: DEFAULT_CALL_POLICY, request: { botId: "chief", reason: "x" }, botName: "Chief", rang: [], now: at("2026-11-14T12:00:00Z") }).decision).toBe("blocked");
  });

  it("rings an allowed bot in daytime and blocks the others", () => {
    expect(ask(policy(), "2026-11-14T12:00:00Z").decision).toBe("ring");
    expect(ask(policy(), "2026-11-14T12:00:00Z", { botId: "luna" }).decision).toBe("blocked");
  });

  it("needs a reason", () => {
    expect(ask(policy(), "2026-11-14T12:00:00Z", { reason: "  " }).decision).toBe("blocked");
  });

  it("keeps quiet hours across midnight, with the urgent override", () => {
    expect(inQuietHours(policy().quietHours, at("2026-11-14T23:30:00Z"), "UTC")).toBe(true);
    expect(inQuietHours(policy().quietHours, at("2026-11-14T06:59:00Z"), "UTC")).toBe(true);
    expect(inQuietHours(policy().quietHours, at("2026-11-14T07:00:00Z"), "UTC")).toBe(false);
    expect(ask(policy(), "2026-11-14T23:30:00Z").decision).toBe("quiet");
    expect(ask(policy(), "2026-11-14T23:30:00Z", { urgent: true }).decision).toBe("ring");
    const noOverride = policy({ quietHours: { ...DEFAULT_CALL_POLICY.quietHours, urgentOverride: false } });
    expect(ask(noOverride, "2026-11-14T23:30:00Z", { urgent: true }).decision).toBe("quiet");
  });

  it("reads quiet hours in the person's time zone", () => {
    const bangkok = policy({ timeZone: "Asia/Bangkok" });
    expect(ask(bangkok, "2026-11-14T16:30:00Z").decision).toBe("quiet");
    expect(ask(bangkok, "2026-11-14T03:00:00Z").decision).toBe("ring");
  });

  it("limits one bot per hour and all bots per day", () => {
    const rang = [{ botId: "chief", at: at("2026-11-14T11:10:00Z") }, { botId: "chief", at: at("2026-11-14T11:40:00Z") }];
    expect(ask(policy(), "2026-11-14T12:00:00Z", { rang }).decision).toBe("rate-limited");
    expect(ask(policy(), "2026-11-14T12:45:00Z", { rang }).decision).toBe("ring");
    const day = Array.from({ length: 6 }, (_, i) => ({ botId: `b${i}`, at: at(`2026-11-14T0${i + 1}:00:00Z`) }));
    expect(ask(policy(), "2026-11-14T12:00:00Z", { rang: day }).decision).toBe("rate-limited");
    expect(ask(policy(), "2026-11-15T12:00:00Z", { rang: day }).decision).toBe("ring");
  });
});
