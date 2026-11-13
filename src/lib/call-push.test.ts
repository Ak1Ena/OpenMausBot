import { describe, expect, it } from "vitest";
import { callPushSupport, urlBase64ToBytes } from "./call-push";

const base = { userAgent: "Mozilla/5.0 (X11; Linux x86_64)", maxTouchPoints: 0, standalone: false, hasPush: true };

describe("callPushSupport", () => {
  it("is ok on a desktop browser with push", () => expect(callPushSupport(base)).toBe("ok"));
  it("is unsupported without the push API", () => expect(callPushSupport({ ...base, hasPush: false })).toBe("unsupported"));
  it("asks an iPhone tab to use the Home Screen, even though the push API is missing there", () => {
    expect(callPushSupport({ ...base, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", hasPush: false })).toBe("needs-home-screen");
  });
  it("treats an iPad that reports as a Mac the same way", () => {
    expect(callPushSupport({ ...base, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 })).toBe("needs-home-screen");
  });
  it("is ok on an iPhone opened from the Home Screen", () => {
    expect(callPushSupport({ ...base, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", standalone: true })).toBe("ok");
  });
});

it("decodes a URL-safe VAPID key", () => {
  expect([...urlBase64ToBytes("-_8")]).toEqual([251, 255]);
});
