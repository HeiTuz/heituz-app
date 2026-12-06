import {
  BAGS_STRENGTH, EDGE_HIGH, EDGE_LOW, EYE_BRIGHTEN, EYE_DEEPEN, EYE_WHITE_DESATURATE, IRIS_BRIGHTEN, IRIS_CONTRAST, IRIS_PIVOT,
  LINE_DIRECTIONS, LINE_EDGE_HIGH, LINE_EDGE_LOW, LINE_FLOOR, LINE_RATIO_HIGH, LINE_RATIO_LOW, LINE_TAPS, MIN_DETAIL_KEEP,
  LIP_BLUE, LIP_DARKEN, LIP_GREEN, LIP_RED,
  RADIANCE_BOOST, ROSY_AXIS, ROSY_NEUTRAL_RATIO, ROSY_ROOM_DIVISOR, ROSY_SHIFT, SHINE_BASE, SHINE_MAX, TEETH_BRIGHTEN, TEETH_DESATURATE, TONE_LIMIT_HIGH, TONE_LIMIT_LOW,
  TONE_STRENGTH, VEIN_HIGH, VEIN_LOW, WHITES_BRIGHTEN, WHITES_CLEANSE, WRINKLE_MAX,
} from "./skinMath";
import { COMMON, SOURCE_UV, f } from "./skinShaders";

/** The directional responses are stored as 0.5 + 4 x response, which fits an 8-bit target and a half-float one alike. */
export const LINE_SCALE = 4;

const DIRS = LINE_DIRECTIONS.map(([x, y]) => `vec2(${f(x)}, ${f(y)})`).join(", ");

/**
 * Per pixel of a wrinkle region: the luma detail (sharp minus wide skin blur) blurred along four directions, so a
 * thin line shows strongly in the direction it runs and pore noise shows weakly in all four.
 */
export const LINES_SOURCE = `${COMMON}
uniform sampler2D uS;
uniform sampler2D uB1;
uniform sampler2D uM2;
uniform sampler2D uM3;
${SOURCE_UV}
uniform vec2 uTexel;
uniform float uSigma;
const vec2 DIRS[4] = vec2[4](${DIRS});
float detail(vec2 uv) {
  vec4 wide = texture(uB1, uv);
  vec3 base = wide.a > 0.02 ? wide.rgb / wide.a : texture(uS, uv).rgb;
  return dot(texture(uS, uv).rgb - base, W);
}
void main() {
  vec2 su = sourceUv(vUv);
  vec4 a = texture(uM2, su);
  vec4 b = texture(uM3, su);
  if (max(max(a.r, a.g), max(a.b, a.a)) < 0.02 && max(b.r, b.g) < 0.02) { outColor = vec4(0.5); return; }
  float step = max(0.5, uSigma * 2.4 / ${LINE_TAPS}.0);
  vec4 result = vec4(0.0);
  for (int k = 0; k < 4; k++) {
    vec2 dir = DIRS[k] * uTexel;
    float acc = detail(vUv);
    float total = 1.0;
    for (int i = 1; i <= ${LINE_TAPS}; i++) {
      float d = float(i) * step;
      float wt = exp(-0.5 * d * d / (uSigma * uSigma));
      acc += wt * (detail(vUv + dir * d) + detail(vUv - dir * d));
      total += 2.0 * wt;
    }
    result[k] = acc / total;
  }
  outColor = clamp(vec4(0.5) + result * ${f(LINE_SCALE)}, 0.0, 1.0);
}
`;

/** Mirrors skinMath.ts: fills, wrinkles, smoothing, tone, shine, bags, circles, radiance, rosy, eyes, iris, whites, teeth. */
export const COMBINE_SOURCE = `${COMMON}
uniform sampler2D uS;
uniform sampler2D uB1;
uniform sampler2D uB2;
uniform sampler2D uM;
uniform sampler2D uF;
uniform sampler2D uM2;
uniform sampler2D uM3;
uniform sampler2D uL;
${SOURCE_UV}
uniform float uSmooth, uTone, uEyes, uCircles, uTeeth, uTeethD, uBags, uShine, uRadiance, uRosy, uIris, uWhites, uCleanse;
uniform float uForehead, uGlabella, uCrow, uSmile, uMarion, uLips, uLipMakeup;
uniform float uCircleRatio;
uniform vec3 uMean;
float luma(vec3 c) { return dot(c, W); }
float lineSignal(vec4 r) {
  vec4 a = abs(r);
  float peak = max(max(a.x, a.y), max(a.z, a.w));
  if (peak < ${f(LINE_FLOOR)}) return 0.0;
  float line = a.x == peak ? r.x : (a.y == peak ? r.y : (a.z == peak ? r.z : r.w));
  float direction = smoothstep(${f(LINE_RATIO_LOW)}, ${f(LINE_RATIO_HIGH)}, peak / (a.x + a.y + a.z + a.w));
  return line * direction * (1.0 - smoothstep(${f(LINE_EDGE_LOW)}, ${f(LINE_EDGE_HIGH)}, peak));
}
void main() {
  vec4 s = texture(uS, vUv);
  vec3 c = s.rgb;
  vec2 su = sourceUv(vUv);
  vec4 m = texture(uM, vUv);
  vec4 m2 = texture(uM2, su);
  vec4 m3 = texture(uM3, su);
  vec3 b1 = texture(uB1, vUv).rgb;
  vec4 fix = texture(uF, su);
  c = mix(c, fix.rgb + (c - b1) * 0.4, fix.a);
  float wrinkle = max(max(uForehead * m2.r, uGlabella * m2.g), max(max(uCrow * m2.b, uSmile * m2.a), max(uMarion * m3.r, uLips * m3.g)));
  if (wrinkle > 0.0) c -= lineSignal((texture(uL, vUv) - 0.5) / ${f(LINE_SCALE)}) * ${f(WRINKLE_MAX)} * wrinkle;
  if (uSmooth > 0.0) {
    vec3 detail = c - b1;
    float keep = 1.0 - (1.0 - ${f(MIN_DETAIL_KEEP)}) * uSmooth;
    float edge = smoothstep(${f(EDGE_LOW)}, ${f(EDGE_HIGH)}, abs(luma(detail)));
    keep = keep + (1.0 - keep) * edge;
    c = mix(c, b1 + detail * keep, m.r);
  }
  vec4 big = texture(uB2, vUv);
  vec3 area = big.a > 0.02 ? big.rgb / big.a : c;
  if (uTone > 0.0) {
    vec3 shift = (area - vec3(luma(area))) - (uMean - vec3(luma(uMean)));
    float real = smoothstep(${f(TONE_LIMIT_LOW)}, ${f(TONE_LIMIT_HIGH)}, length(shift));
    c -= shift * uTone * ${f(TONE_STRENGTH)} * m.r * (1.0 - real);
  }
  if (uShine > 0.0) {
    float y = luma(c);
    float top = max(c.r, max(c.g, c.b));
    float sat = (top - min(c.r, min(c.g, c.b))) / max(top, 0.001);
    float spot = smoothstep(0.03, 0.1, y - luma(area)) * (1.0 - smoothstep(0.3, 0.5, sat)) * smoothstep(0.5, 0.65, y);
    c -= (y - luma(area)) * uShine * m.r * spot * ${f(SHINE_MAX)};
    c *= 1.0 - ${f(SHINE_BASE)} * uShine * m.r;
  }
  if (uBags > 0.0) c *= 1.0 + (clamp(luma(area) / max(luma(b1), 0.02), 0.75, 1.35) - 1.0) * uBags * ${f(BAGS_STRENGTH)} * m.b;
  c *= 1.0 + uCircleRatio * uCircles * m.b;
  c = min(c * (1.0 + ${f(RADIANCE_BOOST)} * uRadiance * m.r), 1.0);
  float rosyRoom = max(c.r - c.g - ${f(ROSY_NEUTRAL_RATIO)} * max(c.g - c.b, 0.0), 0.0) / ${f(ROSY_ROOM_DIVISOR)};
  c = clamp(c + vec3(${ROSY_AXIS.map(f).join(", ")}) * max(${f(ROSY_SHIFT)} * uRosy * m.r, -rosyRoom), 0.0, 1.0);
  float y = luma(c);
  float e = uEyes * m.g;
  float desat = 1.0 - ${f(EYE_WHITE_DESATURATE)} * e * smoothstep(0.45, 0.75, y);
  float lift = y * e * (${f(EYE_BRIGHTEN)} - ${f(EYE_DEEPEN)} * (1.0 - smoothstep(0.05, 0.15, y)));
  vec3 eyed = min(vec3(y) + (c - vec3(y)) * desat + lift, 1.0);
  c = uEyes > 0.0 ? eyed : c;
  float id = uIris * m3.b;
  float irisY = luma(c);
  c = clamp(c + (((irisY - ${f(IRIS_PIVOT)}) * (1.0 + ${f(IRIS_CONTRAST)} * id) + ${f(IRIS_PIVOT)}) * (1.0 + ${f(IRIS_BRIGHTEN)} * id) - irisY), 0.0, 1.0);
  float wk = uWhites * m3.a * smoothstep(0.35, 0.7, luma(c)) * ${f(WHITES_BRIGHTEN)};
  c += (1.0 - c) * wk;
  float red = c.r - c.g;
  float cut = uCleanse * m3.a * ${f(WHITES_CLEANSE)} * smoothstep(${f(VEIN_LOW)}, ${f(VEIN_HIGH)}, red) * red;
  c += vec3(cut * W.r - cut, cut * W.r, cut * W.r);
  if (uTeeth > 0.0 || uTeethD > 0.0) {
    float yt = luma(c);
    float toothy = smoothstep(0.3, 0.5, yt) * (1.0 - smoothstep(0.1, 0.25, c.r - c.g));
    c = (vec3(yt) + (c - vec3(yt)) * (1.0 - ${f(TEETH_DESATURATE)} * uTeethD * m.a * toothy)) * (1.0 + ${f(TEETH_BRIGHTEN)} * uTeeth * m.a * toothy);
  }
  float lip = uLipMakeup * m3.g;
  if (lip > 0.0) c = clamp(c + lip * (vec3(${[LIP_RED, LIP_GREEN, LIP_BLUE].map(f).join(", ")}) - ${f(LIP_DARKEN)} * luma(c)), 0.0, 1.0);
  outColor = vec4(clamp(c, 0.0, 1.0), s.a);
}
`;
