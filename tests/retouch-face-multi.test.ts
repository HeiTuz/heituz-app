import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bodyDisplacement, DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { applyFaceWarp } from "../ui/src/lib/retouch/faceWarp.ts";
import { withFaceValue, type FaceAdjustment } from "../ui/src/lib/retouch/faceKeys.ts";
import { DEFAULT_RECIPE, selectFace, type RetouchRecipe } from "../ui/src/lib/retouch/recipe.ts";
import { composeRecipeWarp, composeWarp, warpFaces } from "../ui/src/lib/retouch/warpMap.ts";
import { realDetection, faceWith } from "./_retouchFaceRealFixture.ts";
import { maxShiftBetween, twoFaceDetection } from "./_retouchTwoFaceFixture.ts";

const two = twoFaceDetection();
const withFaceWidth = (recipe: RetouchRecipe, value: number): RetouchRecipe => ({ ...recipe, face: withFaceValue(recipe.face, "faceWidth", value) });
const warp = (recipe: RetouchRecipe) => {
  const map = composeRecipeWarp(recipe, two);
  assert.ok(map, "the recipe changes the picture");
  return map;
};
/** Face 0 on the left half of the wide image, face 1 on the right half. */
const shifts = (map: Parameters<typeof maxShiftBetween>[0]) => ({ left: maxShiftBetween(map, 0, 0.5), right: maxShiftBetween(map, 0.5, 1) });

describe("two faces from one real landmark set, moved one image width apart", () => {
  it("draws only the face that has a value: left 0 px or right N px", () => {
    const first = selectFace(DEFAULT_RECIPE, 0);
    const leftOnly = shifts(warp(withFaceWidth(first, 100)));
    assert.ok(leftOnly.left > 5, `face 1 moved ${leftOnly.left}px`);
    assert.equal(leftOnly.right, 0);
    const second = selectFace(DEFAULT_RECIPE, 1);
    const rightOnly = shifts(warp(withFaceWidth(second, 100)));
    assert.equal(rightOnly.left, 0);
    assert.ok(Math.abs(rightOnly.right - leftOnly.left) < 1e-3, `translated copy: ${rightOnly.right} vs ${leftOnly.left}`);
  });

  it("warps both faces when both have a value, each as strongly as when it stands alone", () => {
    const left = withFaceWidth(selectFace(DEFAULT_RECIPE, 0), 100);
    const both = selectFace(withFaceWidth(selectFace(left, 1), -80), 0);
    assert.equal(both.otherFaces?.[1]?.values.faceWidth, -80);
    const map = warp(both);
    const alone = shifts(warp(left));
    const result = shifts(map);
    assert.ok(Math.abs(result.left - alone.left) < 1e-3, "face 1 is as strong as alone");
    assert.ok(result.right > 5, `face 2 moved ${result.right}px`);
    assert.deepEqual(map.faceRelax, {});
  });

  it("gives the same map whichever face is the selected one", () => {
    const left = withFaceWidth(selectFace(DEFAULT_RECIPE, 0), 100);
    const viewedFromFirst = selectFace(withFaceWidth(selectFace(left, 1), -80), 0);
    const viewedFromSecond = selectFace(viewedFromFirst, 1);
    assert.notDeepEqual(viewedFromFirst.face, viewedFromSecond.face);
    const a = warp(viewedFromFirst), b = warp(viewedFromSecond);
    assert.deepEqual(Array.from(a.data), Array.from(b.data));
  });

  it("ignores an otherFaces entry for the selected index and entries for faces that were not detected", () => {
    const only = withFaceWidth(selectFace(DEFAULT_RECIPE, 1), 100);
    const stale = { ...only, otherFaces: { 1: faceWith({ faceWidth: -100 }), 7: faceWith({ jaw: 100 }) } };
    assert.deepEqual(Array.from(warp(stale).data), Array.from(warp(only).data));
  });
});

describe("one face is exactly what it was before", () => {
  const detection = realDetection();
  const legacy = (face: FaceAdjustment) => {
    const map = bodyDisplacement(DEFAULT_BODY);
    applyFaceWarp(map.data, map.width, map.height, face, detection);
    return map;
  };
  const sets = [{ faceWidth: 60, eyeSize: 40, jaw: 50, noseWidth: -30 }, { headZoom: 60, faceSize: 40, mouthSize: 30 }];

  for (const values of sets) {
    it(`matches the single-face path for ${Object.keys(values).join(", ")}`, () => {
      const face = faceWith(values);
      const expected = legacy(face);
      const actual = composeWarp(DEFAULT_BODY, face, detection);
      assert.ok(actual);
      assert.equal(actual.width, expected.width);
      assert.equal(actual.height, expected.height);
      assert.deepEqual(Array.from(actual.data), Array.from(expected.data));
      assert.deepEqual(actual.faceRelax, {});
      const viaRecipe = composeRecipeWarp({ ...DEFAULT_RECIPE, face }, detection);
      assert.deepEqual(Array.from(viaRecipe!.data), Array.from(expected.data));
      const withEmpty = composeWarp(DEFAULT_BODY, face, detection, [], { 3: faceWith({}) });
      assert.deepEqual(Array.from(withEmpty!.data), Array.from(expected.data));
    });
  }

  it("makes no map when no face has a value", () => {
    assert.equal(composeWarp(DEFAULT_BODY, faceWith({}), detection, [], { 1: faceWith({}) }), null);
  });

  it("lists faces lowest index first with the selected one among them", () => {
    const faces = warpFaces({ ...faceWith({ jaw: 5 }), selected: 2 }, { 0: faceWith({ jaw: 1 }), 1: faceWith({ jaw: 2 }), 2: faceWith({ jaw: 9 }) });
    assert.deepEqual(faces.map((face) => [face.selected, face.values.jaw]), [[0, 1], [1, 2], [2, 5]]);
  });
});
