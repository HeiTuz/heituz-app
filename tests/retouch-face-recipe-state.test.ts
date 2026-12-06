import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resetPanelRecipe } from "../ui/src/components/canvas-mode/retouch/retouchPanelModel.ts";
import { resetFaceKeys, withFaceLink, withFaceValue } from "../ui/src/lib/retouch/faceKeys.ts";
import { applyPreset, extractPreset } from "../ui/src/lib/retouch/presetRecipe.ts";
import {
  DEFAULT_RECIPE, isRecipeNeutral, readRecipe, resetRecipe, resetSection, selectFace, type RetouchRecipe,
} from "../ui/src/lib/retouch/recipe.ts";

const edit = (recipe: RetouchRecipe, key: Parameters<typeof withFaceValue>[1], value: number): RetouchRecipe =>
  ({ ...recipe, face: withFaceValue(recipe.face, key, value) });
/** Every place that holds a face index must agree. */
const assertSelection = (recipe: RetouchRecipe, index: number) => {
  assert.equal(recipe.selectedFace, index);
  assert.equal(recipe.face.selected, index);
  assert.equal(recipe.skin.selected, index);
};

describe("selectFace", () => {
  it("keeps each face's values when switching away and back", () => {
    const first = edit(edit(DEFAULT_RECIPE, "faceWidth", 60), "eyeSize", 30);
    const onSecond = selectFace(first, 1);
    assertSelection(onSecond, 1);
    assert.equal(onSecond.face.values.faceWidth, 0, "face 2 starts blank");
    assert.equal(onSecond.otherFaces?.[0]?.values.faceWidth, 60);
    const edited = edit(onSecond, "jaw", 40);
    const back = selectFace(edited, 0);
    assertSelection(back, 0);
    assert.equal(back.face.values.faceWidth, 60);
    assert.equal(back.face.values.eyeSize, 30);
    assert.equal(back.face.values.jaw, 0);
    assert.equal(back.otherFaces?.[1]?.values.jaw, 40);
    assert.equal(back.otherFaces?.[0], undefined, "the selected face lives in recipe.face only");
  });

  it("round-trips the whole recipe, including unlinked sides and geometry versions", () => {
    let recipe = withLinked(edit(DEFAULT_RECIPE, "faceWidth", 50));
    recipe = { ...recipe, face: withFaceValue(recipe.face, "eyeSize", 35, "right") };
    const there = selectFace(recipe, 2);
    assert.deepEqual(selectFace(there, 0).face, recipe.face);
  });

  it("starts an untouched face at the defaults of a new recipe", () => {
    const next = selectFace(DEFAULT_RECIPE, 3);
    assert.deepEqual(next.face, { ...DEFAULT_RECIPE.face, selected: 3 });
    assert.deepEqual(next.otherFaces, {});
  });

  it("does not file away a face nobody edited", () => {
    const next = selectFace(selectFace(DEFAULT_RECIPE, 1), 0);
    assert.deepEqual(next.otherFaces, {});
  });

  it("leaves skin values and every other section alone", () => {
    const recipe = { ...edit(DEFAULT_RECIPE, "jaw", 20), skin: { ...DEFAULT_RECIPE.skin, smooth: 40 }, color: { ...DEFAULT_RECIPE.color, exposure: 1 } };
    const next = selectFace(recipe, 1);
    assert.equal(next.skin.smooth, 40);
    assert.deepEqual(next.color, recipe.color);
    assert.deepEqual(next.body, recipe.body);
  });

  it("is a no-op for the selected face and for bad indexes", () => {
    const recipe = edit(DEFAULT_RECIPE, "jaw", 20);
    assert.equal(selectFace(recipe, 0), recipe);
    for (const bad of [-1, 1.5, Number.NaN, 65, Infinity]) assert.equal(selectFace(recipe, bad), recipe);
  });

  it("repairs a recipe whose mirrors drifted apart when asked for the face it is on", () => {
    const drifted = { ...DEFAULT_RECIPE, selectedFace: 2, skin: { ...DEFAULT_RECIPE.skin, selected: 1 } };
    assertSelection(selectFace(drifted, 0), 0);
  });
});

const withLinked = (recipe: RetouchRecipe): RetouchRecipe => ({ ...recipe, face: withFaceLink(recipe.face, "eyeSize", false) });

describe("the three reset paths keep the selected face", () => {
  const worked = (): RetouchRecipe => {
    let recipe = edit(selectFace(edit(DEFAULT_RECIPE, "faceWidth", 60), 1), "jaw", 40);
    recipe = { ...recipe, skin: { ...recipe.skin, smooth: 50 } };
    return recipe;
  };

  it("resets the portrait panel (sections face, skin, body, brush)", () => {
    const next = resetPanelRecipe(worked(), "portrait");
    assertSelection(next, 1);
    assert.equal(next.face.values.jaw, 0);
    assert.deepEqual(next.otherFaces, {}, "the other faces' values go too");
    assert.equal(next.skin.smooth, 0);
    assert.equal(isRecipeNeutral(next), true);
  });

  it("resets one section", () => {
    const face = resetSection(worked(), "face");
    assertSelection(face, 1);
    assert.deepEqual(face.otherFaces, {});
    const skin = resetSection(worked(), "skin");
    assertSelection(skin, 1);
    assert.equal(skin.face.values.jaw, 40, "only the skin section went");
  });

  it("resets the whole recipe", () => {
    const next = resetRecipe(worked());
    assertSelection(next, 1);
    assert.equal(isRecipeNeutral(next), true);
    assert.deepEqual(next.otherFaces, {});
  });

  it("resets one group of keys on the selected face only", () => {
    const recipe = worked();
    const next = { ...recipe, face: resetFaceKeys(recipe.face, ["jaw"]) };
    assertSelection(next, 1);
    assert.equal(next.face.values.jaw, 0);
    assert.equal(next.otherFaces?.[0]?.values.faceWidth, 60);
  });
});

describe("saved recipes", () => {
  it("reads a recipe from before multi-face support: no otherFaces, one selection", () => {
    const old = { version: 1, face: { selected: 2, values: { jaw: 30 }, right: {}, unlinked: [] }, skin: { selected: 0, smooth: 10 } };
    const recipe = readRecipe(old);
    assertSelection(recipe, 2);
    assert.deepEqual(recipe.otherFaces, {});
    assert.equal(recipe.face.values.jaw, 30);
    assert.equal(recipe.skin.smooth, 10);
  });

  it("reads the oldest flat-slider shape and nothing at all", () => {
    assert.equal(readRecipe({ face: { width: 20 } }).face.values.faceWidth, -40);
    assertSelection(readRecipe(undefined), 0);
    assertSelection(readRecipe({ face: null, skin: "x", otherFaces: 5 }), 0);
  });

  it("survives JSON and reads back the same recipe", () => {
    let recipe = edit(selectFace(edit(DEFAULT_RECIPE, "faceWidth", 60), 1), "jaw", 40);
    recipe = selectFace(withLinked(recipe), 3);
    const read = readRecipe(JSON.parse(JSON.stringify(recipe)));
    assert.deepEqual(read, recipe);
  });

  it("drops damaged otherFaces entries and the one for the selected face", () => {
    const read = readRecipe({
      face: { selected: 1, values: { jaw: 5 } },
      otherFaces: { 0: { values: { jaw: 20, noseSize: 999 } }, 1: { values: { jaw: 90 } }, 2: { values: {} }, "-1": { values: { jaw: 1 } }, x: { values: { jaw: 1 } }, 99: { values: { jaw: 1 } }, 3: null },
    });
    assert.deepEqual(Object.keys(read.otherFaces ?? {}), ["0"]);
    assert.equal(read.otherFaces?.[0]?.values.jaw, 20);
    assert.equal(read.otherFaces?.[0]?.values.noseSize, 100, "values are clamped like recipe.face");
    assert.equal(read.otherFaces?.[0]?.selected, 0);
    assert.equal(read.face.values.jaw, 5);
  });

  it("is not neutral while any face has a value", () => {
    const parked = selectFace(edit(DEFAULT_RECIPE, "jaw", 20), 1);
    assert.equal(parked.face.values.jaw, 0);
    assert.equal(isRecipeNeutral(parked), false);
  });
});

describe("presets", () => {
  it("carry the selected face's values only and leave the other faces and the selection alone", () => {
    const recipe = selectFace(edit(selectFace(edit(DEFAULT_RECIPE, "faceWidth", 60), 1), "jaw", 40), 1);
    const preset = extractPreset(recipe);
    assert.deepEqual(Object.keys(preset.face).sort(), ["right", "unlinked", "values"]);
    assert.equal(preset.face.values.jaw, 40);
    const target = selectFace(DEFAULT_RECIPE, 1);
    const applied = applyPreset(selectFace(edit(selectFace(target, 0), "eyeSize", 10), 1), preset);
    assertSelection(applied, 1);
    assert.equal(applied.face.values.jaw, 40);
    assert.equal(applied.otherFaces?.[0]?.values.eyeSize, 10, "face 1 keeps its own edit");
  });
});
