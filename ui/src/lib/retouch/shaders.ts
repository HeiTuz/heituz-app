import { LUMA } from "./colorMath";
import { LUT_SIZE } from "./lutBake";
import { SELECTIVE_GLSL } from "./selectiveShaders";

/** Which part of the pipeline the fragment shader runs. */
export const STAGE_FULL = 0;
/** Colour stage only, before the levels/curves tables (histogram, black/white pickers). */
export const STAGE_PRE_LUT = 1;
/** The untouched source (white balance picker). */
export const STAGE_RAW = 2;

export const CLIP_OFF = 0;
export const CLIP_SHADOWS = 1;
export const CLIP_HIGHLIGHTS = 2;

export const VERTEX_SOURCE = `#version 300 es
uniform float uFlip;
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = vec2(p.x, uFlip > 0.5 ? p.y : 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const w = LUMA.map((v) => v.toFixed(4)).join(", ");

/**
 * Mirrors colorMath.preLutPixel and lutBake.referencePixel. Slider-dependent factors arrive as
 * uniforms (gain, exponents), the levels/curves as a 2-row float table read with texelFetch,
 * so the shader needs no float-linear filtering extension.
 */
export const FRAGMENT_SOURCE = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSrc;
uniform sampler2D uLut;
uniform highp sampler2DArray uGrade;
uniform int uGradeEnabled;
uniform highp sampler2DArray uGradePre;
uniform highp sampler2DArray uGradePost;
uniform int uGradeDirect;
uniform int uPreOn;
uniform int uPostOn;
uniform sampler2D uLocal;
uniform int uLocalEnabled;
uniform float uRangeHue;
uniform sampler2D uWarp;
uniform int uWarpEnabled;
uniform vec3 uGain;
uniform float uContrastA;
uniform float uBrightE;
uniform float uSat;
uniform int uStage;
uniform int uTables;
uniform int uLuma;
uniform int uClip;
uniform sampler2D uSkinTex;
uniform sampler2D uSkinMask;
uniform int uSkin;
in vec2 vUv;
out vec4 outColor;
const int LUT_N = ${LUT_SIZE};
const vec3 W = vec3(${w});

vec3 toLinear(vec3 c) {
  return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, lessThanEqual(c, vec3(0.04045)));
}
vec3 toSrgb(vec3 c) {
  return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, lessThanEqual(c, vec3(0.0031308)));
}
vec4 lutAt(int row, float x) {
  float f = clamp(x, 0.0, 1.0) * float(LUT_N - 1);
  int i0 = int(floor(f));
  int i1 = min(i0 + 1, LUT_N - 1);
  return mix(texelFetch(uLut, ivec2(i0, row), 0), texelFetch(uLut, ivec2(i1, row), 0), f - float(i0));
}
vec3 colorStage(vec3 srgb) {
  vec3 c = toSrgb(clamp(toLinear(srgb) * uGain, 0.0, 1.0));
  vec3 high = pow(c, vec3(uContrastA));
  c = high / (high + pow(1.0 - c, vec3(uContrastA)));
  c = pow(c, vec3(uBrightE));
  float y = dot(c, W);
  return clamp(vec3(y) + (c - vec3(y)) * uSat, 0.0, 1.0);
}
vec3 tableStage(vec3 c) {
  vec3 d = vec3(lutAt(0, c.r).r, lutAt(0, c.g).g, lutAt(0, c.b).b);
  if (uLuma == 1) {
    float y1 = dot(d, W);
    float y2 = lutAt(0, y1).a;
    d = y1 > 1e-5 ? clamp(d * (y2 / y1), 0.0, 1.0) : vec3(y2);
  }
  return d;
}
${SELECTIVE_GLSL}
vec3 lutSample(highp sampler2DArray t, vec3 c) {
  int gn = textureSize(t, 0).x - 1;
  vec3 p = clamp(c, 0.0, 1.0) * float(gn);
  ivec3 lo = ivec3(floor(p));
  ivec3 hi = min(lo + ivec3(1), ivec3(gn));
  vec3 f = fract(p);
  vec3 a = mix(texelFetch(t, lo, 0).rgb, texelFetch(t, ivec3(hi.x, lo.yz), 0).rgb, f.x);
  vec3 b = mix(texelFetch(t, ivec3(lo.x, hi.y, lo.z), 0).rgb, texelFetch(t, ivec3(hi.xy, lo.z), 0).rgb, f.x);
  vec3 d = mix(texelFetch(t, ivec3(lo.xy, hi.z), 0).rgb, texelFetch(t, ivec3(hi.x, lo.y, hi.z), 0).rgb, f.x);
  vec3 e = mix(texelFetch(t, ivec3(lo.x, hi.yz), 0).rgb, texelFetch(t, hi, 0).rgb, f.x);
  return mix(mix(a, b, f.y), mix(d, e, f.y), f.z);
}
vec3 gradeStage(vec3 c) {
  if (uGradeDirect == 0) return lutSample(uGrade, c);
  if (uPreOn == 1) c = lutSample(uGradePre, c);
  c = selectiveStage(c);
  if (uPostOn == 1) c = lutSample(uGradePost, c);
  return c;
}
vec3 clipView(vec3 c, vec3 shown) {
  vec3 levels = vec3(lutAt(1, c.r).r, lutAt(1, c.g).g, lutAt(1, c.b).b);
  bool clipped = uClip == 1 ? any(lessThanEqual(levels, vec3(0.000001)))
                            : any(greaterThanEqual(levels, vec3(0.999999)));
  vec3 marker = uClip == 1 ? vec3(0.1, 0.55, 1.0) : vec3(1.0, 0.25, 0.2);
  return clipped ? marker : vec3(0.25 + 0.5 * dot(shown, W));
}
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
float rangeWeight(vec3 c) {
  float hi = max(c.r, max(c.g, c.b));
  float lo = min(c.r, min(c.g, c.b));
  float delta = hi - lo;
  if (delta <= 0.02) return 0.0;
  float h = hi == c.r ? (c.g - c.b) / delta : hi == c.g ? (c.b - c.r) / delta + 2.0 : (c.r - c.g) / delta + 4.0;
  h = mod(h * 60.0 + 360.0, 360.0);
  float distance = abs(h - uRangeHue);
  distance = min(distance, 360.0 - distance);
  return distance >= 30.0 ? 0.0 : 0.5 * (1.0 + cos(3.14159265359 * distance / 30.0)) * smoothstep(0.02, 0.2, delta);
}
void main() {
  vec4 s = texture(uSrc, sourceUv(vUv));
  if (uSkin > 0 && uStage != ${STAGE_RAW}) {
    vec4 adjusted = texture(uSkinTex, vUv);
    if (uSkin != 2 || texture(uSkinMask, vUv).r > 0.0) s = adjusted;
  }
  if (uStage == ${STAGE_RAW}) { outColor = s; return; }
  vec3 c = uLocalEnabled == 1 ? texture(uLocal, vUv).rgb : colorStage(s.rgb);
  if (uLocalEnabled == 0 && uGradeEnabled == 1) c = gradeStage(c);
  if (uStage == ${STAGE_PRE_LUT}) { outColor = vec4(c, s.a); return; }
  vec3 d = uTables == 1 ? tableStage(c) : c;
  if (uClip != ${CLIP_OFF}) d = clipView(c, d);
  if (uRangeHue >= 0.0) d = mix(vec3(dot(d, W)) * 0.35, vec3(1.0, 0.25, 0.2), rangeWeight(colorStage(s.rgb)));
  outColor = vec4(d, s.a);
}
`;
