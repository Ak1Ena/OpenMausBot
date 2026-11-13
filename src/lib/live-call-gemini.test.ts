import { describe, expect, it } from "vitest";
import { floatToPcm16Base64, pcm16Base64ToFloat } from "./live-call-gemini";

describe("Gemini call audio", () => {
  it("round-trips samples through PCM16 base64 within one step", () => {
    const samples = Float32Array.from([0, 0.5, -0.5, 1, -1]);
    const back = pcm16Base64ToFloat(floatToPcm16Base64(samples));
    expect(back).toHaveLength(5);
    samples.forEach((sample, at) => expect(Math.abs(back[at]! - sample)).toBeLessThan(1 / 16000));
  });

  it("clips out-of-range samples instead of wrapping", () => {
    const back = pcm16Base64ToFloat(floatToPcm16Base64(Float32Array.from([2, -2])));
    expect(back[0]).toBeGreaterThan(0.99);
    expect(back[1]).toBeLessThan(-0.99);
  });
});
