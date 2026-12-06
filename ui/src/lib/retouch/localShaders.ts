export const LOCAL_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uImage;
uniform sampler2D uMask;
uniform highp sampler2DArray uEffect;
uniform float uStrength;
in vec2 vUv;
out vec4 outColor;
vec3 graded(vec3 c) {
  vec3 p = clamp(c, 0.0, 1.0) * 63.0;
  vec2 xy = p.xy / 64.0 + vec2(0.5 / 64.0);
  float z = floor(p.z);
  return mix(texture(uEffect, vec3(xy, z)).rgb, texture(uEffect, vec3(xy, min(z + 1.0, 63.0))).rgb, fract(p.z));
}
void main() {
  vec4 base = texture(uImage, vUv);
  outColor = vec4(mix(base.rgb, graded(base.rgb), texture(uMask, vUv).r * uStrength), base.a);
}
`;
