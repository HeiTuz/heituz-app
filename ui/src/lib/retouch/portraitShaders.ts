import { CLIP_CEILING, HIGHLIGHT_GAIN, HIGHLIGHT_HIGH, HIGHLIGHT_LOW, SMILE_GAIN, VOLUME_GAIN } from "./portraitTone";
import { COMMON, SOURCE_UV, f } from "./skinShaders";

/**
 * Mirrors portraitTone.portraitTonePixel. uIn is the skin pass result (already warped, read with vUv) or, without
 * it, the source picture read through the warp map; the mask is in source coordinates and always read with sourceUv.
 */
export const PORTRAIT_SOURCE = `${COMMON}
uniform sampler2D uIn;
uniform sampler2D uMask;
uniform int uHasSkin;
uniform vec4 uAmount;
${SOURCE_UV}
vec3 lift(vec3 c, float gain) {
  if (gain == 1.0) return c;
  float g = gain > 1.0 ? min(gain, max(1.0, ${f(CLIP_CEILING)} / max(max(c.r, max(c.g, c.b)), 0.0001))) : gain;
  return c * g;
}
void main() {
  vec2 su = sourceUv(vUv);
  vec4 base = uHasSkin == 1 ? texture(uIn, vUv) : texture(uIn, su);
  vec4 m = texture(uMask, su);
  float skin = clamp(m.a, 0.0, 1.0);
  vec2 sv = clamp((m.rg * 255.0 - 128.0) / 127.0, -1.0, 1.0);
  float volume = (uAmount.x * sv.x + uAmount.y * sv.y) * skin;
  float smile = uAmount.z * m.b * skin;
  vec3 c = lift(base.rgb, (1.0 + ${f(VOLUME_GAIN)} * volume) * (1.0 + ${f(SMILE_GAIN)} * smile));
  float light = uAmount.w * skin * smoothstep(${f(HIGHLIGHT_LOW)}, ${f(HIGHLIGHT_HIGH)}, dot(c, W));
  outColor = vec4(lift(c, 1.0 + ${f(HIGHLIGHT_GAIN)} * light), base.a);
}
`;
