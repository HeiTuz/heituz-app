import { LUMA } from "./colorMath";

export const f = (v: number) => v.toFixed(4);
const W = LUMA.map(f).join(", ");

/** Number of taps on each side of a blur pass. The step between taps grows with sigma, so cost does not. */
export const BLUR_TAPS = 12;

export const COMMON = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 outColor;
const vec3 W = vec3(${W});
`;

/** The output-to-source map every skin pass reads textures of the image through. */
export const SOURCE_UV = `
uniform sampler2D uWarp;
uniform int uWarpEnabled;
vec2 sourceUv(vec2 uv) {
  if (uWarpEnabled == 0) return uv;
  ivec2 size = textureSize(uWarp, 0);
  vec2 pos = clamp(uv * vec2(size) - 0.5, vec2(0.0), vec2(size) - 1.0);
  ivec2 lo = ivec2(floor(pos));
  ivec2 hi = min(lo + ivec2(1), size - ivec2(1));
  vec2 a = mix(texelFetch(uWarp, lo, 0).rg, texelFetch(uWarp, ivec2(hi.x, lo.y), 0).rg, fract(pos.x));
  vec2 b = mix(texelFetch(uWarp, ivec2(lo.x, hi.y), 0).rg, texelFetch(uWarp, hi, 0).rg, fract(pos.x));
  return uv + mix(a, b, fract(pos.y)) - (pos + 0.5) / vec2(size);
}
`;

/** Reads a texture of the image through the same output-to-source map the main pass uses. */
export const COPY_SOURCE = `${COMMON}
uniform sampler2D uTex;
${SOURCE_UV}
void main() { outColor = texture(uTex, sourceUv(vUv)); }
`;

/** One direction of a Gaussian blur. With uPremult the input is weighted by the skin mask first (normalised later). */
export const BLUR_SOURCE = `${COMMON}
uniform sampler2D uIn;
uniform sampler2D uMask;
uniform vec2 uDir;
uniform float uSigma;
uniform int uPremult;
vec4 fetch(vec2 uv) {
  vec4 c = texture(uIn, uv);
  if (uPremult == 1) { float m = texture(uMask, uv).r; return vec4(c.rgb * m, m); }
  return c;
}
void main() {
  float step = max(0.5, uSigma * 2.4 / ${BLUR_TAPS}.0);
  vec4 acc = fetch(vUv);
  float total = 1.0;
  for (int i = 1; i <= ${BLUR_TAPS}; i++) {
    float d = float(i) * step;
    float wt = exp(-0.5 * d * d / (uSigma * uSigma));
    acc += wt * (fetch(vUv + uDir * d) + fetch(vUv - uDir * d));
    total += 2.0 * wt;
  }
  outColor = acc / total;
}
`;

