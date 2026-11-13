import { mkdtempSync, rmSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CALL_POLICY, type CallPolicy } from "../shared/call-policy.ts";
import { CallPush, isPushHost, pushSubscriptionSchema, type PushSender, type PushSubscriptionInput } from "./call-push.ts";
import { IncomingCalls } from "./incoming-calls.ts";
import { createCallPushRoutes } from "./routes/call-push.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const sub = (n: number): PushSubscriptionInput => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: `p256dh-key-${n}-abcdefgh`, auth: `auth-key-${n}-abcdefgh` } });
const noon = Date.parse("2026-11-14T12:00:00Z");

function setup(send: PushSender, policy: Partial<CallPolicy> = { allowedBotIds: ["chief"] }) {
  const dir = mkdtempSync(join(tmpdir(), "call-push-"));
  dirs.push(dir);
  const push = new CallPush({ dir, send });
  const calls = new IncomingCalls({
    policy: () => ({ ...DEFAULT_CALL_POLICY, timeZone: "UTC", ...policy }),
    target: (botId, threadId) => botId === "chief" ? { botName: "Chief", threadId: threadId ?? "t1" } : null,
    broadcast: (call) => push.notifyRing(call, "Chief"),
    now: () => noon,
  });
  return { dir, push, calls };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("call push", () => {
  it("makes a 0600 VAPID key once and reuses it", () => {
    const { dir, push } = setup(vi.fn());
    const key = push.publicKey();
    expect(key.length).toBeGreaterThan(40);
    expect(statSync(join(dir, "call-push-vapid.json")).mode & 0o777).toBe(0o600);
    expect(new CallPush({ dir }).publicKey()).toBe(key);
  });

  it("signs with the project URL as the VAPID subject, even over a subject saved earlier", async () => {
    const send = vi.fn<PushSender>().mockResolvedValue({});
    const { push, dir } = setup(send);
    push.publicKey();
    const file = join(dir, "call-push-vapid.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), subject: "mailto:old@example.invalid" }));
    const fresh = new CallPush({ dir, send });
    fresh.subscribe(sub(1));
    await fresh.test();
    expect(send.mock.calls[0]![2].vapidDetails.subject).toBe("https://github.com/Ak1Ena/OpenMausBot");
  });

  it("subscribes a device once and unsubscribes it", () => {
    const { push, dir } = setup(vi.fn());
    expect(push.subscribe(sub(1))).toEqual({ count: 1 });
    expect(push.subscribe(sub(1))).toEqual({ count: 1 });
    expect(push.subscribe(sub(2))).toEqual({ count: 2 });
    expect(statSync(join(dir, "call-push-subscriptions.json")).mode & 0o777).toBe(0o600);
    expect(push.unsubscribe(sub(1).endpoint)).toBe(true);
    expect(push.unsubscribe(sub(1).endpoint)).toBe(false);
    expect(push.count()).toBe(1);
  });

  it("a ring pushes to every device with a high urgency, a short TTL and the call payload", async () => {
    const send = vi.fn<PushSender>().mockResolvedValue({});
    const { push, calls } = setup(send);
    push.subscribe(sub(1)); push.subscribe(sub(2));
    const { call } = calls.request({ botId: "chief", reason: "Deploy failed", urgent: true });
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
    const [, body, options] = send.mock.calls[0]!;
    expect(JSON.parse(body)).toEqual({ type: "call.incoming", callId: call!.id, botId: "chief", botName: "Chief", reason: "Deploy failed", urgent: true, url: `/?incomingCall=${call!.id}`, expiresAt: call!.expiresAt });
    expect(options).toMatchObject({ TTL: 60, urgency: "high" });
    // A second request while it rings is the same call: no second push. Settling does not push either.
    calls.request({ botId: "chief", reason: "Again" });
    calls.settle(call!.id, "answered");
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("prunes subscriptions the push service says are gone, and keeps the rest", async () => {
    const send = vi.fn<PushSender>(async (s) => {
      if (s.endpoint.endsWith("/1")) throw Object.assign(new Error("gone"), { statusCode: 410 });
      if (s.endpoint.endsWith("/2")) throw Object.assign(new Error("not found"), { statusCode: 404 });
      if (s.endpoint.endsWith("/3")) throw Object.assign(new Error("busy"), { statusCode: 503 });
    });
    const { push } = setup(send);
    for (const n of [1, 2, 3, 4]) push.subscribe(sub(n));
    const result = await push.test();
    expect(result).toEqual({ sent: 1, pruned: 2, failed: 1 });
    expect(push.count()).toBe(2);
  });

  it("a push failure never breaks the ring", async () => {
    const send = vi.fn<PushSender>().mockRejectedValue(new Error("network down"));
    const { push, calls } = setup(send);
    push.subscribe(sub(1));
    expect(calls.request({ botId: "chief", reason: "Deploy failed" }).verdict.decision).toBe("ring");
    await flush();
    expect(push.count()).toBe(1);
  });

  it("a refused call sends no push", async () => {
    const send = vi.fn<PushSender>().mockResolvedValue({});
    const notAllowed = setup(send, { allowedBotIds: [] });
    notAllowed.push.subscribe(sub(1));
    expect(notAllowed.calls.request({ botId: "chief", reason: "Hi" }).verdict.decision).toBe("blocked");
    expect(setup(send).calls.request({ botId: "nobody", reason: "Hi" }).call).toBeNull();
    await flush();
    expect(send).not.toHaveBeenCalled();
  });

  it("never writes the private key to the subscriptions file", () => {
    const { push, dir } = setup(vi.fn());
    push.publicKey(); push.subscribe(sub(1));
    const priv = JSON.parse(readFileSync(join(dir, "call-push-vapid.json"), "utf8")).privateKey as string;
    expect(readFileSync(join(dir, "call-push-subscriptions.json"), "utf8")).not.toContain(priv);
  });
});

describe("call push routes", () => {
  async function hit(method: string, path: string, body: unknown, scopes = ["admin"]) {
    const push = new CallPush({ dir: dirs[0] ?? (dirs[0] = mkdtempSync(join(tmpdir(), "call-push-"))), send: vi.fn().mockResolvedValue({}) });
    let out: { status: number; body: unknown } | undefined;
    const json = (_res: unknown, status: number, b: unknown) => { out = { status, body: b }; return true; };
    await createCallPushRoutes({ push })({ req: {}, res: {}, path, method, auth: { scopes }, json, readBody: async () => body } as never);
    return out!;
  }
  it("serves the key, subscribes, tests and unsubscribes, admin only", async () => {
    expect((await hit("GET", "/api/calls/push/key", undefined)).body).toHaveProperty("publicKey");
    expect((await hit("POST", "/api/calls/push/subscription", sub(1))).status).toBe(201);
    expect((await hit("POST", "/api/calls/push/subscription", { endpoint: "http://insecure", keys: {} })).status).toBe(400);
    expect((await hit("POST", "/api/calls/push/test", undefined)).body).toEqual({ sent: 1, pruned: 0, failed: 0 });
    expect((await hit("DELETE", "/api/calls/push/subscription", { endpoint: sub(1).endpoint })).status).toBe(200);
    expect((await hit("DELETE", "/api/calls/push/subscription", { endpoint: sub(1).endpoint })).status).toBe(404);
    expect((await hit("GET", "/api/calls/push/key", undefined, ["read"])).status).toBe(403);
  });
});

describe("push hosts", () => {
  it("accepts the browsers' push services and nothing else", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://db5.notify.windows.com/?token=x", "https://web.push.apple.com/x", "https://api.push.apple.com/3/device/x"]) {
      expect(isPushHost(ok), ok).toBe(true);
    }
    for (const bad of ["http://fcm.googleapis.com/x", "https://127.0.0.1/x", "https://169.254.169.254/latest", "https://localhost:8799/x", "https://fcm.googleapis.com.evil.example/x", "https://evilpush.services.mozilla.com/x", "https://x.notify.windows.com.evil.example/", "https://user@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://push.example/send/1", "not a url"]) {
      expect(isPushHost(bad), bad).toBe(false);
    }
    expect(pushSubscriptionSchema.safeParse({ endpoint: "https://169.254.169.254/x", keys: { p256dh: "p256dh-key-abcdefgh", auth: "auth-key-abcdefgh" } }).success).toBe(false);
  });

  it("sends with a timeout", async () => {
    const send = vi.fn<PushSender>().mockResolvedValue({});
    const { push } = setup(send);
    push.subscribe(sub(1));
    await push.test();
    expect(send.mock.calls[0]![2].timeout).toBe(10_000);
  });

  it("keeps a .bak and makes a new key for a VAPID file that is corrupt or the wrong shape", () => {
    for (const content of ["{not json", JSON.stringify({ publicKey: "x" })]) {
      const { dir } = setup(vi.fn());
      const file = join(dir, "call-push-vapid.json");
      writeFileSync(file, content);
      const log = vi.fn();
      const key = new CallPush({ dir, log }).publicKey();
      expect(key.length).toBeGreaterThan(40);
      expect(readFileSync(`${file}.bak`, "utf8")).toBe(content);
      expect(log).toHaveBeenCalledTimes(1);
      expect(JSON.parse(readFileSync(file, "utf8")).publicKey).toBe(key);
    }
  });
});

