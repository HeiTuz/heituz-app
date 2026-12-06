import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { applyPreset, extractPreset, isPresetNeutral, presetUndoAllowed, restorePresetUndo, sanitizePresetRecipe } from "../ui/src/lib/retouch/presetRecipe.ts";
import { addPreset, cleanPresetName, readPresets, removePreset, renamePreset, savePresets, MAX_PRESET_NAME } from "../ui/src/lib/retouch/presetStore.ts";
import { DEFAULT_RECIPE, readRecipe, withColor, type RetouchRecipe } from "../ui/src/lib/retouch/recipe.ts";
import { withFaceValue } from "../ui/src/lib/retouch/faceKeys.ts";
import { fineDragValue, keyboardDelta, parseNumberDraft, sliderKeySteps, snapToStep } from "../ui/src/lib/retouch/sliderMath.ts";
import { MAP_SIZE, realMap } from "./_retouchFaceRealFixture.ts";

describe("slider math", () => {
  it("snaps to the step without float noise and stays in range", () => {
    assert.equal(snapToStep(0.30000000000000004, -100, 100, 0.1), 0.3);
    assert.equal(snapToStep(7.26, -100, 100, 0.05), 7.25);
    assert.equal(snapToStep(140, -100, 100, 0.1), 100);
  });

  it("states the real arrow, Shift and Alt steps for exposure and for an integer slider", () => {
    assert.deepEqual(sliderKeySteps(0.005, 0.05), { arrow: "0.05", shift: "0.5", alt: "0.005" });
    assert.deepEqual(sliderKeySteps(1, 1), { arrow: "1", shift: "10", alt: "1" });
    assert.deepEqual(sliderKeySteps(0.1, 1), { arrow: "1", shift: "10", alt: "0.1" });
  });

  it("steps by 1 per arrow, 10 with Shift and 0.1 with Alt on a 0.1 drag slider", () => {
    assert.equal(keyboardDelta("ArrowRight", { shift: false, alt: false }, 0.1, 1), 1);
    assert.equal(keyboardDelta("ArrowDown", { shift: false, alt: false }, 0.1, 1), -1);
    assert.equal(keyboardDelta("ArrowUp", { shift: true, alt: false }, 0.1, 1), 10);
    assert.equal(keyboardDelta("ArrowUp", { shift: false, alt: true }, 0.1, 1), 0.1);
    assert.equal(keyboardDelta("PageDown", { shift: false, alt: false }, 0.1, 1), -10);
    assert.equal(keyboardDelta("Home", { shift: false, alt: false }, 0.1, 1), null);
  });

  it("moves a fine drag at a tenth of the normal speed", () => {
    // 100 px of a 200 px track covers half of a -100..100 range normally (100 units); a fine drag covers 10.
    assert.equal(fineDragValue(0, 100, 200, -100, 100, 0.1), 10);
    assert.equal(fineDragValue(95, 400, 200, -100, 100, 0.1), 100);
  });

  it("accepts only typed numbers that are inside the range", () => {
    assert.deepEqual(parseNumberDraft("12.5", -100, 100), { kind: "ok", value: 12.5 });
    assert.deepEqual(parseNumberDraft("-100", -100, 100), { kind: "ok", value: -100 });
    for (const bad of ["", " ", "abc", "100.5", "-101", "1e9"]) assert.deepEqual(parseNumberDraft(bad, -100, 100), { kind: "invalid" }, bad);
  });
});

describe("face symmetry response", () => {
  const base = bodyDisplacement(DEFAULT_BODY, MAP_SIZE, MAP_SIZE).data;
  const peak = (value: number) => {
    const data = realMap({ faceSymmetry: value }).data;
    let worst = 0;
    for (let i = 0; i < data.length; i += 1) worst = Math.max(worst, Math.abs(data[i] - base[i]));
    return worst * MAP_SIZE;
  };

  it("starts gentle and grows with the value instead of jumping at 1 and shrinking at 100", () => {
    const steps = [1, 5, 25, 50, 100].map(peak);
    assert.ok(steps[0] < 1.5, "1 moved " + steps[0].toFixed(2) + " cells");
    for (let i = 1; i < steps.length; i += 1) assert.ok(steps[i] >= steps[i - 1] - 0.05, "not monotonic: " + steps.join(", "));
  });
});

const busy = (): RetouchRecipe => {
  const recipe = withColor(DEFAULT_RECIPE, { temperature: 20, exposure: 0.5 });
  return {
    ...recipe,
    body: { ...recipe.body, torso: 0.1, neck: 0.31, waist: 0.55, feet: 0.93, manual: true },
    face: { ...withFaceValue(recipe.face, "eyeSize", 40), selected: 2 },
    brush: [{ mode: "push", x: 0.1, y: 0.2 } as never],
    skin: { ...recipe.skin, smooth: 30, spots: [[{ x: 0.4, y: 0.4, r: 0.02 }]], selected: 1 },
  };
};

describe("retouch presets", () => {
  it("keeps slider values and drops brush strokes, spot marks, boundaries, selection and unknown fields", () => {
    const preset = extractPreset({ ...busy(), image: "data:image/png;base64,AAAA", landmarks: [[0.1, 0.2]] } as never);
    const text = JSON.stringify(preset);
    assert.equal(preset.color.temperature, 20);
    assert.equal(preset.body.torso, 0.1);
    assert.equal(preset.face.values.eyeSize, 40);
    assert.equal(preset.skin.smooth, 30);
    for (const forbidden of ["brush", "spots", "neck", "waist", "feet", "selected", "image", "landmarks", "manual"]) {
      assert.ok(!text.includes('"' + forbidden + '"'), forbidden + " leaked into the preset");
    }
  });

  it("applies over a photo that already has brush strokes without touching them", () => {
    const live = { ...busy(), color: DEFAULT_RECIPE.color, body: { ...busy().body, torso: 0 } };
    const next = applyPreset(live, extractPreset(busy()));
    assert.equal(next.color.temperature, 20);
    assert.equal(next.body.torso, 0.1);
    assert.deepEqual(next.brush, live.brush);
    assert.deepEqual(next.skin.spots, live.skin.spots);
    assert.equal(next.face.selected, live.face.selected);
    assert.equal(next.body.neck, live.body.neck);
  });

  it("restores the replaced values with one undo", () => {
    const live = busy();
    const before = extractPreset(live);
    const applied = applyPreset(live, extractPreset({ ...DEFAULT_RECIPE, color: { ...DEFAULT_RECIPE.color, contrast: 50 } }));
    assert.equal(applied.color.contrast, 50);
    assert.deepEqual(applyPreset(applied, before), live);
  });

  it("filters an imported list: no brush path enters through extra fields, and bad values fall back", () => {
    const list = readPresets([
      { id: "a", name: "  Soft   look ", createdAt: 5, brush: [{ x: 1 }], recipe: { ...busy(), color: { temperature: 999, tint: "x" } } },
      { id: "a", name: "duplicate", recipe: {} },
      { id: "", name: "no id", recipe: {} },
      { id: "b", name: "   ", recipe: {} },
      "junk",
    ]);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, "Soft look");
    assert.equal(list[0].recipe.color.temperature, 100);
    assert.equal(list[0].recipe.color.tint, 0);
    assert.ok(!JSON.stringify(list).includes('"brush"') && !JSON.stringify(list).includes('"spots"'));
    assert.deepEqual(Object.keys(list[0]).sort(), ["createdAt", "id", "name", "recipe", "updatedAt"]);
  });

  it("adds, renames and removes presets and limits names", () => {
    const recipe = extractPreset(busy());
    let list = addPreset([], "One", recipe, "1", 10);
    list = addPreset(list, "x".repeat(200), recipe, "2", 11);
    assert.equal(list[1].name.length, MAX_PRESET_NAME);
    assert.equal(addPreset(list, "   ", recipe, "3", 12), list);
    list = renamePreset(list, "1", " Warm ", 20);
    assert.equal(list[0].name, "Warm");
    assert.equal(list[0].updatedAt, 20);
    assert.equal(renamePreset(list, "1", "", 30), list);
    assert.deepEqual(removePreset(list, "1").map((p) => p.id), ["2"]);
    assert.equal(cleanPresetName(""), null);
  });

  it("treats the default recipe as nothing to save and reads an old flat face recipe through the allowlist", () => {
    assert.ok(isPresetNeutral(extractPreset(DEFAULT_RECIPE)));
    assert.ok(!isPresetNeutral(extractPreset(busy())));
    const legacy = {
      version: 1,
      color: { temperature: 15, tint: -4, exposure: 0.25, contrast: 10, brightness: 0, saturation: -5 },
      face: { selected: 2, width: 10, jaw: -20, chin: 10, eyes: 25, nose: 50, mouth: -50 },
      body: { torso: 0.12, legs: -0.04, neck: 0.4, waist: 0.6, feet: 0.9, manual: true },
      brush: [{ mode: "push", x: 0.2, y: 0.3 }],
      skin: { blemish: 40, spots: [[{ x: 0.5, y: 0.5, r: 0.01 }]], selected: 3 },
    };
    const preset = sanitizePresetRecipe(readRecipe(legacy));
    assert.equal(preset.color.temperature, 15);
    assert.equal(preset.color.exposure, 0.25);
    assert.equal(preset.body.torso, 0.12);
    assert.equal(preset.body.legs, -0.04);
    assert.deepEqual(
      [preset.face.values.faceWidth, preset.face.values.jaw, preset.face.values.chinLength, preset.face.values.eyeSize, preset.face.values.noseWidth, preset.face.values.mouthWidth],
      [-20, -40, 20, 50, -100, -100],
    );
    assert.equal(preset.skin.acne, 40);
    assert.equal(preset.skin.freckle, 40);
    const dumped = JSON.stringify(preset);
    for (const forbidden of ["brush", "spots", "neck", "waist", "feet", "selected", "manual", "blemish", "width"]) {
      assert.ok(!dumped.includes('"' + forbidden + '"'), forbidden);
    }
  });

  it("refuses to put a preset undo back onto a reset photo or a different photo", () => {
    const live = busy();
    const before = extractPreset(live);
    const after = extractPreset({ ...DEFAULT_RECIPE, color: { ...DEFAULT_RECIPE.color, contrast: 40 } });
    const applied = applyPreset(live, after);
    const snapshot = { before, after, imageKey: "first-photo" };
    const undone = restorePresetUndo(applied, snapshot, "first-photo");
    assert.equal(undone?.color.temperature, live.color.temperature);
    assert.equal(undone?.color.contrast, before.color.contrast);
    assert.deepEqual(undone?.brush, live.brush);
    assert.equal(restorePresetUndo(applied, snapshot, "second-photo"), null);
    assert.equal(restorePresetUndo(DEFAULT_RECIPE, snapshot, "first-photo"), null);
    assert.equal(restorePresetUndo({ ...DEFAULT_RECIPE }, snapshot, "first-photo"), null);
    const edited = { ...applied, color: { ...applied.color, contrast: 47 } };
    assert.equal(restorePresetUndo(edited, snapshot, "first-photo"), null);
    assert.equal(presetUndoAllowed(DEFAULT_RECIPE, snapshot, "first-photo", false), false);
    assert.equal(presetUndoAllowed(applied, snapshot, "first-photo", true), false);
    assert.equal(presetUndoAllowed(applied, snapshot, "first-photo", false), true);
  });

  it("reports a storage failure instead of pretending the list was stored", () => {
    const storage = { setItem() { throw new Error("full"); } };
    const list = addPreset([], "Soft", extractPreset(busy()), "1", 1);
    assert.equal(savePresets(list, storage), false);
  });
});
