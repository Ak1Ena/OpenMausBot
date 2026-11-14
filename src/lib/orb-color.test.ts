import { describe, expect, it } from "vitest";
import { dominantColor } from "./orb-color";

const fill = (...pixels: Array<[number, number, number, number?]>) => Uint8ClampedArray.from(pixels.flatMap(([r, g, b, a]) => [r, g, b, a ?? 255]));

describe("dominantColor", () => {
  it("picks the vivid hue that covers most of the picture", () => {
    const orange = Array.from({ length: 30 }, () => [230, 130, 40] as [number, number, number]);
    const blue = Array.from({ length: 5 }, () => [40, 90, 220] as [number, number, number]);
    const back = Array.from({ length: 60 }, () => [43, 47, 58] as [number, number, number]);
    expect(dominantColor(fill(...orange, ...blue, ...back))).toBe("#e68228");
  });

  it("gives nothing for a grey, black, white or see-through picture", () => {
    expect(dominantColor(fill([120, 120, 120], [0, 0, 0], [255, 255, 255], [200, 20, 20, 0]))).toBeNull();
    expect(dominantColor(new Uint8ClampedArray())).toBeNull();
  });
});
