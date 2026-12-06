// What the skin pipelines ask of the GPU, read off the stand-in WebGL context: the blend each texture direction compiles,
// the mip chain of the pore material and the sharpness blur step. The CPU mirrors and the shader strings are tested elsewhere;
// these pin the connection between them and the pipeline, which a refactor or a merge could silently drop.
import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_SKIN } from "../ui/src/lib/retouch/skinRecipe.ts";
import { SkinPipeline } from "../ui/src/lib/retouch/skinPipeline.ts";
import { skinSharpnessSize, skinSharpnessStep } from "../ui/src/lib/retouch/skinSharpness.ts";
import { SkinTexturePipeline } from "../ui/src/lib/retouch/skinTexturePipeline.ts";
import type { SkinPack } from "../ui/src/lib/retouch/skinPack.ts";
import type { SkinTexturePack } from "../ui/src/lib/retouch/skinTexturePack.ts";
import { createFakeGl } from "./_retouchFakeGl.ts";

const texturePack = (): SkinTexturePack => ({
  width: 4,
  height: 4,
  extraMask: new Uint8Array(64),
  faces: [{ region: { left: 0.1, top: 0.1, width: 0.5, height: 0.5 }, mask: new Uint8Array(64), poreMask: new Uint8Array(64) }],
});

/** Runs one texture pass at the given slider value and reports what it compiled and how it set up the pore material. */
function textureRun(amount: number) {
  const fake = createFakeGl();
  const pipeline = new SkinTexturePipeline(fake.gl, {} as WebGLTexture);
  pipeline.setPack(texturePack());
  const source = {} as WebGLTexture;
  const result = pipeline.run({ source, width: 64, height: 32, amount, warp: false, field: null });
  const composites = fake.callsOf("shaderSource").map((args) => String(args[1])).filter((text) => text.includes("textureGrad(uMaterial"));
  const mipmapFilter = fake.callsOf("texParameteri").filter((args) => args[2] === (fake.gl as unknown as { LINEAR_MIPMAP_LINEAR: number }).LINEAR_MIPMAP_LINEAR);
  return { composites, mipmaps: fake.callsOf("generateMipmap").length, mipmapFilter: mipmapFilter.length, changed: result !== source };
}

it("draws a positive texture as a luminance overlay of a mip-mapped pore material, filtered over the pixel footprint", () => {
  const run = textureRun(60);
  assert.ok(run.changed);
  assert.equal(run.composites.length, 1);
  assert.ok(run.composites[0].includes("#define SKIN_LUMA") && run.composites[0].includes("#define SKIN_OVERLAY"));
  assert.equal(run.mipmaps, 1, "the pore material is uploaded with a mip chain, and nothing else is");
  assert.equal(run.mipmapFilter, 1, "the composite samples the material with the mip filter");
});

it("draws a negative texture as a plain luminance blend of the smoothed skin, without a mip chain", () => {
  const run = textureRun(-60);
  assert.ok(run.changed);
  assert.equal(run.composites.length, 1);
  assert.ok(run.composites[0].includes("#define SKIN_LUMA") && !run.composites[0].includes("#define SKIN_OVERLAY"));
  assert.equal(run.mipmaps, 0);
  assert.equal(run.mipmapFilter, 0);
});

function skinPack(): SkinPack {
  const plane = () => new Uint8Array(64);
  return { width: 4, height: 4, mask: plane(), mask2: plane(), mask3: plane(), fix: plane(), faceWidth: 0.4, mean: [0.5, 0.5, 0.5], circleRatio: 1, mouthOpen: false };
}

/** The uStep values one sharpness render sets on the blur guide pass, and the size of the texture it blurs. */
function sharpnessStep(fullWidth: number, fullHeight: number) {
  const fake = createFakeGl();
  const pipeline = new SkinPipeline(fake.gl, {} as WebGLTexture, {} as WebGLTexture);
  pipeline.setPack(skinPack());
  pipeline.run(64, 32, { ...DEFAULT_SKIN, sharpness: 50 }, false, fullWidth, fullHeight);
  const steps = fake.callsOf("uniform2f").filter((args) => (args[0] as { uniform?: string } | undefined)?.uniform === "uStep");
  return steps.map((args) => [args[1], args[2]]);
}

it("measures the sharpness blur step on the band grid, not on the size of the texture it is drawn into", () => {
  for (const [width, height] of [[768, 1024], [1000, 1335], [3000, 2001], [1600, 4100]] as const) {
    const expected = skinSharpnessStep(width, height)!;
    const steps = sharpnessStep(width, height);
    assert.deepEqual(steps, [[expected[0], expected[1]]], `${width}x${height}`);
    const size = skinSharpnessSize(width, height)!;
    if (size[0] !== Math.round(10 / expected[0]) || size[1] !== Math.round(10 / expected[1])) {
      assert.notDeepEqual(steps[0], [10 / size[0], 10 / size[1]], `${width}x${height} does not take its step from the texture size`);
    }
  }
});
