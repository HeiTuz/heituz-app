import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFakeGl } from "./_retouchFakeGl.ts";
import type { DetectionResult } from "../ui/src/lib/retouch/detectTypes.ts";
import { DEFAULT_RECIPE, type RetouchRecipe } from "../ui/src/lib/retouch/recipe.ts";
import { RetouchRenderer } from "../ui/src/lib/retouch/renderer.ts";
import { WARP_UNRELATED_RECIPE_KEYS, WarpCache, warpInputKey, type WarpMap } from "../ui/src/lib/retouch/warpCache.ts";
import { withFaceValue } from "../ui/src/lib/retouch/faceKeys.ts";
import { selectFace } from "../ui/src/lib/retouch/recipe.ts";
import { composeRecipeWarp } from "../ui/src/lib/retouch/warpMap.ts";
import { maxShiftBetween, twoFaceDetection } from "./_retouchTwoFaceFixture.ts";

const withBody = (patch: Partial<RetouchRecipe["body"]>): RetouchRecipe => ({ ...DEFAULT_RECIPE, body: { ...DEFAULT_RECIPE.body, ...patch } });

function detection(imageId = "photo"): DetectionResult {
  return { imageId, original: { width: 100, height: 100 }, input: { width: 100, height: 100 }, kinds: ["face"], faces: [], poses: null, segmentation: null };
}

/** A computer that records every call and hands back a distinct small map each time. */
function countingComputer() {
  const calls: { recipe: RetouchRecipe; result: DetectionResult | null }[] = [];
  const maps: WarpMap[] = [];
  const compute = (recipe: RetouchRecipe, result: DetectionResult | null): WarpMap => {
    calls.push({ recipe, result });
    const map = { data: new Float32Array(4 * 4 * 2), width: 4, height: 4, heightScale: 1 };
    maps.push(map);
    return map;
  };
  return { calls, maps, compute };
}

describe("warp memo key", () => {
  it("is the same for equal content in different objects and ignores the sliders that cannot move the warp", () => {
    const base = warpInputKey(DEFAULT_RECIPE, null);
    assert.equal(warpInputKey(structuredClone(DEFAULT_RECIPE), null), base);
    const unrelated: RetouchRecipe = {
      ...DEFAULT_RECIPE,
      color: { ...DEFAULT_RECIPE.color, exposure: 1 },
      skin: { ...DEFAULT_RECIPE.skin, smooth: 40, selected: 1 },
      locals: [],
    };
    assert.equal(warpInputKey(unrelated, null), base);
  });

  it("changes with every part composeWarp reads: body, face (values, right, selected), strokes and the detection", () => {
    const base = warpInputKey(DEFAULT_RECIPE, null);
    const variants: [string, RetouchRecipe][] = [
      ["body", withBody({ legs: 0.3 })],
      ["face value", { ...DEFAULT_RECIPE, face: { ...DEFAULT_RECIPE.face, values: { ...DEFAULT_RECIPE.face.values, eyeSize: 20 } } }],
      ["face right", { ...DEFAULT_RECIPE, face: { ...DEFAULT_RECIPE.face, right: { eyeSize: 5 } } }],
      ["face selected", { ...DEFAULT_RECIPE, face: { ...DEFAULT_RECIPE.face, selected: 1 } }],
      ["stroke", { ...DEFAULT_RECIPE, brush: [{ mode: "push", radius: 0.1, strength: 1, aspect: 1, points: [{ x: 0.5, y: 0.5 }] }] }],
      ["stroke point", { ...DEFAULT_RECIPE, brush: [{ mode: "push", radius: 0.1, strength: 1, aspect: 1, points: [{ x: 0.5, y: 0.6 }] }] }],
    ];
    const keys = new Set([base]);
    for (const [name, recipe] of variants) {
      const key = warpInputKey(recipe, null);
      assert.ok(!keys.has(key), `${name} must change the key`);
      keys.add(key);
    }
    assert.notEqual(warpInputKey(DEFAULT_RECIPE, detection()), base);
  });

  it("includes a recipe field it has never heard of, so per-face values added later cannot go missing", () => {
    const base = warpInputKey(DEFAULT_RECIPE, null);
    const future = { ...DEFAULT_RECIPE, otherFaces: { 1: { eyeSize: 10 } }, selectedFace: 1 } as unknown as RetouchRecipe;
    const moved = { ...DEFAULT_RECIPE, otherFaces: { 1: { eyeSize: 11 } }, selectedFace: 1 } as unknown as RetouchRecipe;
    assert.notEqual(warpInputKey(future, null), base);
    assert.notEqual(warpInputKey(moved, null), warpInputKey(future, null));
    for (const name of WARP_UNRELATED_RECIPE_KEYS) assert.ok(name in DEFAULT_RECIPE, `${name} is a real recipe field`);
  });

  it("tells detection results apart by object, not by image id, and keeps NaN and Infinity apart from numbers and each other", () => {
    const first = detection("same");
    const grown = { ...first, kinds: ["face", "segmentation"] } as DetectionResult;
    assert.equal(warpInputKey(DEFAULT_RECIPE, first), warpInputKey(DEFAULT_RECIPE, first));
    assert.notEqual(warpInputKey(DEFAULT_RECIPE, first), warpInputKey(DEFAULT_RECIPE, grown));
    const keys = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0].map((legs) => warpInputKey(withBody({ legs }), null));
    assert.equal(new Set(keys).size, 4);
  });
});

describe("warp key coverage", () => {
  it("never excludes a top-level recipe field that composeRecipeWarp actually reads", () => {
    // A recipe with real values in every part composeWarp uses, so the real composeWarp path runs (not the early null return).
    const recipe: RetouchRecipe = {
      ...DEFAULT_RECIPE,
      body: { ...DEFAULT_RECIPE.body, legs: 0.3 },
      face: { ...DEFAULT_RECIPE.face, values: { ...DEFAULT_RECIPE.face.values, eyeSize: 20 }, selected: 1 },
      brush: [{ mode: "push", radius: 0.1, strength: 1, aspect: 1, points: [{ x: 0.5, y: 0.5 }] }],
    };
    const read = new Set<string>();
    const watched = new Proxy(recipe, {
      get(target, property, receiver) {
        if (typeof property === "string") read.add(property);
        return Reflect.get(target, property, receiver);
      },
    });
    assert.ok(composeRecipeWarp(watched, detection()), "the fixture drives composeWarp to a real map");
    assert.ok(read.size > 0, "the watcher saw the reads");
    for (const name of ["body", "face", "brush"]) assert.ok(read.has(name), `${name} is read`);
    for (const name of read) {
      assert.ok(!WARP_UNRELATED_RECIPE_KEYS.includes(name), `composeRecipeWarp reads recipe.${name}, so it must not be on the exclusion list`);
      assert.notEqual(
        warpInputKey({ ...recipe, [name]: Array.isArray(recipe[name as keyof RetouchRecipe]) ? [] : { ...(recipe[name as keyof RetouchRecipe] as object), __probe: 1 } } as RetouchRecipe, null),
        warpInputKey(recipe, null),
        `a change inside recipe.${name} changes the key`,
      );
    }
  });
});

describe("warp cache with per-face values", () => {
  it("recomputes when only face 2's value changes, and the new map really differs on face 2", () => {
    const two = twoFaceDetection();
    const first = withFaceValue(selectFace(DEFAULT_RECIPE, 0).face, "faceWidth", 100);
    const faceOne: RetouchRecipe = { ...selectFace(DEFAULT_RECIPE, 0), face: first };
    // Face 1 stays selected and untouched; only the stored value of face 2 (otherFaces[1]) moves.
    const withSecond = (value: number): RetouchRecipe => selectFace(
      { ...selectFace(faceOne, 1), face: withFaceValue(selectFace(faceOne, 1).face, "faceWidth", value) }, 0);
    const cache = new WarpCache();
    const a = cache.resolve(withSecond(-40), two);
    assert.ok(a);
    assert.equal(cache.resolve(withSecond(-40), two), a, "same values, same map");
    const b = cache.resolve(withSecond(-80), two);
    assert.ok(b);
    assert.notEqual(b, a);
    assert.deepEqual(cache.stats, { computes: 2, hits: 1 });
    const rightA = maxShiftBetween(a, 0.5, 1), rightB = maxShiftBetween(b, 0.5, 1);
    assert.ok(rightA > 1 && rightB > rightA, `face 2 moved ${rightA} then ${rightB} px`);
    assert.equal(maxShiftBetween(a, 0, 0.5), maxShiftBetween(b, 0, 0.5), "face 1 did not change");
  });

  it("recomputes when only the selected face index changes", () => {
    const base = withBody({ legs: 0 });
    assert.notEqual(warpInputKey(selectFace(base, 1), null), warpInputKey(base, null));
  });
});

describe("warp cache", () => {
  it("builds once while the inputs stay the same and again as soon as one changes", () => {
    const counting = countingComputer();
    const cache = new WarpCache(counting.compute);
    const result = detection();
    const first = cache.resolve(DEFAULT_RECIPE, result);
    for (let i = 0; i < 5; i += 1) assert.equal(cache.resolve(structuredClone(DEFAULT_RECIPE), result), first);
    assert.equal(counting.calls.length, 1);
    assert.deepEqual(cache.stats, { computes: 1, hits: 5 });
    const moved = cache.resolve(withBody({ legs: 0.2 }), result);
    assert.notEqual(moved, first);
    assert.equal(counting.calls.length, 2);
    cache.resolve(DEFAULT_RECIPE, detection());
    assert.equal(counting.calls.length, 3, "a new detection result is a new input");
  });

  it("does not remember a build that threw", () => {
    let fail = true;
    const cache = new WarpCache(() => {
      if (fail) throw new Error("boom");
      return null;
    });
    assert.throws(() => cache.resolve(DEFAULT_RECIPE, null), /boom/);
    fail = false;
    assert.equal(cache.resolve(DEFAULT_RECIPE, null), null);
    assert.equal(cache.stats.computes, 1);
  });

  it("hashes a map's field key once", () => {
    const cache = new WarpCache();
    const map = composeRecipeWarp(withBody({ legs: 0.2 }), null);
    assert.ok(map);
    const key = cache.fieldKey(map);
    assert.equal(cache.fieldKey(map), key);
    assert.match(key, /^256x512:[0-9a-f]{8}$/);
  });
});

function rendererFixture() {
  const fake = createFakeGl();
  const counting = countingComputer();
  const renderer = RetouchRenderer.create(fake.canvas, { computeWarp: counting.compute });
  assert.ok(renderer, "the stand-in context builds the renderer");
  renderer.setSource({} as TexImageSource, 64, 64);
  const warpUploads = () => fake.callsOf("texImage2D").filter((args) => args[2] === (fake.gl as unknown as Record<string, number>).RG32F);
  return { fake, counting, renderer, warpUploads };
}

describe("renderer warp", () => {
  it("builds no map on zoom, resize or redraw while the recipe and detection are unchanged", () => {
    const { counting, renderer, warpUploads } = rendererFixture();
    const recipe = withBody({ legs: 0.2 });
    const result = detection();
    renderer.setWarp(recipe, result);
    renderer.drawPreview(100, 100);
    assert.equal(counting.calls.length, 1);
    assert.equal(warpUploads().length, 1);
    // What the preview effect does on every zoom or layout change: push the same recipe again, then draw at a new size.
    for (const size of [120, 140, 90, 200]) {
      renderer.setRecipe(recipe);
      renderer.setWarp({ ...recipe }, result);
      renderer.drawPreview(size, size);
    }
    assert.equal(counting.calls.length, 1, "composeWarp ran once in total");
    assert.equal(warpUploads().length, 1, "the texture was uploaded once in total");
    assert.equal(renderer.outputHeight, 64);
    assert.equal(counting.calls.length, 1);
  });

  it("folds ten setWarp calls between two draws into one build, made from the last inputs", () => {
    const { counting, renderer } = rendererFixture();
    const result = detection();
    renderer.setWarp(DEFAULT_RECIPE, result);
    renderer.drawPreview(100, 100);
    counting.calls.length = 0;
    for (let i = 1; i <= 10; i += 1) renderer.setWarp(withBody({ legs: i / 20 }), result);
    assert.equal(counting.calls.length, 0, "setWarp only marks the warp stale");
    renderer.drawPreview(100, 100);
    assert.equal(counting.calls.length, 1);
    assert.equal(counting.calls[0].recipe.body.legs, 0.5);
    renderer.drawPreview(100, 100);
    assert.equal(counting.calls.length, 1, "a second draw of the same state builds nothing");
  });

  it("uses one map for the preview and for renderFull, and renderFull sees a recipe set after the last preview", () => {
    const { counting, renderer, warpUploads } = rendererFixture();
    const result = detection();
    renderer.setWarp(withBody({ legs: 0.2 }), result);
    renderer.drawPreview(100, 100);
    renderer.renderFull();
    assert.equal(counting.calls.length, 1, "the export did not rebuild the preview's map");
    const uploaded = warpUploads().map((args) => args[8]);
    assert.equal(uploaded.length, 1);
    assert.equal(uploaded[0], counting.maps[0].data);
    renderer.setWarp(withBody({ legs: 0.4 }), result);
    renderer.renderFull();
    assert.equal(counting.calls.length, 2, "renderFull builds from the newest inputs");
    assert.equal(counting.calls[1].recipe.body.legs, 0.4);
    assert.equal(warpUploads().at(-1)?.[8], counting.maps[1].data);
  });

  it("builds on every outputHeight read that follows a setWarp, and once when it is read after the whole burst", () => {
    // The order the preview effect uses today: setRecipe, setWarp, outputHeight, then one draw in the next frame.
    const first = rendererFixture();
    const result = detection();
    for (let i = 1; i <= 10; i += 1) {
      first.renderer.setRecipe(DEFAULT_RECIPE);
      first.renderer.setWarp(withBody({ legs: i / 20 }), result);
      void first.renderer.outputHeight;
    }
    first.renderer.drawPreview(100, 100);
    assert.equal(first.counting.calls.length, 10, "reading the height between setWarp calls builds each time");
    // The order that lets the fold work: the height is read once, after the last setWarp.
    const second = rendererFixture();
    for (let i = 1; i <= 10; i += 1) {
      second.renderer.setRecipe(DEFAULT_RECIPE);
      second.renderer.setWarp(withBody({ legs: i / 20 }), result);
    }
    void second.renderer.outputHeight;
    second.renderer.drawPreview(100, 100);
    assert.equal(second.counting.calls.length, 1);
    assert.equal(second.counting.calls[0].recipe.body.legs, 0.5);
  });

  it("answers outputHeight from the newest recipe without a draw in between", () => {
    const fake = createFakeGl();
    const renderer = RetouchRenderer.create(fake.canvas, { computeWarp: (recipe) => composeRecipeWarp(recipe, null) });
    assert.ok(renderer);
    renderer.setSource({} as TexImageSource, 100, 200);
    renderer.setWarp(DEFAULT_RECIPE, null);
    assert.equal(renderer.outputHeight, 200);
    renderer.setWarp(withBody({ legs: 1 }), null);
    assert.ok(renderer.outputHeight > 200, "the stretched height is visible straight after setWarp");
  });

  it("switches the warp off and on again, uploading a map only when it is a new one", () => {
    const fake = createFakeGl();
    const maps = new Map<number, WarpMap>();
    const renderer = RetouchRenderer.create(fake.canvas, {
      computeWarp: (recipe) => {
        if (recipe.body.legs === 0) return null;
        const map = { data: new Float32Array(4 * 4 * 2), width: 4, height: 4, heightScale: 1 };
        maps.set(recipe.body.legs, map);
        return map;
      },
    });
    assert.ok(renderer);
    renderer.setSource({} as TexImageSource, 64, 64);
    const uploads = () => fake.callsOf("texImage2D").filter((args) => args[2] === (fake.gl as unknown as Record<string, number>).RG32F).length;
    const draw = (legs: number) => {
      renderer.setWarp(withBody({ legs }), null);
      renderer.drawPreview(100, 100);
    };
    draw(0);
    assert.equal(fake.uniformValues("uWarpEnabled").at(-1), 0);
    assert.equal(uploads(), 0);
    draw(0.2);
    assert.equal(fake.uniformValues("uWarpEnabled").at(-1), 1);
    assert.equal(uploads(), 1);
    draw(0);
    assert.equal(fake.uniformValues("uWarpEnabled").at(-1), 0);
    draw(0.2);
    assert.equal(fake.uniformValues("uWarpEnabled").at(-1), 1);
    assert.equal(uploads(), 2, "the map built after the pause is a new object, so it is uploaded again");
  });

  it("rebuilds when the detection result is a new object", () => {
    const { counting, renderer } = rendererFixture();
    renderer.setWarp(DEFAULT_RECIPE, detection());
    renderer.drawPreview(100, 100);
    renderer.setWarp(DEFAULT_RECIPE, detection());
    renderer.drawPreview(100, 100);
    assert.equal(counting.calls.length, 2);
  });
});
