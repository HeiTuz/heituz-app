import { SELECTIVE_V1_ORDER, type GradeParams, type SelectiveChannel } from "./gradeRecipe";
import { clamp01, smoothstep, type Rgb3 } from "./gradeColor";
import { makeSelectiveStageV2 } from "./gradeSelectiveV2";

export function channelWeight(channel: SelectiveChannel, r: number, g: number, b: number): number {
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
      return 1 - smoothstep(0, 0.5, max);
    case "neutrals":
      return Math.max(0, 1 - (Math.abs(max - 0.5) + Math.abs(min - 0.5)));
  }
}

export function makeSelectiveStage(grade: GradeParams): ((c: Rgb3) => void) | null {
  if (grade.selective.version === 2) return makeSelectiveStageV2(grade);
  const channels = SELECTIVE_V1_ORDER.filter((ch) => {
    const a = grade.selective.channels[ch];
    return a.c || a.m || a.y || a.k;
  });
  if (channels.length === 0) return null;
  const absolute = grade.selective.mode === "absolute";
  return (c) => {
    const ink = [1 - c[0], 1 - c[1], 1 - c[2]];
    const black = 1 - Math.max(c[0], c[1], c[2]);
    let cy = 0, ma = 0, ye = 0, k = 0;
    for (const ch of channels) {
      const w = channelWeight(ch, c[0], c[1], c[2]);
      if (w === 0) continue;
      const a = grade.selective.channels[ch];
      const wc = (w * a.c) / 100;
      const wm = (w * a.m) / 100;
      const wy = (w * a.y) / 100;
      const wk = (w * a.k) / 100;
      if (absolute) {
        cy += wc;
        ma += wm;
        ye += wy;
        k += wk;
      } else {
        cy += ink[0] * wc;
        ma += ink[1] * wm;
        ye += ink[2] * wy;
        k += black * wk;
      }
    }
    c[0] = clamp01(c[0] - cy - k);
    c[1] = clamp01(c[1] - ma - k);
    c[2] = clamp01(c[2] - ye - k);
  };
}

