import type { Rgb } from "./skinMath";
import { COMMON } from "./skinShaders";

/**
 * The detail is taken on one sampling grid whose width does not depend on the picture's pixel count, with a blur step
 * measured in that grid's pixels, so the detail band is the same fraction of the picture at 768, 1536 and 3072 pixels
 * wide. It used to be fixed pixels (0.73) of a grid that followed the source, which made the slider about 1.7 times
 * stronger on a 768 px picture than on a 1536 px one and half as strong on a 3072 px one. The step is also wide enough
 * (10 px of 1536, about 0.65 percent of the width) to sit above the finest detail a 768 px picture can hold, so the three
 * sizes carry the same band; the gain is lowered to keep the strength near what the slider had at 1536 px.
 */
export const SKIN_SHARPNESS_RADIUS = 10.0;
export const SKIN_SHARPNESS_GAIN = 1.2;
/**
 * The detail is soft-limited per channel: limit * tanh(detail / limit). The band is wide (10 grid px), so at a hair edge the
 * detail is large and a plain gain drew a bright band along the hair; skin detail is small and passes almost unchanged.
 */
export const SKIN_SHARPNESS_DETAIL_LIMIT = 0.06;
/** Width of the grid the detail band is measured in, in pixels. The height follows the aspect ratio. */
export const SKIN_SHARPNESS_GRID_WIDTH = 1536;
/** Most pixels that grid may hold; a very tall picture gets a narrower grid instead of a huge texture. */
export const SKIN_SHARPNESS_MAX_AREA = 2000 * 2000;

/** The grid the band is measured in, whatever the picture's own size. The blur step is SKIN_SHARPNESS_RADIUS of its pixels. */
function bandGrid(width: number, height: number): readonly [number, number] | null {
  if (width <= 10 || height <= 10) return null;
  const ratio = width / height;
  const w = Math.min(SKIN_SHARPNESS_GRID_WIDTH, Math.floor(Math.sqrt(SKIN_SHARPNESS_MAX_AREA * ratio)));
  return [w, Math.round(w / ratio)];
}

/**
 * The textures the detail is sampled on: the band grid, but never more samples than the picture has. A picture under 1536
 * px wide holds no detail the band grid's extra samples could add (they only interpolate it), and a 13 px one used to get
 * a 1536 x 2010 texture. The blur step stays a fixed fraction of the picture (skinSharpnessStep), so the band is unchanged.
 */
export function skinSharpnessSize(width: number, height: number): readonly [number, number] | null {
  const grid = bandGrid(width, height);
  if (!grid) return null;
  const scale = Math.min(1, width / grid[0]);
  const w = Math.max(1, Math.round(grid[0] * scale)), h = Math.max(1, Math.round(grid[1] * scale));
  return [w + w % 2, h + h % 2];
}

/**
 * The blur step in picture uv: SKIN_SHARPNESS_RADIUS band grid pixels on each axis, the same fraction of the picture at every size.
 * Taken on the grid itself, not on the texture size (which is rounded up to even): a picture 1536 wide or more whose grid height
 * (or area-capped width) is odd gets a step within 0.1 percent of the one the even-rounded size gave, the rest are identical.
 */
export function skinSharpnessStep(width: number, height: number): readonly [number, number] | null {
  const grid = bandGrid(width, height);
  return grid ? [SKIN_SHARPNESS_RADIUS / grid[0], SKIN_SHARPNESS_RADIUS / grid[1]] : null;
}

export function sharpenSkinPixel(source: Rgb, base: Rgb, blur: Rgb, amount: number, mask: number): Rgb {
  const weight = Math.max(0, Math.min(1, amount * mask));
  const channel = (index: number) => {
    const detail = SKIN_SHARPNESS_DETAIL_LIMIT * Math.tanh((base[index] - blur[index]) / SKIN_SHARPNESS_DETAIL_LIMIT);
    const enhanced = Math.max(0, Math.min(1, source[index] + SKIN_SHARPNESS_GAIN * detail));
    return source[index] + (enhanced - source[index]) * weight;
  };
  return [channel(0), channel(1), channel(2)];
}

export const SHARPNESS_GUIDE_SOURCE = `${COMMON}
uniform sampler2D uBase;
uniform vec2 uStep;
void main() {
  vec3 total = vec3(0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      float weight = (x == 0 ? 0.5 : 0.25) * (y == 0 ? 0.5 : 0.25);
      total += texture(uBase, vUv + vec2(float(x), float(y)) * uStep).rgb * weight;
    }
  }
  outColor = vec4(total, texture(uBase, vUv).a);
}
`;

export const SHARPNESS_COMPOSE_SOURCE = `${COMMON}
uniform sampler2D uS;
uniform sampler2D uBase;
uniform sampler2D uBlur;
uniform sampler2D uMask;
uniform float uAmount;
void main() {
  vec4 source = texture(uS, vUv);
  float weight = clamp(uAmount * texture(uMask, vUv).r, 0.0, 1.0);
  // The detail is averaged over the output pixel's footprint, so a small preview shows what a box-shrunk saved picture shows.
  vec2 foot = fwidth(vUv) * 0.25;
  vec3 detail = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    vec2 at = vUv + foot * vec2(k % 2 == 0 ? -1.0 : 1.0, k < 2 ? -1.0 : 1.0);
    detail += 0.25 * (texture(uBase, at).rgb - texture(uBlur, at).rgb);
  }
  vec3 limited = ${SKIN_SHARPNESS_DETAIL_LIMIT.toFixed(4)} * tanh(detail / ${SKIN_SHARPNESS_DETAIL_LIMIT.toFixed(4)});
  vec3 enhanced = clamp(source.rgb + ${SKIN_SHARPNESS_GAIN.toFixed(4)} * limited, 0.0, 1.0);
  outColor = vec4(mix(source.rgb, enhanced, weight), source.a);
}
`;
