// Bot-initiated calls: a bot asks to ring the person. Off for every bot until the person allows it (shared/call-policy.ts holds
// the rules). This keeps the ringing calls and the ring log in memory; answering hands the client the chat to start a normal call in.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  CALL_REASON_MAX, DEFAULT_CALL_POLICY, INCOMING_CALL_RING_MS, decideIncomingCall,
  type CallPolicy, type IncomingCall, type IncomingCallRequest, type IncomingCallVerdict, type RingRecord,
} from "../shared/call-policy.ts";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** `botCalls` in config.json. Every field optional, so an old or partial file still reads. */
export const callPolicySchema = z.object({
  allowedBotIds: z.array(z.string().regex(/^[\w-]{1,120}$/)).max(200).optional(),
  quietHours: z.object({ enabled: z.boolean(), from: hhmm, to: hhmm, urgentOverride: z.boolean() }).strict().optional(),
  maxPerBotPerHour: z.number().int().min(0).max(60).optional(),
  maxPerDay: z.number().int().min(0).max(500).optional(),
  timeZone: z.string().max(64).refine((zone) => { try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; } }).optional(),
}).strict();

export function callPolicyFrom(stored: z.infer<typeof callPolicySchema> | undefined): CallPolicy {
  return { ...DEFAULT_CALL_POLICY, ...stored, quietHours: stored?.quietHours ?? DEFAULT_CALL_POLICY.quietHours, allowedBotIds: stored?.allowedBotIds ?? [] };
}

export const incomingRequestSchema = z.object({
  botId: z.string().regex(/^[\w-]{1,120}$/),
  reason: z.string().trim().max(CALL_REASON_MAX),
  urgent: z.boolean().optional(),
  threadId: z.string().regex(/^[\w-]{1,120}$/).optional(),
}).strict();

export type IncomingOutcome = { verdict: IncomingCallVerdict; call: IncomingCall | null };

export interface IncomingCallsDeps {
  policy(): CallPolicy;
  /** Null for an unknown bot, or a thread that is not the bot's. */
  target(botId: string, threadId: string | undefined): { botName: string; threadId: string } | null;
  /** A ring, or the end of one. */
  broadcast(call: IncomingCall): void;
  now?: () => number;
}

export class IncomingCalls {
  private readonly calls = new Map<string, IncomingCall>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly rang: RingRecord[] = [];
  private readonly deps: IncomingCallsDeps;

  constructor(deps: IncomingCallsDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  request(request: IncomingCallRequest): IncomingOutcome {
    const target = this.deps.target(request.botId, request.threadId);
    if (!target) return { verdict: { decision: "blocked", reason: "That bot or chat does not exist." }, call: null };
    const now = this.now();
    this.rang.splice(0, this.rang.length, ...this.rang.filter((r) => r.at > now - 86_400_000));
    const verdict = decideIncomingCall({ policy: this.deps.policy(), request, botName: target.botName, rang: this.rang, now });
    if (verdict.decision !== "ring") return { verdict, call: null };
    // One ringing call per bot: a second request while it rings is the same call.
    const existing = [...this.calls.values()].find((c) => c.botId === request.botId && c.status === "ringing");
    if (existing) return { verdict: { decision: "ring", reason: "Already ringing." }, call: existing };
    const call: IncomingCall = {
      id: `call_${randomUUID()}`, botId: request.botId, threadId: target.threadId, reason: request.reason.trim(),
      urgent: request.urgent === true, at: now, expiresAt: now + INCOMING_CALL_RING_MS, status: "ringing",
    };
    this.calls.set(call.id, call);
    this.rang.push({ botId: call.botId, at: now });
    const timer = setTimeout(() => this.settle(call.id, "missed"), INCOMING_CALL_RING_MS);
    timer.unref();
    this.timers.set(call.id, timer);
    this.deps.broadcast({ ...call });
    return { verdict, call };
  }

  ringing(): IncomingCall[] {
    return [...this.calls.values()].filter((c) => c.status === "ringing").map((c) => ({ ...c }));
  }

  get(id: string): IncomingCall | null {
    const call = this.calls.get(id);
    return call ? { ...call } : null;
  }

  /** The person picked up, said no, or the bot hung up. Only a ringing call changes; null otherwise. */
  settle(id: string, status: "answered" | "declined" | "missed" | "cancelled"): IncomingCall | null {
    const call = this.calls.get(id);
    if (!call || call.status !== "ringing") return null;
    call.status = status;
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.deps.broadcast({ ...call });
    // Settled calls are kept briefly so a late tap still gets an answer, then dropped.
    const drop = setTimeout(() => this.calls.delete(id), 60_000);
    drop.unref();
    return { ...call };
  }

  close(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
