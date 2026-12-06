/**
 * normal and overlay mix the material's colour in; luma-normal and luma-overlay take only its luminance change (the same
 * lift on every channel) so the source's colour is left alone. gray-curve is the gloss tone curve.
 */
export type SurfaceCompositeBlend = "normal" | "overlay" | "gray-curve" | "luma-normal" | "luma-overlay";

/** Rec. 709 weights, the ones the audit measures luminance and colour difference with. */
export const SURFACE_LUMA_WEIGHTS = [0.2126, 0.7152, 0.0722] as const;

export const SURFACE_COMPOSITE_VERTEX = `#version 300 es
precision highp float;
precision highp int;
out vec2 vImageUV;
out vec2 vMaterialUV;
uniform int uHasQuad;
uniform vec2 uMaterialQuad[4];
void main() {
  if (uHasQuad == 1) {
    const int indices[6] = int[6](0, 1, 2, 2, 1, 3);
    const vec2 coordinates[4] = vec2[4](vec2(0.0, 1.0), vec2(0.0, 0.0), vec2(1.0, 1.0), vec2(1.0, 0.0));
    int index = indices[gl_VertexID];
    vImageUV = uMaterialQuad[index];
    vMaterialUV = coordinates[index];
    gl_Position = vec4(vImageUV * 2.0 - 1.0, 0.0, 1.0);
    return;
  }
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
  vImageUV = corner;
  vMaterialUV = corner;
}
`;

/**
 * Trilinear sampling of a box-filtered mip chain smooths about twice as wide as the footprint it is asked for, so the
 * footprint is scaled down to make the preview match a picture that was box-shrunk to the same size.
 */
export const MATERIAL_FOOTPRINT_SCALE = 0.55;

const BODY = `precision highp float;
precision highp int;
in vec2 vImageUV;
in vec2 vMaterialUV;
out vec4 outColor;
uniform sampler2D uSource;
uniform sampler2D uMaterial;
uniform sampler2D uMask;
uniform sampler2D uExtraMask;
uniform vec4 uRegion;
uniform float uAmount;
uniform int uHasExtraMask;
uniform int uHasQuad;
uniform vec2 uOutputSize;
uniform int uHasExtraTransform;
uniform mat3 uExtraTransform;
const vec3 LUMA = vec3(${SURFACE_LUMA_WEIGHTS.map(value => value.toFixed(4)).join(", ")});
void main() {
  vec2 imageUV = uHasQuad == 1 ? gl_FragCoord.xy / uOutputSize : vImageUV;
  vec2 roiUV = (imageUV - uRegion.xy) / uRegion.zw;
  vec2 materialUV = uHasQuad == 1 ? vMaterialUV : roiUV;
  // Derivatives need uniform control flow, so they are taken before the region test; the material is filtered over the
  // output pixel's footprint, which keeps a small preview from point-sampling detail a shrunk saved picture averages out.
  vec2 materialDx = dFdx(materialUV) * ${MATERIAL_FOOTPRINT_SCALE.toFixed(3)};
  vec2 materialDy = dFdy(materialUV) * ${MATERIAL_FOOTPRINT_SCALE.toFixed(3)};
  vec4 source = texture(uSource, imageUV);
  vec2 regionEnd = uRegion.xy + uRegion.zw;
  if (any(lessThan(imageUV, uRegion.xy)) || any(greaterThanEqual(imageUV, regionEnd))) {
    outColor = source;
    return;
  }
  vec2 extraUV = uHasExtraTransform == 1 ? (uExtraTransform * vec3(imageUV, 1.0)).xy : imageUV;
  float extra = uHasExtraMask == 1 ? texture(uExtraMask, extraUV).r : 1.0;
#ifdef SKIN_GRAY_CURVE
  vec3 reference = vec3(
    texture(uMaterial, vec2(source.r, 0.5)).r,
    texture(uMaterial, vec2(source.g, 0.5)).r,
    texture(uMaterial, vec2(source.b, 0.5)).r
  );
  vec3 adjusted = clamp(source.rgb + (reference - source.rgb) * uAmount, 0.0, 1.0);
  float mask = texture(uMask, roiUV).r * extra;
  outColor = vec4(mix(source.rgb, adjusted, mask), source.a);
#else
  vec4 material = textureGrad(uMaterial, materialUV, materialDx, materialDy);
  float factor = material.a * uAmount * texture(uMask, roiUV).r * extra;
#ifdef SKIN_OVERLAY
  vec3 low = 2.0 * source.rgb * material.rgb;
  vec3 high = 1.0 - 2.0 * (1.0 - source.rgb) * (1.0 - material.rgb);
  vec3 reference = mix(low, high, step(vec3(0.5), source.rgb));
#else
  vec3 reference = material.rgb;
#endif
#ifdef SKIN_LUMA
  // One lift for all three channels leaves red and blue minus luminance as they were; the lift stops where a channel would clip.
  float lift = dot(reference - source.rgb, LUMA) * factor;
  float room = lift < 0.0 ? -min(source.r, min(source.g, source.b)) : 1.0 - max(source.r, max(source.g, source.b));
  lift = lift < 0.0 ? max(lift, room) : min(lift, room);
  vec3 rgb = factor > 0.01 ? source.rgb + vec3(lift) : source.rgb;
#else
  vec3 rgb = factor > 0.01 ? mix(source.rgb, reference, factor) : source.rgb;
#endif
  outColor = vec4(rgb, source.a);
#endif
}
`;

export function surfaceCompositeFragment(blend: SurfaceCompositeBlend): string {
  switch (blend) {
    case "normal": return "#version 300 es\n" + BODY;
    case "overlay": return "#version 300 es\n#define SKIN_OVERLAY\n" + BODY;
    case "gray-curve": return "#version 300 es\n#define SKIN_GRAY_CURVE\n" + BODY;
    case "luma-normal": return "#version 300 es\n#define SKIN_LUMA\n" + BODY;
    case "luma-overlay": return "#version 300 es\n#define SKIN_OVERLAY\n#define SKIN_LUMA\n" + BODY;
    default: {
      const unreachable: never = blend;
      throw new Error(`skin_surface_composite_blend_${unreachable}`);
    }
  }
}
