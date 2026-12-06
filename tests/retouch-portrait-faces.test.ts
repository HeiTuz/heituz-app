import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createFakeGl } from "./_retouchFakeGl.ts";
import { twoFaceDetection } from "./_retouchTwoFaceFixture.ts";
import { FACE_KEYS, MAX_FACE_INDEX, withFaceValue, type FaceKey } from "../ui/src/lib/retouch/faceKeys.ts";
import { PortraitPipeline } from "../ui/src/lib/retouch/portraitPipeline.ts";
import { buildPortraitMask, packPortraitMasks, portraitFaces, portraitGrid, type PortraitToneParams } from "../ui/src/lib/retouch/portraitTone.ts";
import { DEFAULT_RECIPE, isRecipeNeutral, selectFace, type RetouchRecipe } from "../ui/src/lib/retouch/recipe.ts";
import { RetouchRenderer } from "../ui/src/lib/retouch/renderer.ts";

const TONE_KEYS = ["cheekPlump", "foreheadPlump", "smile", "faceHighlight"] as const satisfies readonly FaceKey[];

/** The recipe after the user gave face `index` the tone values and left it again for face `back`. */
function toned(index: number, values: Partial<Record<FaceKey, number>>, selected = index): RetouchRecipe {
  let recipe = selectFace(DEFAULT_RECIPE, index);
  for (const [key, value] of Object.entries(values)) recipe = { ...recipe, face: withFaceValue(recipe.face, key as FaceKey, value) };
  return selectFace(recipe, selected);
}

const params = (selected: number, over: Partial<PortraitToneParams>): PortraitToneParams => ({ cheekPlump: 0, foreheadPlump: 0, smile: 0, faceHighlight: 0, selected, ...over });

describe("portraitFaces", () => {
  it("is empty for a neutral recipe and lists one face the way the selected-face renderer used to", () => {
    assert.deepEqual(portraitFaces(DEFAULT_RECIPE.face, DEFAULT_RECIPE.otherFaces), []);
    const recipe = toned(0, { cheekPlump: 40, smile: -20 });
    assert.deepEqual(portraitFaces(recipe.face, recipe.otherFaces), [params(0, { cheekPlump: 40, smile: -20 })]);
  });

  it("lists every face with a tone value, lowest index first, whichever face is selected", () => {
    let recipe = toned(2, { faceHighlight: 70 });
    recipe = selectFace(recipe, 0);
    recipe = { ...recipe, face: withFaceValue(recipe.face, "cheekPlump", 30) };
    recipe = selectFace(recipe, 1);
    recipe = { ...recipe, face: withFaceValue(recipe.face, "smile", 50) };
    const expected = [params(0, { cheekPlump: 30 }), params(1, { smile: 50 }), params(2, { faceHighlight: 70 })];
    for (const selected of [0, 1, 2, 3]) {
      const view = selectFace(recipe, selected);
      assert.deepEqual(portraitFaces(view.face, view.otherFaces), expected, `selected ${selected}`);
    }
  });

  it("skips faces that have only warp values, and a face whose tone values were set back to 0", () => {
    const recipe = selectFace({ ...selectFace(DEFAULT_RECIPE, 0), face: withFaceValue(withFaceValue(DEFAULT_RECIPE.face, "eyeSize", 30), "cheekPlump", 20) }, 1);
    assert.deepEqual(portraitFaces(recipe.face, recipe.otherFaces), [params(0, { cheekPlump: 20 })]);
    const warpOnly = selectFace({ ...DEFAULT_RECIPE, face: withFaceValue(DEFAULT_RECIPE.face, "eyeSize", 30) }, 1);
    assert.deepEqual(portraitFaces(warpOnly.face, warpOnly.otherFaces), []);
    assert.deepEqual(portraitFaces(withFaceValue(withFaceValue(DEFAULT_RECIPE.face, "cheekPlump", 20), "cheekPlump", 0)), []);
  });

  it("lets recipe.face own the selected index and stops at MAX_FACE_INDEX", () => {
    const stale = { 0: { ...DEFAULT_RECIPE.face, selected: 0, values: { ...DEFAULT_RECIPE.face.values, smile: 90 } } };
    assert.deepEqual(portraitFaces(withFaceValue(DEFAULT_RECIPE.face, "cheekPlump", 10), stale), [params(0, { cheekPlump: 10 })]);
    const edge = (index: number) => ({ [index]: { ...DEFAULT_RECIPE.face, selected: index, values: { ...DEFAULT_RECIPE.face.values, smile: 10 } } });
    assert.deepEqual(portraitFaces(DEFAULT_RECIPE.face, edge(MAX_FACE_INDEX)).map((face) => face.selected), [MAX_FACE_INDEX]);
    assert.deepEqual(portraitFaces(DEFAULT_RECIPE.face, edge(MAX_FACE_INDEX + 1)), []);
    assert.deepEqual(portraitFaces(DEFAULT_RECIPE.face, edge(-1)), []);
  });
});

describe("neutral recipe and tone passes agree", () => {
  it("a tone value on any face makes the recipe non-neutral and gives that face a pass", () => {
    for (const key of TONE_KEYS) for (const index of [0, 1, 3, MAX_FACE_INDEX]) for (const selected of [0, 1, MAX_FACE_INDEX]) {
      const recipe = toned(index, { [key]: key === "smile" ? -40 : 40 }, selected);
      assert.equal(isRecipeNeutral(recipe), false, `${key} face ${index} selected ${selected}`);
      assert.deepEqual(portraitFaces(recipe.face, recipe.otherFaces).map((face) => face.selected), [index]);
    }
  });

  it("a recipe with a tone pass is never neutral, and one without a tone value or a warp value is neutral", () => {
    for (const key of FACE_KEYS) for (const selected of [0, 1]) {
      const recipe = toned(0, { [key]: 25 }, selected);
      const hasPass = portraitFaces(recipe.face, recipe.otherFaces).length > 0;
      assert.equal(hasPass, (TONE_KEYS as readonly string[]).includes(key), key);
      if (hasPass) assert.equal(isRecipeNeutral(recipe), false, key);
    }
    for (const selected of [0, 1, 2]) {
      const back = toned(1, { cheekPlump: 40 }, selected);
      const cleared = selectFace({ ...selectFace(back, 1), face: withFaceValue(selectFace(back, 1).face, "cheekPlump", 0) }, selected);
      assert.equal(isRecipeNeutral(cleared), true);
      assert.deepEqual(portraitFaces(cleared.face, cleared.otherFaces), []);
    }
  });
});

/** Walks the recorded GL calls: for each draw, the texture bound on the input unit and the one attached as target. */
function drawsOf(fake: ReturnType<typeof createFakeGl>, inputUnit: number): { input: unknown; output: unknown }[] {
  const draws: { input: unknown; output: unknown }[] = [];
  const gl = fake.gl as unknown as Record<string, number>;
  let active = -1;
  let input: unknown;
  let output: unknown;
  for (const call of fake.calls) {
    if (call.name === "activeTexture") active = call.args[0] as number;
    else if (call.name === "bindTexture" && active === gl.TEXTURE0 + inputUnit) input = call.args[1];
    else if (call.name === "framebufferTexture2D") output = call.args[3];
    else if (call.name === "drawArrays") draws.push({ input, output });
  }
  return draws;
}

const maskUploads = (fake: ReturnType<typeof createFakeGl>): Uint8Array[] => fake.callsOf("texImage2D").map((args) => args.at(-1)).filter((data): data is Uint8Array => data instanceof Uint8Array);

describe("portrait pipeline passes", () => {
  it("chains one pass per toned face through two alternating targets and never reads the picture it writes", () => {
    const fake = createFakeGl();
    const base = twoFaceDetection();
    const detection = { ...base, faces: [base.faces[0], base.faces[1], base.faces[1]] };
    const pipeline = new PortraitPipeline(fake.gl, {} as WebGLTexture, {} as WebGLTexture);
    pipeline.setFaces([params(0, { cheekPlump: 10 }), params(1, { smile: 20 }), params(2, { faceHighlight: 30 })], detection);
    const result = pipeline.run(64, 32, null, false);
    const draws = drawsOf(fake, 4);
    assert.equal(draws.length, 3);
    assert.equal(fake.uniformValues("uHasSkin").join(), "0,1,1");
    for (const draw of draws) assert.notEqual(draw.input, draw.output);
    assert.equal(draws[1].input, draws[0].output);
    assert.equal(draws[2].input, draws[1].output);
    assert.equal(draws[2].output, draws[0].output, "two targets, used alternately");
    assert.equal(result, draws[2].output, "the last pass is the result");
  });

  it("frees the second target once fewer than two faces are toned, and keeps both while two are", () => {
    const fake = createFakeGl();
    const detection = twoFaceDetection();
    const pipeline = new PortraitPipeline(fake.gl, {} as WebGLTexture, {} as WebGLTexture);
    const both = [params(0, { cheekPlump: 10 }), params(1, { smile: 20 })];
    pipeline.setFaces(both, detection);
    pipeline.run(64, 32, null, false);
    const [first, second] = drawsOf(fake, 4);
    const deleted = () => fake.callsOf("deleteTexture").map((args) => args[0]);
    assert.equal(deleted().includes(second.output), false);
    pipeline.run(64, 32, null, false);
    assert.equal(deleted().length, 0, "two toned faces reuse both targets");
    pipeline.setFaces([both[0]], detection);
    pipeline.run(64, 32, null, false);
    assert.deepEqual(deleted(), [second.output], "the second target goes, the first stays for the next draw");
    pipeline.run(64, 32, null, false);
    assert.equal(drawsOf(fake, 4).at(-1)?.output, first.output);
  });

  it("starts the first pass from the skin result when there is one, and gives nothing back when no face has a mask", () => {
    const fake = createFakeGl();
    const skin = {} as WebGLTexture;
    const pipeline = new PortraitPipeline(fake.gl, {} as WebGLTexture, {} as WebGLTexture);
    pipeline.setFaces([params(0, { cheekPlump: 10 })], twoFaceDetection());
    pipeline.run(64, 32, skin, false);
    assert.equal(drawsOf(fake, 4)[0].input, skin);
    assert.equal(fake.uniformValues("uHasSkin")[0], 1);
    const none = createFakeGl();
    const empty = new PortraitPipeline(none.gl, {} as WebGLTexture, {} as WebGLTexture);
    empty.setFaces([params(0, { cheekPlump: 10 }), params(5, { smile: 10 })], { ...twoFaceDetection(), segmentation: null });
    assert.equal(empty.run(64, 32, null, false), null);
    assert.equal(drawsOf(none, 4).length, 0);
    const noFace = new PortraitPipeline(none.gl, {} as WebGLTexture, {} as WebGLTexture);
    noFace.setFaces([params(5, { smile: 10 })], twoFaceDetection());
    assert.equal(noFace.run(64, 32, null, false), null);
  });

  it("builds a face's mask once and rebuilds it only for a new detection", () => {
    const fake = createFakeGl();
    const detection = twoFaceDetection();
    const pipeline = new PortraitPipeline(fake.gl, {} as WebGLTexture, {} as WebGLTexture);
    pipeline.setFaces([params(0, { cheekPlump: 10 })], detection);
    pipeline.run(64, 32, null, false);
    pipeline.setFaces([params(0, { cheekPlump: 50 })], detection);
    pipeline.run(64, 32, null, false);
    assert.equal(maskUploads(fake).length, 1);
    pipeline.setFaces([params(0, { cheekPlump: 50 }), params(1, { cheekPlump: 50 })], detection);
    pipeline.run(64, 32, null, false);
    assert.equal(maskUploads(fake).length, 2, "only the new face gets a mask");
    pipeline.setFaces([params(1, { cheekPlump: 50 })], detection);
    pipeline.setFaces([params(0, { cheekPlump: 50 }), params(1, { cheekPlump: 50 })], detection);
    pipeline.run(64, 32, null, false);
    assert.equal(maskUploads(fake).length, 2, "a face that dropped out and came back keeps its mask");
    pipeline.setFaces([], detection);
    pipeline.run(64, 32, null, false);
    pipeline.setFaces([params(0, { cheekPlump: 50 })], detection);
    pipeline.run(64, 32, null, false);
    assert.equal(maskUploads(fake).length, 2, "no tone value at all (compare key held) keeps the masks too");
    pipeline.setFaces([params(0, { cheekPlump: 50 })], { ...detection });
    pipeline.run(64, 32, null, false);
    assert.equal(maskUploads(fake).length, 3, "a new detection object rebuilds");
  });
});

function rendererFixture() {
  const fake = createFakeGl();
  const renderer = RetouchRenderer.create(fake.canvas, { computeWarp: () => null });
  assert.ok(renderer, "the stand-in context builds the renderer");
  renderer.setSource({} as TexImageSource, 64, 32);
  const detection = twoFaceDetection();
  const draw = (recipe: RetouchRecipe) => {
    const before = fake.calls.length;
    renderer.setRecipe(recipe);
    renderer.setWarp(recipe, detection);
    renderer.drawPreview(64, 32);
    return fake.calls.slice(before);
  };
  /** The uAmount values of one draw, in pass order. */
  const amounts = (calls: { name: string; args: unknown[] }[]) => calls
    .filter((call) => call.name === "uniform4f" && (call.args[0] as { uniform?: string } | undefined)?.uniform === "uAmount").map((call) => call.args.slice(1));
  return { fake, draw, amounts, detection };
}

describe("renderer tone passes", () => {
  it("draws face 0's tone when face 1 is selected, with the same input as when face 0 is selected", () => {
    const first = rendererFixture();
    const a = toned(0, { cheekPlump: 60 }, 0);
    const b = selectFace(a, 1);
    assert.equal(b.face.selected, 1);
    assert.equal(b.face.values.cheekPlump, 0, "the value moved to otherFaces");
    const callsA = first.draw(a);
    const maskA = maskUploads(first.fake).slice();
    assert.equal(first.amounts(callsA).length, 1);
    const second = rendererFixture();
    const callsB = second.draw(b);
    assert.deepEqual(second.amounts(callsB), first.amounts(callsA));
    assert.deepEqual(second.amounts(callsB), [[0.6, 0, 0, 0]]);
    const maskB = maskUploads(second.fake);
    assert.equal(maskB.length, 1);
    assert.equal(Buffer.compare(maskB[0], maskA[0]), 0, "the mask is face 0's");
    const grid = portraitGrid(first.detection.original);
    assert.equal(Buffer.compare(maskB[0], packPortraitMasks(buildPortraitMask(first.detection, 0, grid.width, grid.height))), 0);
  });

  it("draws both faces' tone, in face order, from one recipe however the selection is set", () => {
    const base = selectFace(toned(0, { cheekPlump: 60 }, 1), 1);
    const both = { ...base, face: withFaceValue(withFaceValue(base.face, "faceHighlight", 80), "smile", -30) };
    const grid = portraitGrid(twoFaceDetection().original);
    const detection = twoFaceDetection();
    const expectedMasks = [0, 1].map((index) => packPortraitMasks(buildPortraitMask(detection, index, grid.width, grid.height)));
    for (const selected of [0, 1]) {
      const fixture = rendererFixture();
      const calls = fixture.draw(selectFace(both, selected));
      assert.deepEqual(fixture.amounts(calls), [[0.6, 0, 0, 0], [0, 0, -0.3, 0.8]], `selected ${selected}`);
      assert.equal(fixture.fake.uniformValues("uHasSkin").join(), "0,1");
      const uploads = maskUploads(fixture.fake);
      assert.equal(uploads.length, 2);
      uploads.forEach((data, index) => assert.equal(Buffer.compare(data, expectedMasks[index]), 0, `mask ${index}`));
      assert.notEqual(Buffer.compare(uploads[0], uploads[1]), 0, "each face has its own mask");
      const again = fixture.draw(selectFace(both, selected));
      assert.equal(fixture.amounts(again).length, 2);
      assert.equal(maskUploads(fixture.fake).length, 2, "the masks are kept across draws");
    }
  });

  it("runs no tone pass, and builds no pipeline, for a recipe without tone values", () => {
    const fixture = rendererFixture();
    const warpOnly = selectFace({ ...DEFAULT_RECIPE, face: withFaceValue(DEFAULT_RECIPE.face, "eyeSize", 40) }, 1);
    assert.equal(fixture.amounts(fixture.draw(warpOnly)).length, 0);
    assert.equal(fixture.amounts(fixture.draw(DEFAULT_RECIPE)).length, 0);
    assert.equal(maskUploads(fixture.fake).length, 0);
  });
});
