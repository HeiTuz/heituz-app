import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createFakeGl } from "./_retouchFakeGl.ts";
import { schedulePreviewDraw, type PreviewFrameEnv, type PreviewInput, type PreviewTarget } from "../ui/src/components/canvas-mode/retouch/previewDraw.ts";
import { DEFAULT_RECIPE, type RetouchRecipe } from "../ui/src/lib/retouch/recipe.ts";
import { RetouchRenderer } from "../ui/src/lib/retouch/renderer.ts";
import type { WarpMap } from "../ui/src/lib/retouch/warpCache.ts";

const withLegs = (legs: number): RetouchRecipe => ({ ...DEFAULT_RECIPE, body: { ...DEFAULT_RECIPE.body, legs } });
const inputOf = (recipe: RetouchRecipe): PreviewInput => ({ recipe, detection: null, skinPack: null, clip: 0, gradeRange: null });

/** Animation frames the test fires by hand, so "the same frame" is exact and nothing waits on a clock. */
function frames() {
  const pending = new Map<number, () => void>();
  let next = 1;
  return {
    requestFrame(callback: () => void) { pending.set(next, callback); return next++; },
    cancelFrame(handle: number) { pending.delete(handle); },
    fire() { const callbacks = [...pending.values()]; pending.clear(); for (const callback of callbacks) callback(); },
    get pending() { return pending.size; },
  };
}

/** A renderer that builds its warp map on the first read after setWarp, like the real one, and counts reads and builds. */
function countingTarget() {
  const stats = { reads: 0, builds: 0, draws: [] as [number, number][] };
  let stale = false;
  const target: PreviewTarget = {
    setRecipe() {}, setSkin() {}, setClip() {}, setRange() {},
    setWarp() { stale = true; },
    drawPreview(width, height) { stats.draws.push([width, height]); },
    get outputHeight() {
      stats.reads += 1;
      if (stale) { stats.builds += 1; stale = false; }
      return 200;
    },
    get sourceHeight() { return 100; },
  };
  return { target, stats };
}

function envOver(clock: ReturnType<typeof frames>, scales: number[]): PreviewFrameEnv {
  return { requestFrame: clock.requestFrame, cancelFrame: clock.cancelFrame, setOutputScale: (scale) => scales.push(scale), bufferSize: () => ({ width: 50, height: 100 }) };
}

describe("preview draw scheduling", () => {
  it("reads the output height only inside the frame: ten commits before it cost one build", () => {
    const clock = frames();
    const { target, stats } = countingTarget();
    const scales: number[] = [];
    let cancel = () => {};
    for (let i = 1; i <= 10; i += 1) {
      cancel();   // what the effect's cleanup does before the next commit
      cancel = schedulePreviewDraw(target, inputOf(withLegs(i / 20)), envOver(clock, scales));
    }
    assert.deepEqual({ reads: stats.reads, builds: stats.builds, draws: stats.draws.length, frames: clock.pending }, { reads: 0, builds: 0, draws: 0, frames: 1 });
    clock.fire();
    assert.equal(stats.builds, 1, "one map for ten commits");
    assert.deepEqual(stats.draws, [[50, 100]]);
    assert.deepEqual(scales, [2]);
  });

  it("builds one map per frame when commits arrive frame by frame", () => {
    const clock = frames();
    const { target, stats } = countingTarget();
    for (let frame = 0; frame < 3; frame += 1) {
      schedulePreviewDraw(target, inputOf(withLegs(frame / 10)), envOver(clock, []));
      clock.fire();
    }
    assert.equal(stats.builds, 3);
    assert.equal(stats.draws.length, 3);
  });

  it("draws nothing for a frame that was cancelled", () => {
    const clock = frames();
    const { target, stats } = countingTarget();
    schedulePreviewDraw(target, inputOf(DEFAULT_RECIPE), envOver(clock, []))();
    clock.fire();
    assert.deepEqual({ reads: stats.reads, draws: stats.draws.length }, { reads: 0, draws: 0 });
  });
});

describe("preview draw scheduling over the real renderer", () => {
  it("calls the warp computer once for ten commits in one frame, and the draw sees the last recipe", () => {
    const fake = createFakeGl();
    const calls: RetouchRecipe[] = [];
    const renderer = RetouchRenderer.create(fake.canvas, {
      computeWarp: (recipe): WarpMap => { calls.push(recipe); return { data: new Float32Array(4 * 4 * 2), width: 4, height: 4, heightScale: 1 }; },
    });
    assert.ok(renderer, "the stand-in context builds the renderer");
    renderer.setSource({} as TexImageSource, 64, 64);
    const clock = frames();
    const scales: number[] = [];
    let cancel = () => {};
    for (let i = 1; i <= 10; i += 1) {
      cancel();
      cancel = schedulePreviewDraw(renderer, inputOf(withLegs(i / 20)), { ...envOver(clock, scales), bufferSize: () => ({ width: 64, height: 64 }) });
    }
    assert.equal(calls.length, 0, "no map is built before the frame");
    clock.fire();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.legs, 0.5, "built from the last commit");
    assert.deepEqual(scales, [1]);
  });
});

describe("preview draw wiring", () => {
  it("the GPU hook schedules through the helper and never reads outputHeight in its commit", () => {
    const source = readFileSync("ui/src/components/canvas-mode/retouch/useRetouchGpu.ts", "utf8");
    const start = source.indexOf("function usePreviewDraw");
    const body = source.slice(start, source.indexOf("\n}\n", start));
    assert.match(body, /schedulePreviewDraw\(renderer,/);
    assert.doesNotMatch(body, /outputHeight/);
  });
});
