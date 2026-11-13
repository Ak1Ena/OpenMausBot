// Bot-initiated calls. A bot posts a request; the policy (off by default) decides whether it rings. The person answers or
// declines here, and an answer returns the chat to start a normal Live call in. Admin only, like the Live routes.
import type { IncomingMessage } from "node:http";
import type { CallPolicy } from "../../shared/call-policy.ts";
import { callPolicySchema, incomingRequestSchema, type IncomingCalls } from "../incoming-calls.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

export interface IncomingCallRouteDeps {
  calls: Pick<IncomingCalls, "request" | "ringing" | "get" | "settle">;
  policy(): CallPolicy;
  savePolicy(patch: unknown): CallPolicy;
}

const ACTION = /^\/api\/calls\/incoming\/([\w-]{1,140})\/(answer|decline|cancel)$/;

async function bodyOf(req: IncomingMessage, readBody: RouteContext["readBody"]): Promise<unknown> {
  try {
    return await readBody(req);
  } catch {
    return undefined;
  }
}

export function createIncomingCallRoutes(deps: IncomingCallRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (!path.startsWith("/api/calls/")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Only an admin can use calls from bots." });

    if (path === "/api/calls/policy") {
      if (method === "GET") return json(res, 200, deps.policy());
      if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
      const parsed = callPolicySchema.safeParse(await bodyOf(req, readBody));
      if (!parsed.success) return json(res, 400, { error: "That call policy is not valid." });
      return json(res, 200, deps.savePolicy(parsed.data));
    }

    if (path === "/api/calls/incoming") {
      if (method === "GET") return json(res, 200, { calls: deps.calls.ringing() });
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const parsed = incomingRequestSchema.safeParse(await bodyOf(req, readBody));
      if (!parsed.success) return json(res, 400, { error: "A call needs a botId and a short reason." });
      const { verdict, call } = deps.calls.request(parsed.data);
      // 202 rings; 403 when the policy says no, so the bot can tell and carry on in chat instead.
      return json(res, call ? 202 : 403, { decision: verdict.decision, reason: verdict.reason, ...(call ? { call } : {}) });
    }

    const action = ACTION.exec(path);
    if (action) {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const [, id = "", verb = ""] = action;
      const status = verb === "answer" ? "answered" : verb === "decline" ? "declined" : "cancelled";
      const call = deps.calls.settle(id, status);
      if (!call) return json(res, deps.calls.get(id) ? 409 : 404, { error: deps.calls.get(id) ? "That call is no longer ringing." : "No such call." });
      return json(res, 200, { call, ...(status === "answered" ? { start: { botId: call.botId, threadId: call.threadId } } : {}) });
    }
    return json(res, 404, { error: "not found" });
  };
}
