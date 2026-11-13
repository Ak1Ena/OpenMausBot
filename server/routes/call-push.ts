// Web Push registration for incoming calls. Admin only, like the other /api/calls routes.
import { pushSubscriptionSchema, type CallPush } from "../call-push.ts";
import { PASS, type RouteHandler } from "./table.ts";
import { z } from "zod";

const endpointSchema = z.object({ endpoint: z.string().max(2048) }).strict();

export function createCallPushRoutes(deps: { push: Pick<CallPush, "publicKey" | "subscribe" | "unsubscribe" | "test"> }): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (!path.startsWith("/api/calls/push/")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Only an admin can use calls from bots." });
    const body = async (): Promise<unknown> => { try { return await readBody(req); } catch { return undefined; } };

    if (path === "/api/calls/push/key") {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      return json(res, 200, { publicKey: deps.push.publicKey() });
    }
    if (path === "/api/calls/push/subscription") {
      if (method === "POST") {
        const parsed = pushSubscriptionSchema.safeParse(await body());
        if (!parsed.success) return json(res, 400, { error: "That push subscription is not valid." });
        const result = deps.push.subscribe(parsed.data);
        return "error" in result ? json(res, 409, result) : json(res, 201, result);
      }
      if (method === "DELETE") {
        const parsed = endpointSchema.safeParse(await body());
        if (!parsed.success) return json(res, 400, { error: "Send the endpoint to remove." });
        return deps.push.unsubscribe(parsed.data.endpoint) ? json(res, 200, { ok: true }) : json(res, 404, { error: "No such subscription." });
      }
      return json(res, 405, { error: "method not allowed" });
    }
    if (path === "/api/calls/push/test") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      return json(res, 200, await deps.push.test());
    }
    return json(res, 404, { error: "not found" });
  };
}
