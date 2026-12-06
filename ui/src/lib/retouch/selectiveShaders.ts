export const SELECTIVE_GLSL = `
uniform vec4 uSelCmyk[9];
uniform int uSelRelative;
const float ADOBE_GAMMA = 563.0 / 256.0;
vec3 srgbDecode(vec3 c) {
  return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, lessThanEqual(c, vec3(0.04045)));
}
vec3 srgbEncode(vec3 c) {
  return mix(1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, c * 12.92, lessThanEqual(c, vec3(0.0031308)));
}
vec3 toAdobe(vec3 c) {
  vec3 l = srgbDecode(c);
  vec3 a = vec3(0.7151627 * l.r + 0.2848373 * l.g, l.g, 0.0411705 * l.g + 0.9588295 * l.b);
  return pow(max(a, vec3(0.0)), vec3(1.0 / ADOBE_GAMMA));
}
vec3 fromAdobe(vec3 c) {
  vec3 l = pow(clamp(c, 0.0, 1.0), vec3(ADOBE_GAMMA));
  vec3 s = vec3((l.r - 0.2848373 * l.g) / 0.7151627, l.g, (l.b - 0.0411705 * l.g) / 0.9588295);
  return clamp(srgbEncode(s), 0.0, 1.0);
}
// Mirrors gradeSelectiveV2.ts: channel order red, yellow, green, cyan, blue, magenta, white, neutrals, black.
vec3 selectiveStage(vec3 c) {
  vec3 o = toAdobe(clamp(c, 0.0, 1.0));
  float mx = max(o.r, max(o.g, o.b));
  float mn = min(o.r, min(o.g, o.b));
  float w[9] = float[9](
    max(0.0, o.r - max(o.g, o.b)),
    max(0.0, min(o.r, o.g) - o.b),
    max(0.0, o.g - max(o.r, o.b)),
    max(0.0, min(o.g, o.b) - o.r),
    max(0.0, o.b - max(o.r, o.g)),
    max(0.0, min(o.r, o.b) - o.g),
    max(0.0, 2.0 * mn - 1.0),
    max(0.0, 1.0 - abs(mx - 0.5) - abs(mn - 0.5)),
    max(0.0, 1.0 - 2.0 * mx)
  );
  vec3 headroom = uSelRelative == 1 ? 1.0 - o : vec3(1.0);
  vec3 delta = vec3(0.0);
  for (int i = 0; i < 9; i++) {
    if (w[i] <= 0.0) continue;
    vec4 a = uSelCmyk[i];
    vec3 change = (-a.rgb * (1.0 + a.a) - a.a) * headroom;
    delta += w[i] * max(-o, min(1.0 - o, change));
  }
  if (delta == vec3(0.0)) return c;
  return fromAdobe(o + delta);
}
`;
