import assert from "node:assert/strict";
import { it } from "node:test";
import { surfaceLumaNormalPixel, surfaceLumaOverlayPixel, surfaceNormalPixel, surfaceOverlayPixel } from "../ui/src/lib/retouch/skinSurfaceComposite.ts";
import { MATERIAL_FOOTPRINT_SCALE, SURFACE_LUMA_WEIGHTS, surfaceCompositeFragment } from "../ui/src/lib/retouch/skinSurfaceCompositeShader.ts";

const luma = (pixel: readonly number[]) => pixel[0] * SURFACE_LUMA_WEIGHTS[0] + pixel[1] * SURFACE_LUMA_WEIGHTS[1] + pixel[2] * SURFACE_LUMA_WEIGHTS[2];

it("composites the material RGB using alpha, amount and both masks", () => {
  const value = surfaceNormalPixel([.2, .4, .6, .35], [.8, .2, .1, .5], { amount: .8, mask: .5, extraMask: .5 });
  const factor = .5 * .8 * .5 * .5;
  assert.ok(Math.abs(value[0] - (.2 + (.8 - .2) * factor)) < 1e-12);
  assert.ok(Math.abs(value[1] - (.4 + (.2 - .4) * factor)) < 1e-12);
  assert.ok(Math.abs(value[2] - (.6 + (.1 - .6) * factor)) < 1e-12);
  assert.equal(value[3], .35);
});

it("leaves the source unchanged at zero amount, zero mask and the factor cutoff", () => {
  const source = [.1, .3, .7, .4] as const;
  const material = [.9, .8, .2, 1] as const;
  assert.equal(surfaceNormalPixel(source, material, { amount: 0, mask: 1 }), source);
  assert.equal(surfaceNormalPixel(source, material, { amount: 1, mask: 0 }), source);
  assert.equal(surfaceNormalPixel(source, material, { amount: .01, mask: 1 }), source);
});

it("clamps amount and uses one when the optional extra mask is absent", () => {
  const source = [.2, .4, .6, .8] as const;
  const material = [.8, .6, .4, .5] as const;
  const value = surfaceNormalPixel(source, material, { amount: 2, mask: .5 });
  for (const [index, expected] of [.35, .45, .55, .8].entries()) assert.ok(Math.abs(value[index] - expected) < 1e-12);
});

it("uses the base channel to select the two overlay branches and keeps alpha", () => {
  const value = surfaceOverlayPixel([.25, .5, .75, .3], [.8, .2, .1, 1], { amount: 1, mask: 1 });
  for (const [index, expected] of [.4, .2, .55, .3].entries()) assert.ok(Math.abs(value[index] - expected) < 1e-12);
});

it("keeps a half-gray overlay neutral and applies the material alpha before mixing", () => {
  const source = [.25, .5, .75, .4] as const;
  assert.deepEqual(surfaceOverlayPixel(source, [.5, .5, .5, 1], { amount: 1, mask: 1 }), source);
  const value = surfaceOverlayPixel(source, [1, 1, 1, .5], { amount: .5, mask: .5, extraMask: .5 });
  for (const [index, expected] of [.265625, .53125, .765625, .4].entries()) assert.ok(Math.abs(value[index] - expected) < 1e-12);
});

it("lifts luminance only: the same change in every channel, so red and blue minus luminance stay put", () => {
  const source = [.78, .55, .45, .6] as const;
  for (const value of [surfaceLumaOverlayPixel(source, [.8, .8, .8, 1], { amount: 1, mask: 1 }), surfaceLumaNormalPixel(source, [.5, .5, .5, 1], { amount: .8, mask: 1 })]) {
    const lift = value[0] - source[0];
    assert.ok(Math.abs(lift) > 1e-3);
    assert.ok(Math.abs(value[1] - source[1] - lift) < 1e-12 && Math.abs(value[2] - source[2] - lift) < 1e-12);
    assert.ok(Math.abs(luma(value) - luma(source) - lift) < 1e-12);
    assert.equal(value[3], source[3]);
  }
});

it("takes the luminance change of the per-channel overlay and of the plain blend, scaled by the factor", () => {
  const source = [.6, .5, .3, 1] as const, material = [.7, .7, .7, 1] as const;
  const colour = surfaceOverlayPixel(source, material, { amount: 1, mask: 1 });
  const lifted = surfaceLumaOverlayPixel(source, material, { amount: 1, mask: 1 });
  assert.ok(Math.abs(luma(lifted) - luma(colour)) < 1e-12);
  const plain = surfaceNormalPixel(source, [.2, .4, .9, 1], { amount: .5, mask: .5 });
  const plainLifted = surfaceLumaNormalPixel(source, [.2, .4, .9, 1], { amount: .5, mask: .5 });
  assert.ok(Math.abs(luma(plainLifted) - luma(plain)) < 1e-12);
});

it("stops the lift where a channel would clip, so the colour stays exact at the extremes", () => {
  const bright = surfaceLumaNormalPixel([.98, .9, .8, 1], [1, 1, 1, 1], { amount: 1, mask: 1 });
  assert.ok(Math.abs(bright[0] - 1) < 1e-12);
  assert.ok(Math.abs(bright[1] - bright[0] - (.9 - .98)) < 1e-12 && Math.abs(bright[2] - bright[0] - (.8 - .98)) < 1e-12);
  const dark = surfaceLumaNormalPixel([.2, .05, .1, 1], [0, 0, 0, 1], { amount: 1, mask: 1 });
  assert.ok(Math.abs(dark[1]) < 1e-12);
  assert.ok(Math.abs(dark[0] - dark[1] - (.2 - .05)) < 1e-12);
});

it("keeps the luminance blends neutral at zero amount, zero mask, half-gray overlay and the factor cutoff", () => {
  const source = [.25, .5, .75, .4] as const;
  assert.equal(surfaceLumaOverlayPixel(source, [.9, .9, .9, 1], { amount: 0, mask: 1 }), source);
  assert.equal(surfaceLumaOverlayPixel(source, [.9, .9, .9, 1], { amount: 1, mask: 0 }), source);
  assert.equal(surfaceLumaNormalPixel(source, [.9, .9, .9, 1], { amount: .01, mask: 1 }), source);
  assert.deepEqual(surfaceLumaOverlayPixel(source, [.5, .5, .5, 1], { amount: 1, mask: 1 }), source);
});

it("builds the luminance blends with the same weights as the mirror and filters the material over the pixel footprint", () => {
  const weights = SURFACE_LUMA_WEIGHTS.map((value) => value.toFixed(4)).join(", ");
  for (const blend of ["luma-normal", "luma-overlay"] as const) {
    const source = surfaceCompositeFragment(blend);
    assert.ok(source.includes("#define SKIN_LUMA") && source.includes(`vec3(${weights})`));
    assert.ok(source.includes("textureGrad(uMaterial") && source.includes(`* ${MATERIAL_FOOTPRINT_SCALE.toFixed(3)}`));
  }
  assert.ok(surfaceCompositeFragment("luma-overlay").includes("#define SKIN_OVERLAY"));
  assert.ok(!surfaceCompositeFragment("luma-normal").includes("#define SKIN_OVERLAY"));
  for (const blend of ["normal", "overlay"] as const) assert.ok(!surfaceCompositeFragment(blend).includes("#define SKIN_LUMA"));
  assert.ok(Math.abs(SURFACE_LUMA_WEIGHTS[0] + SURFACE_LUMA_WEIGHTS[1] + SURFACE_LUMA_WEIGHTS[2] - 1) < 1e-12);
});

// The shader body below is the GPU twin of lumaLift / surfaceLumaOverlayPixel in skinSurfaceComposite.ts: the CPU mirror is
// only worth testing if the shader runs the same lines, so the lines that carry the arithmetic are pinned here one by one.
it("runs the mirror's arithmetic in the shader: the same lift, the same room clamp, the same footprint gradients", () => {
  const luma = surfaceCompositeFragment("luma-normal");
  for (const line of [
    "float lift = dot(reference - source.rgb, LUMA) * factor;",
    "float room = lift < 0.0 ? -min(source.r, min(source.g, source.b)) : 1.0 - max(source.r, max(source.g, source.b));",
    "lift = lift < 0.0 ? max(lift, room) : min(lift, room);",
    "vec3 rgb = factor > 0.01 ? source.rgb + vec3(lift) : source.rgb;",
    "float factor = material.a * uAmount * texture(uMask, roiUV).r * extra;",
  ]) assert.ok(luma.includes(line), line);
  const grad = MATERIAL_FOOTPRINT_SCALE.toFixed(3);
  for (const blend of ["normal", "overlay", "luma-normal", "luma-overlay"] as const) {
    const source = surfaceCompositeFragment(blend);
    assert.ok(source.includes("vec4 material = textureGrad(uMaterial, materialUV, materialDx, materialDy);"), blend);
    assert.ok(source.includes(`vec2 materialDx = dFdx(materialUV) * ${grad};`) && source.includes(`vec2 materialDy = dFdy(materialUV) * ${grad};`), blend);
  }
  assert.ok(surfaceCompositeFragment("normal").includes("vec3 rgb = factor > 0.01 ? mix(source.rgb, reference, factor) : source.rgb;"));
  const overlay = surfaceCompositeFragment("luma-overlay");
  for (const line of [
    "vec3 low = 2.0 * source.rgb * material.rgb;",
    "vec3 high = 1.0 - 2.0 * (1.0 - source.rgb) * (1.0 - material.rgb);",
    "vec3 reference = mix(low, high, step(vec3(0.5), source.rgb));",
  ]) assert.ok(overlay.includes(line), line);
});
