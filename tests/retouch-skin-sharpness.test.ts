import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_SKIN, normalizeSkin, skinActive } from "../ui/src/lib/retouch/skinRecipe.ts";
import {
  SHARPNESS_COMPOSE_SOURCE, SKIN_SHARPNESS_DETAIL_LIMIT, SKIN_SHARPNESS_GAIN, SKIN_SHARPNESS_GRID_WIDTH, SKIN_SHARPNESS_MAX_AREA, SKIN_SHARPNESS_RADIUS, sharpenSkinPixel, skinSharpnessSize, skinSharpnessStep,
} from "../ui/src/lib/retouch/skinSharpness.ts";

it("adds skin sharpness without activating recipes saved before it existed", () => {
  const old = normalizeSkin({ smooth: 17, scope: "face", selected: 1 });
  assert.equal(old.sharpness, 0);
  assert.equal(old.smooth, 17);
  assert.equal(skinActive(DEFAULT_SKIN), false);
  const edited = normalizeSkin({ ...old, sharpness: 45 });
  assert.equal(skinActive(edited), true);
  assert.deepEqual(normalizeSkin(JSON.parse(JSON.stringify(edited))), edited);
  assert.equal(normalizeSkin({ sharpness: 300 }).sharpness, 100);
});

it("keeps zero strength, zero masks and flat detail unchanged", () => {
  assert.deepEqual(sharpenSkinPixel([.2, .5, .8], [.3, .7, .9], [.1, .4, .6], 0, 1), [.2, .5, .8]);
  assert.deepEqual(sharpenSkinPixel([.2, .5, .8], [.3, .7, .9], [.1, .4, .6], 1, 0), [.2, .5, .8]);
  assert.deepEqual(sharpenSkinPixel([.2, .5, .8], [.3, .7, .9], [.3, .7, .9], 1, 1), [.2, .5, .8]);
});

it("passes small detail almost unchanged and bounds large detail, so a hair edge cannot draw a bright band", () => {
  const limit = SKIN_SHARPNESS_DETAIL_LIMIT;
  const small = sharpenSkinPixel([.5, .5, .5], [.51, .49, .5], [.5, .5, .5], 1, 1);
  assert.ok(Math.abs(small[0] - (.5 + SKIN_SHARPNESS_GAIN * .01)) < 2e-4, `small detail ${small[0]}`);
  assert.ok(Math.abs(small[1] - (.5 - SKIN_SHARPNESS_GAIN * .01)) < 2e-4);
  const edge = sharpenSkinPixel([.5, .5, .5], [.9, .1, .5], [.5, .5, .5], 1, 1);
  assert.ok(Math.abs(edge[0] - (.5 + SKIN_SHARPNESS_GAIN * limit)) < 1e-6, `edge detail ${edge[0]}`);
  assert.ok(Math.abs(edge[1] - (.5 - SKIN_SHARPNESS_GAIN * limit)) < 1e-6);
  assert.equal(edge[2], .5);
});

it("clips the enhanced value to the colour range, then mixes by the skin mask", () => {
  const clipped = sharpenSkinPixel([.99, .01, .5], [.9, .1, .5], [.5, .5, .5], 1, 1);
  assert.equal(clipped[0], 1);
  assert.equal(clipped[1], 0);
  const half = sharpenSkinPixel([.6, .2, .5], [.9, .1, .5], [.5, .5, .5], .5, .5);
  const full = sharpenSkinPixel([.6, .2, .5], [.9, .1, .5], [.5, .5, .5], 1, 1);
  for (const index of [0, 1, 2]) assert.ok(Math.abs(half[index] - ([.6, .2, .5][index] + (full[index] - [.6, .2, .5][index]) * .25)) < 1e-12);
});

it("samples on a grid of fixed width, and never on more samples than the picture has", () => {
  assert.deepEqual(skinSharpnessSize(4096, 4096), [1536, 1536]);
  assert.deepEqual(skinSharpnessSize(4096, 1024), [1536, 384]);
  assert.deepEqual(skinSharpnessSize(1536, 2048), [1536, 2048]);
  assert.deepEqual(skinSharpnessSize(768, 1024), [768, 1024]);
  assert.deepEqual(skinSharpnessSize(13, 17), [14, 18]);
  assert.equal(skinSharpnessSize(10, 100), null);
});

it("prints its gain and detail limit in the compose shader and averages the detail over the output pixel", () => {
  assert.ok(SHARPNESS_COMPOSE_SOURCE.includes(SKIN_SHARPNESS_GAIN.toFixed(4)));
  assert.ok(SHARPNESS_COMPOSE_SOURCE.includes(`${SKIN_SHARPNESS_DETAIL_LIMIT.toFixed(4)} * tanh(detail / ${SKIN_SHARPNESS_DETAIL_LIMIT.toFixed(4)})`));
  assert.ok(SHARPNESS_COMPOSE_SOURCE.includes("fwidth(vUv)"));
});

describe("skin sharpness covers the same picture fraction at every resolution", () => {
  it("uses one sampling grid for 1536 and 3072 px wide pictures of the same photo, and the picture's own for a smaller one", () => {
    for (const [w, h] of [[1536, 2048], [3072, 4096]]) assert.deepEqual(skinSharpnessSize(w, h), [SKIN_SHARPNESS_GRID_WIDTH, 2048]);
    assert.deepEqual(skinSharpnessSize(768, 1024), [768, 1024]);
  });

  it("gives the blur step the same fraction of the picture (uv) whatever the source size", () => {
    const steps = [[768, 1024], [1536, 2048], [3072, 4096], [400, 533]].map(([w, h]) => skinSharpnessStep(w, h) as readonly [number, number]);
    for (const step of steps) {
      assert.ok(Math.abs(step[0] - SKIN_SHARPNESS_RADIUS / SKIN_SHARPNESS_GRID_WIDTH) < 1e-12);
      assert.ok(Math.abs(step[1] / step[0] - steps[0][1] / steps[0][0]) < 2e-3);
    }
    assert.equal(skinSharpnessStep(10, 100), null);
  });

  it("does not allocate more grid than the picture has pixels", () => {
    for (const [w, h] of [[13, 17], [64, 64], [400, 533], [768, 1024], [1200, 800], [1535, 2047]]) {
      const size = skinSharpnessSize(w, h) as readonly [number, number];
      assert.ok(size[0] <= w + 1 && size[1] <= h + 1, `${w}x${h} -> ${size}`);
    }
  });

  it("keeps the grid within the area limit and the aspect ratio, and refuses tiny pictures", () => {
    const tall = skinSharpnessSize(1000, 8000) as readonly [number, number];
    assert.ok(tall[0] * tall[1] <= SKIN_SHARPNESS_MAX_AREA * 1.01);
    assert.ok(Math.abs(tall[0] / tall[1] - 1000 / 8000) < 0.01);
    assert.deepEqual(skinSharpnessSize(4096, 1024), [SKIN_SHARPNESS_GRID_WIDTH, 384]);
    assert.equal(skinSharpnessSize(10, 100), null);
    assert.equal(skinSharpnessSize(100, 10), null);
  });
});
