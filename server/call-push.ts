// Web Push for bot-initiated calls, so a ring reaches a phone whose app is closed. The VAPID keypair is made on first use and
// kept with the subscriptions in the data dir (0600). Push is best effort: a failure never breaks the ring.
import { chmodSync, copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import webpush from "web-push";
import { z } from "zod";
import type { IncomingCall } from "../shared/call-policy.ts";
import { writeFileAtomic } from "./atomic.ts";

const RING_TTL_SECONDS = 60;
const MAX_SUBSCRIPTIONS = 50;
const SEND_TIMEOUT_MS = 10_000;

/** Browsers' push services only. The endpoint comes from the client, so anything else would make the server fetch a URL of the client's choosing. */
export function isPushHost(endpoint: string): boolean {
  let host: string;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false;
    host = url.hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === "fcm.googleapis.com" || host === "web.push.apple.com" || host.endsWith(".push.apple.com")
    || host.endsWith(".push.services.mozilla.com") || host.endsWith(".notify.windows.com");
}

const b64url = z.string().regex(/^[\w-]{8,512}$/);
export const pushSubscriptionSchema = z.object({
  endpoint: z.url().max(2048).refine(isPushHost, "endpoint must be a known push service"),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: b64url, auth: b64url }).strict(),
}).strict();
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

const vapidSchema = z.object({ publicKey: z.string().min(1), privateKey: z.string().min(1), subject: z.string().min(1) }).strict();
const storeSchema = z.object({ subscriptions: z.array(pushSubscriptionSchema.extend({ addedAt: z.number() })).max(MAX_SUBSCRIPTIONS) }).strict();
type StoredSubscription = z.infer<typeof storeSchema>["subscriptions"][number];

/** What the service worker receives as `event.data.json()`. */
export interface CallPushPayload {
  type: "call.incoming" | "call.test";
  callId: string;
  botId: string;
  botName: string;
  reason: string;
  urgent: boolean;
  /** Relative to the app origin: opens the ring screen. */
  url: string;
  expiresAt: number;
}

export type PushSender = (
  subscription: PushSubscriptionInput,
  body: string,
  options: { TTL: number; timeout: number; urgency: "high"; topic?: string; vapidDetails: { subject: string; publicKey: string; privateKey: string } },
) => Promise<unknown>;

export interface CallPushOptions {
  dir: string;
  send?: PushSender;
  subject?: string;
  log?: (message: string) => void;
}

export class CallPush {
  private readonly vapidPath: string;
  private readonly subsPath: string;
  private readonly send: PushSender;
  private readonly subject: string;
  private readonly log: (message: string) => void;
  private vapid: z.infer<typeof vapidSchema> | null = null;

  constructor(options: CallPushOptions) {
    this.vapidPath = join(options.dir, "call-push-vapid.json");
    this.subsPath = join(options.dir, "call-push-subscriptions.json");
    this.send = options.send ?? ((sub, body, opts) => webpush.sendNotification(sub, body, opts));
    this.subject = options.subject ?? "https://github.com/Ak1Ena/OpenMausBot";
    this.log = options.log ?? (() => {});
  }

  private keys(): z.infer<typeof vapidSchema> {
    if (this.vapid) return this.vapid;
    if (existsSync(this.vapidPath)) {
      let problem = "it does not match the expected shape";
      try {
        const parsed = vapidSchema.safeParse(JSON.parse(readFileSync(this.vapidPath, "utf8")));
        if (parsed.success) return (this.vapid = { ...parsed.data, subject: this.subject }); // the current subject wins over one saved earlier
      } catch {
        problem = "it is not valid JSON";
      }
      // Unreadable either way: keep a copy, say so, and make a new pair (devices then subscribe again).
      try { copyFileSync(this.vapidPath, `${this.vapidPath}.bak`); chmodSync(`${this.vapidPath}.bak`, 0o600); } catch { /* the copy is best effort */ }
      this.log(`call push: the VAPID file was unusable (${problem}); kept a .bak copy and made a new key pair`);
    }
    const fresh = webpush.generateVAPIDKeys();
    this.vapid = { ...fresh, subject: this.subject };
    writeFileAtomic(this.vapidPath, JSON.stringify(this.vapid), { mode: 0o600 });
    chmodSync(this.vapidPath, 0o600);
    return this.vapid;
  }

  publicKey(): string {
    return this.keys().publicKey;
  }

  private read(): StoredSubscription[] {
    if (!existsSync(this.subsPath)) return [];
    try {
      const parsed = storeSchema.safeParse(JSON.parse(readFileSync(this.subsPath, "utf8")));
      return parsed.success ? parsed.data.subscriptions : [];
    } catch {
      return [];
    }
  }

  private write(subscriptions: StoredSubscription[]): void {
    writeFileAtomic(this.subsPath, JSON.stringify({ subscriptions }), { mode: 0o600 });
  }

  /** Re-subscribing the same endpoint replaces it, so a device never counts twice. */
  subscribe(input: PushSubscriptionInput, now = Date.now()): { count: number } | { error: string } {
    const others = this.read().filter((s) => s.endpoint !== input.endpoint);
    if (others.length >= MAX_SUBSCRIPTIONS) return { error: "Too many devices are subscribed." };
    const next = [...others, { ...input, addedAt: now }];
    this.write(next);
    return { count: next.length };
  }

  unsubscribe(endpoint: string): boolean {
    const all = this.read();
    const next = all.filter((s) => s.endpoint !== endpoint);
    if (next.length === all.length) return false;
    this.write(next);
    return true;
  }

  count(): number {
    return this.read().length;
  }

  /** Pushes to every device; 404 and 410 mean the browser dropped the subscription, so it is pruned. Never throws. */
  async push(payload: CallPushPayload): Promise<{ sent: number; pruned: number; failed: number }> {
    const result = { sent: 0, pruned: 0, failed: 0 };
    try {
      const subs = this.read();
      if (subs.length === 0) return result;
      const vapidDetails = this.keys();
      const body = JSON.stringify(payload);
      const dead = new Set<string>();
      await Promise.all(subs.map(async (sub) => {
        try {
          await this.send(sub, body, { TTL: RING_TTL_SECONDS, timeout: SEND_TIMEOUT_MS, urgency: "high", topic: payload.callId.replace(/[^\w-]/g, "").slice(0, 32), vapidDetails });
          result.sent += 1;
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) dead.add(sub.endpoint);
          else {
            result.failed += 1;
            this.log(`call push failed (${status ?? "network"})`);
          }
        }
      }));
      if (dead.size > 0) {
        this.write(this.read().filter((s) => !dead.has(s.endpoint)));
        result.pruned = dead.size;
      }
    } catch (error) {
      this.log(`call push error: ${(error as Error).message}`);
      result.failed += 1;
    }
    return result;
  }

  /** Call from the ring broadcast. Fire and forget: the ring never waits on, or fails because of, a push. */
  notifyRing(call: IncomingCall, botName: string): void {
    if (call.status !== "ringing") return;
    void this.push(callPayload("call.incoming", call, botName));
  }

  test(): Promise<{ sent: number; pruned: number; failed: number }> {
    const now = Date.now();
    return this.push(callPayload("call.test", { id: "test", botId: "test", threadId: "", reason: "Test call", urgent: false, at: now, expiresAt: now + RING_TTL_SECONDS * 1000, status: "ringing" }, "OpenMausBot"));
  }
}

export function callPayload(type: CallPushPayload["type"], call: IncomingCall, botName: string): CallPushPayload {
  return { type, callId: call.id, botId: call.botId, botName, reason: call.reason, urgent: call.urgent, url: `/?incomingCall=${encodeURIComponent(call.id)}`, expiresAt: call.expiresAt };
}
