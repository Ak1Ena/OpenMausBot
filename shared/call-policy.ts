/** Bot-initiated calls: which bots may ring the person, when, and how often, and the ringing call itself. Pure, so the
 * server and every client read one set of rules. Calls from bots are off for every bot until the person turns them on. */

export const CALL_REASON_MAX = 200;
export const INCOMING_CALL_RING_MS = 45_000;

export interface QuietHours {
  enabled: boolean;
  /** Local time, "HH:MM". The window may cross midnight. */
  from: string;
  to: string;
  /** An urgent call from an allowed bot still rings inside the window. */
  urgentOverride: boolean;
}

/** `botCalls` in config.json. */
export interface CallPolicy {
  /** Ids of the bots that may call. Empty: no bot may. */
  allowedBotIds: string[];
  quietHours: QuietHours;
  /** One bot may ring this many times in an hour. */
  maxPerBotPerHour: number;
  /** All bots together may ring this many times in a day. */
  maxPerDay: number;
  /** IANA zone the quiet hours and the day are read in; absent: the server's own. */
  timeZone?: string;
}

export const DEFAULT_CALL_POLICY: CallPolicy = {
  allowedBotIds: [],
  quietHours: { enabled: true, from: "22:00", to: "07:00", urgentOverride: true },
  maxPerBotPerHour: 2,
  maxPerDay: 6,
};

/** What a bot sends to ring the person. */
export interface IncomingCallRequest {
  botId: string;
  /** One line the person sees while it rings. */
  reason: string;
  urgent?: boolean;
  /** The chat the call is about; absent: the bot's own. */
  threadId?: string;
}

/** `ring`: the call rings now. The rest never ring: `quiet` is inside quiet hours and not urgent, `blocked` is a bot the
 * person has not allowed (or an empty reason), `rate-limited` is a bot or a day over its limit. */
export type IncomingCallDecision = "ring" | "quiet" | "blocked" | "rate-limited";

export interface IncomingCallVerdict {
  decision: IncomingCallDecision;
  /** A sentence fit for the bot and the log. */
  reason: string;
}

export type IncomingCallStatus = "ringing" | "answered" | "declined" | "missed" | "cancelled";

/** A ringing call as clients see it, in the `call.incoming` frame and GET /api/calls/incoming. */
export interface IncomingCall {
  id: string;
  botId: string;
  threadId: string;
  reason: string;
  urgent: boolean;
  /** epoch ms */
  at: number;
  /** epoch ms after which an unanswered call is missed */
  expiresAt: number;
  status: IncomingCallStatus;
}

/** When a call rang, for the rate limits. */
export interface RingRecord {
  botId: string;
  at: number;
}

function minutes(hhmm: string): number {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function zoned(at: number, timeZone: string | undefined): { minuteOfDay: number; day: string } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "0";
  return { minuteOfDay: Number(part("hour")) * 60 + Number(part("minute")), day: `${part("year")}-${part("month")}-${part("day")}` };
}

export function inQuietHours(quiet: QuietHours, at: number, timeZone?: string): boolean {
  if (!quiet.enabled) return false;
  const now = zoned(at, timeZone).minuteOfDay;
  const from = minutes(quiet.from);
  const to = minutes(quiet.to);
  if (from === to) return false;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

export function decideIncomingCall(input: { policy: CallPolicy; request: IncomingCallRequest; botName: string; rang: readonly RingRecord[]; now: number }): IncomingCallVerdict {
  const { policy, request, botName, rang, now } = input;
  if (!request.reason.trim()) return { decision: "blocked", reason: "A call needs a one-line reason." };
  if (!policy.allowedBotIds.includes(request.botId)) return { decision: "blocked", reason: `${botName} is not allowed to call.` };
  const lastHour = rang.filter((r) => r.botId === request.botId && r.at > now - 3_600_000 && r.at <= now).length;
  if (lastHour >= policy.maxPerBotPerHour) return { decision: "rate-limited", reason: `${botName} already called ${lastHour} times in the last hour.` };
  const today = zoned(now, policy.timeZone).day;
  if (rang.filter((r) => r.at <= now && zoned(r.at, policy.timeZone).day === today).length >= policy.maxPerDay) return { decision: "rate-limited", reason: "The daily limit of calls from bots is reached." };
  if (inQuietHours(policy.quietHours, now, policy.timeZone) && !(request.urgent && policy.quietHours.urgentOverride)) {
    return { decision: "quiet", reason: "It is quiet hours and the call is not urgent." };
  }
  return { decision: "ring", reason: "OK" };
}
