// The call orb's colour comes from the bot's own avatar: the bot's identity colour, or, for an uploaded image, the
// image's dominant colour (sampled once on a small canvas). With neither, the orb keeps the theme accent.
import { useEffect, useState } from "react";
import type { Bot } from "@/state/store";

const SAMPLE = 24;
const cache = new Map<string, string | null>();

/** The most common vivid hue in RGBA pixels, as "#rrggbb"; null when the picture is grey, black or white. */
export function dominantColor(pixels: ArrayLike<number>): string | null {
  const buckets = Array.from({ length: 12 }, () => ({ weight: 0, r: 0, g: 0, b: 0 }));
  for (let at = 0; at + 3 < pixels.length; at += 4) {
    const r = pixels[at]!, g = pixels[at + 1]!, b = pixels[at + 2]!, alpha = pixels[at + 3]!;
    if (alpha < 128) continue;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const light = (max + min) / 510;
    const sat = max === min ? 0 : (max - min) / (255 - Math.abs(max + min - 255));
    if (sat < 0.25 || light < 0.12 || light > 0.92) continue;
    const delta = max - min;
    let hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    hue = (hue * 60 + 360) % 360;
    const bucket = buckets[Math.floor(hue / 30) % 12]!;
    const weight = sat * (1 - Math.abs(light - 0.5));
    bucket.weight += weight;
    bucket.r += r * weight; bucket.g += g * weight; bucket.b += b * weight;
  }
  const best = buckets.reduce((top, next) => (next.weight > top.weight ? next : top));
  if (best.weight < 0.5) return null;
  const hex = (sum: number) => Math.round(sum / best.weight).toString(16).padStart(2, "0");
  return `#${hex(best.r)}${hex(best.g)}${hex(best.b)}`;
}

function sample(url: string): Promise<string | null> {
  if (cache.has(url)) return Promise.resolve(cache.get(url) ?? null);
  return new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      let found: string | null = null;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = SAMPLE;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context?.drawImage(image, 0, 0, SAMPLE, SAMPLE);
        if (context) found = dominantColor(context.getImageData(0, 0, SAMPLE, SAMPLE).data);
      } catch {
        // A cross-origin image taints the canvas: use the bot's colour instead.
      }
      cache.set(url, found);
      resolve(found);
    };
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

type OrbBot = Pick<Bot, "color" | "avatarUrl" | "avatarCrop">;

/** A CSS colour for the orb, or undefined to keep the theme accent. */
export function useOrbColor(bot: OrbBot | undefined): string | undefined {
  const url = bot?.avatarUrl && bot.avatarCrop !== "mascot" ? bot.avatarUrl : undefined;
  const [sampled, setSampled] = useState<string | null>(url ? cache.get(url) ?? null : null);
  useEffect(() => {
    if (!url) return setSampled(null);
    let current = true;
    void sample(url).then((color) => current && setSampled(color));
    return () => { current = false; };
  }, [url]);
  if (sampled) return sampled;
  return bot?.color ? `var(--identity-${bot.color})` : undefined;
}
