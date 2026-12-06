import { SELECTIVE_CHANNELS, type GradeParams, type SelectiveChannel } from "./gradeRecipe";
import { clamp01, type Rgb3 } from "./gradeColor";
import { adobeRgbToSrgb, srgbToAdobeRgb } from "./gradeAdobeRgb";

/** Version 2 channel weights, evaluated on gamma-encoded Adobe RGB. */
export function channelWeightV2(channel: SelectiveChannel, r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  switch (channel) {
    case "red":
      return Math.max(0, r - Math.max(g, b));
    case "green":
      return Math.max(0, g - Math.max(r, b));
    case "blue":
      return Math.max(0, b - Math.max(r, g));
    case "cyan":
      return Math.max(0, Math.min(g, b) - r);
    case "magenta":
      return Math.max(0, Math.min(r, b) - g);
    case "yellow":
      return Math.max(0, Math.min(r, g) - b);
    case "white":
      return Math.max(0, 2 * min - 1);
    case "black":
      return Math.max(0, 1 - 2 * max);
    case "neutrals":
      return Math.max(0, 1 - Math.abs(max - 0.5) - Math.abs(min - 0.5));
  }
}

/**
 * Every active channel adds its change measured from the original color; the sum is applied once.
 * Per ink: change = (-ink * (1 + k) - k), scaled by the remaining headroom (1 - component) in relative mode.
 */
export function makeSelectiveStageV2(grade: GradeParams): ((c: Rgb3) => void) | null {
  const channels = SELECTIVE_CHANNELS.filter((ch) => {
    const a = grade.selective.channels[ch];
    return a.c || a.m || a.y || a.k;
  });
  if (channels.length === 0) return null;
  const relative = grade.selective.mode !== "absolute";
  return (c) => {
    const o = srgbToAdobeRgb([c[0], c[1], c[2]]);
    const delta = [0, 0, 0];
    for (const ch of channels) {
      const w = channelWeightV2(ch, o[0], o[1], o[2]);
      if (w === 0) continue;
      const a = grade.selective.channels[ch];
      const k = a.k / 100;
      const ink = [a.c / 100, a.m / 100, a.y / 100];
      for (let i = 0; i < 3; i += 1) {
        const change = (-ink[i] * (1 + k) - k) * (relative ? 1 - o[i] : 1);
        delta[i] += w * Math.max(-o[i], Math.min(1 - o[i], change));
      }
    }
    if (delta[0] === 0 && delta[1] === 0 && delta[2] === 0) return;
    const out: Rgb3 = [clamp01(o[0] + delta[0]), clamp01(o[1] + delta[1]), clamp01(o[2] + delta[2])];
    adobeRgbToSrgb(out);
    c[0] = out[0];
    c[1] = out[1];
    c[2] = out[2];
  };
}
