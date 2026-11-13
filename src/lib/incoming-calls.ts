// Calls bots are ringing with: the stream's `call.incoming` frames and GET /api/calls/incoming. Held outside the store, so
// the ring screen needs no reducer change; a call leaves when its status is no longer "ringing" or its time is up.
import { useSyncExternalStore } from "react";
import type { IncomingCall } from "../../shared/wire";

let ringing: IncomingCall[] = [];
const watchers = new Set<() => void>();

function set(next: IncomingCall[]) {
  ringing = next;
  for (const watcher of Array.from(watchers)) watcher();
}

export function ringingCalls(): IncomingCall[] {
  return ringing;
}

export function subscribeIncomingCalls(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}

export function useIncomingCalls(): IncomingCall[] {
  return useSyncExternalStore(subscribeIncomingCalls, ringingCalls, ringingCalls);
}

/** A `call.incoming` frame: a ringing call joins (or is refreshed), anything else leaves. */
export function applyIncomingFrame(call: IncomingCall): void {
  const rest = ringing.filter((other) => other.id !== call.id);
  set(call.status === "ringing" ? [...rest, call].sort((a, b) => a.at - b.at) : rest);
}

/** GET /api/calls/incoming: replaces the list, e.g. after the stream reconnects. */
export function replaceIncomingCalls(calls: IncomingCall[]): void {
  set(calls.filter((call) => call.status === "ringing").sort((a, b) => a.at - b.at));
}

export function dropIncomingCall(id: string): void {
  set(ringing.filter((call) => call.id !== id));
}

export function resetIncomingCalls(): void {
  set([]);
}

export type IncomingAnswer = { call: IncomingCall; start?: { botId: string; threadId: string } };
