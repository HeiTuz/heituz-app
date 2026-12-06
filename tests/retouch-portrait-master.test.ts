import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RECIPE, readRecipe, selectFace, type RetouchRecipe } from "../ui/src/lib/retouch/recipe";
import { FACE_KEYS, withFaceValue } from "../ui/src/lib/retouch/faceKeys";
import { SKIN_SUPPORTED_KEYS } from "../ui/src/lib/retouch/skinRecipe";
import { portraitMasterKey, withPortraitMaster } from "../ui/src/lib/retouch/portraitMaster";
import { resetPanelRecipe } from "../ui/src/components/canvas-mode/retouch/retouchPanelModel";
import { createLocalAdjustment } from "../ui/src/lib/retouch/localRecipe";

test("portrait master restores the retained baseline after zero and partial strength", () => {
  const baseline = readRecipe({ skin: { sharpness: 25 }, face: {
    values: { faceWidth: -40 }, unlinked: ["faceWidth"], right: { faceWidth: 60 },
  }, body: { torso: 0.1 }, color: { temperature: 12, tint: 0, exposure: 0, contrast: 0, brightness: 0, saturation: 0 } });
  const half = withPortraitMaster(baseline, 50);
  assert.equal(half.skin.sharpness, 13);
  assert.equal(half.face.values.faceWidth, -20);
  assert.equal(half.face.right.faceWidth, 30);
  assert.equal(half.body.torso, 0.05);
  assert.equal(half.color, baseline.color);
  assert.equal(half.face.unlinked, baseline.face.unlinked);
  const zero = withPortraitMaster(baseline, 0);
  assert.equal(zero.skin.sharpness, 0);
  assert.equal(zero.face.values.faceWidth, 0);
  assert.equal(zero.body.torso, 0);
  assert.equal(withPortraitMaster(baseline, 100), baseline);
  assert.equal(baseline.skin.sharpness, 25);
});

test("portrait panel reset also clears hidden legacy adjustments and preserves photo color and masks", () => {
  const baseline = readRecipe({ skin: { sharpness: 25, acne: 40 }, face: { values: { temple: 18 } },
    body: { torso: 0.1 }, brush: [{ mode: "push", points: [{ x: 0.5, y: 0.5 }], size: 0.1, strength: 0.5 }] });
  const result = resetPanelRecipe(baseline, "portrait");
  assert.equal(result.skin.sharpness, 0);
  assert.equal(result.skin.acne, 0);
  assert.equal(result.face.values.temple, 0);
  assert.equal(result.body.torso, 0);
  assert.deepEqual(result.brush, []);
  assert.equal(result.color, baseline.color);
  assert.equal(result.locals, baseline.locals);
});

test("master restoration preserves intervening global edits and detected body boundaries", () => {
  const baseline = readRecipe({ skin: { sharpness: 25 } });
  const zero = withPortraitMaster(baseline, 0);
  const edited = { ...zero, color: { ...zero.color, exposure: 1.2 }, body: { ...zero.body, neck: 0.18 } };
  assert.equal(portraitMasterKey(edited), portraitMasterKey(zero));
  const restored = withPortraitMaster(baseline, 100, edited);
  assert.equal(restored.skin.sharpness, 25);
  assert.equal(restored.color.exposure, 1.2);
  assert.equal(restored.body.neck, 0.18);
});

test("global panel reset clears every global section while retaining portrait and local work", () => {
  const baseline = readRecipe({ skin: { sharpness: 25 }, locals: [createLocalAdjustment("linear", "mask-a")],
    color: { temperature: 12, tint: 0, exposure: 1, contrast: 0, brightness: 0, saturation: 0 },
    levels: { rgb: { inBlack: 0.1, gamma: 1, inWhite: 1, outBlack: 0, outWhite: 1 } },
    curves: { rgb: [{ x: 0, y: 0.1 }, { x: 1, y: 1 }] }, grade: { hsl: { red: { hue: 17 } } } });
  const result = resetPanelRecipe(baseline, "color");
  assert.equal(result.color.temperature, 0);
  assert.equal(result.color.exposure, 0);
  assert.equal(result.levels.rgb.inBlack, 0);
  assert.equal(result.curves.rgb[0]?.y, 0);
  assert.equal(result.grade.hsl.red.hue, 0);
  assert.equal(result.skin, baseline.skin);
  assert.equal(result.locals, baseline.locals);
});

// ---- every face goes down with the master (P3-H; owner question 6.3 answered "all faces" by the orchestrator) ----------------

/** Face 0 (selected) and face 1 both carry values, a split side and a width baseline. */
function twoFaces(): RetouchRecipe {
  let recipe: RetouchRecipe = { ...DEFAULT_RECIPE, skin: { ...DEFAULT_RECIPE.skin, sharpness: 40 } };
  recipe = { ...recipe, face: { ...withFaceValue(recipe.face, "faceWidth", 60, "both"), unlinked: ["faceWidth"], right: { faceWidth: 20 },
    faceWidthBaseline: { left: { value: 60, version: 3 }, right: { value: 20, version: 3 } } } };
  recipe = selectFace(recipe, 1);
  recipe = { ...recipe, face: { ...withFaceValue(recipe.face, "jaw", -30, "both"), right: { jaw: 10 },
    faceWidthBaseline: { left: { value: -30, version: 3 }, right: { value: 10, version: 3 } } } };
  return selectFace(recipe, 0);
}

test("the master slider takes every face down with it, and back up from the baseline", () => {
  const baseline = twoFaces();
  assert.equal(baseline.otherFaces?.[1]?.values.jaw, -30, "the fixture holds a second face");
  const half = withPortraitMaster(baseline, 50);
  assert.equal(half.face.values.faceWidth, 30);
  assert.equal(half.face.right.faceWidth, 10);
  assert.deepEqual(half.face.faceWidthBaseline, { left: { value: 30, version: 3 }, right: { value: 10, version: 3 } });
  assert.equal(half.otherFaces?.[1]?.values.jaw, -15, "the other face is halved too");
  assert.equal(half.otherFaces?.[1]?.right.jaw, 5);
  assert.deepEqual(half.otherFaces?.[1]?.faceWidthBaseline, { left: { value: -15, version: 3 }, right: { value: 5, version: 3 } });
  assert.equal(half.otherFaces?.[1]?.selected, 1, "what is not an amount stays");
  const zero = withPortraitMaster(baseline, 0);
  assert.equal(zero.otherFaces?.[1]?.values.jaw, 0);
  assert.equal(zero.otherFaces?.[1]?.faceWidthBaseline, undefined);
  assert.equal(baseline.otherFaces?.[1]?.values.jaw, -30, "the baseline is not touched");
  const restored = withPortraitMaster(baseline, 100, zero);
  assert.equal(restored.otherFaces?.[1]?.values.jaw, -30);
  assert.equal(restored.face.values.faceWidth, 60);
});

test("the master sees a change made only to another face", () => {
  const baseline = twoFaces();
  const sameKey = portraitMasterKey(baseline);
  assert.equal(portraitMasterKey({ ...baseline, otherFaces: { ...baseline.otherFaces } }), sameKey, "an equal copy keeps the key");
  const edited: RetouchRecipe = { ...baseline, otherFaces: { 1: { ...baseline.otherFaces![1], values: { ...baseline.otherFaces![1].values, jaw: -10 } } } };
  assert.notEqual(portraitMasterKey(edited), sameKey);
});

/** The function as it was before the other faces were scaled, kept here to show one face comes out byte for byte the same. */
function legacyMaster(baseline: RetouchRecipe, amount: number, current: RetouchRecipe = baseline): RetouchRecipe {
  const scale = Math.max(0, Math.min(100, amount)) / 100;
  if (scale === 1 && current === baseline) return baseline;
  const values = { ...baseline.face.values };
  const right = { ...baseline.face.right };
  for (const key of FACE_KEYS) {
    values[key] = scale === 1 ? values[key] : scale === 0 ? 0 : Math.round(values[key] * scale);
    const side = right[key];
    if (side !== undefined) right[key] = scale === 1 ? side : scale === 0 ? 0 : Math.round(side * scale);
  }
  const skin = { ...current.skin };
  for (const key of SKIN_SUPPORTED_KEYS) skin[key] = scale === 1 ? baseline.skin[key] : Math.round(baseline.skin[key] * scale);
  const body = { ...current.body };
  for (const key of ["torso", "neckLength", "waistLength", "headSize", "height", "shoulder", "trapezius", "neckWidth", "chest", "pelvis", "arm", "legs", "bodyWidth", "waistLeft", "waistRight", "thigh", "shank", "waistContourLeft", "waistContourRight"] as const) {
    body[key] = (baseline.body[key] ?? 0) * scale;
  }
  const face: typeof current.face = { ...current.face, values, right };
  const snapshot = baseline.face.faceWidthBaseline;
  if (snapshot) {
    if (scale === 1) face.faceWidthBaseline = snapshot;
    else if (scale === 0) delete face.faceWidthBaseline;
    else face.faceWidthBaseline = {
      left: { value: Math.round(snapshot.left.value * scale), version: snapshot.left.version },
      right: { value: Math.round(snapshot.right.value * scale), version: snapshot.right.version },
    };
  } else {
    delete face.faceWidthBaseline;
  }
  return { ...current, face, skin, body };
}

test("a recipe with one face comes out of the master exactly as before", () => {
  const single = twoFaces();
  const baselines = [
    { ...single, otherFaces: {} },
    { ...single, otherFaces: undefined },
    readRecipe({ skin: { sharpness: 25 }, face: { values: { faceWidth: -40, eyeSize: 17 }, unlinked: ["faceWidth"], right: { faceWidth: 60 } }, body: { torso: 0.1 } }),
  ];
  for (const baseline of baselines) {
    for (const amount of [0, 1, 33, 50, 67, 99, 100]) {
      assert.equal(JSON.stringify(withPortraitMaster(baseline, amount)), JSON.stringify(legacyMaster(baseline, amount)), `${amount}%`);
      const moved = { ...baseline, color: { ...baseline.color, exposure: 0.4 } };
      assert.equal(JSON.stringify(withPortraitMaster(baseline, amount, moved)), JSON.stringify(legacyMaster(baseline, amount, moved)), `${amount}% over an edited recipe`);
    }
  }
});
