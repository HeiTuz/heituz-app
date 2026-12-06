import assert from "node:assert/strict";
import { test } from "node:test";
import { hasEdits, hasShapeEdit, isFaceLinked, neutralEdit, resetFace, setFaceLink, setFaceValue, faceSideValue, warpRecipe } from "./editModel";

test("분리한 눈 크기는 왼쪽과 오른쪽 값을 따로 받고 강도를 양쪽에 적용한다", () => {
  let edit = setFaceValue(neutralEdit, 0, "eyeSize", 40);
  edit = setFaceLink(edit, 0, "eyeSize", false);
  assert.equal(faceSideValue(edit, 0, "eyeSize", "right"), 40);
  edit = setFaceValue(edit, 0, "eyeSize", -20, "right");
  assert.equal(faceSideValue(edit, 0, "eyeSize", "left"), 40);
  assert.equal(isFaceLinked(edit, 0, "eyeSize"), false);
  const recipe = warpRecipe({ ...edit, intensity: 50 }, 0, null);
  assert.equal(recipe.face.values.eyeSize, 20);
  assert.equal(recipe.face.right.eyeSize, -10);
  assert.deepEqual(recipe.face.unlinked, ["eyeSize"]);
  assert.equal(recipe.face.eyeSizeVersion, 2);
});

test("연결 상태의 값은 flat 그대로 가고 짝이 없는 키는 분리되지 않는다", () => {
  const edit = setFaceLink(setFaceValue(neutralEdit, 1, "noseSize", 30), 1, "noseSize", false);
  assert.equal(isFaceLinked(edit, 1, "noseSize"), true);
  const recipe = warpRecipe(edit, 0, null);
  assert.equal(recipe.otherFaces[1].values.noseSize, 30);
  assert.deepEqual(recipe.otherFaces[1].unlinked, []);
});

test("분리 상태는 인물별이고 오른쪽 값만 있어도 편집으로 센다", () => {
  let edit = setFaceLink(neutralEdit, 1, "jaw", false);
  assert.equal(hasEdits(edit), true);
  assert.equal(hasShapeEdit(edit), false);
  edit = setFaceValue(edit, 1, "jaw", 25, "right");
  assert.equal(hasEdits(edit) && hasShapeEdit(edit), true);
  assert.equal(isFaceLinked(edit, 0, "jaw"), true);
  const recipe = warpRecipe(edit, 0, null);
  assert.equal(recipe.otherFaces[1].right.jaw, 25);
  assert.equal(recipe.face.unlinked.length, 0);
});

test("키를 되돌리면 값과 좌우 분리가 함께 풀린다", () => {
  let edit = setFaceValue(setFaceLink(neutralEdit, 0, "faceWidth", false), 0, "faceWidth", 50, "left");
  edit = resetFace(edit, 0, ["faceWidth"]);
  assert.equal(isFaceLinked(edit, 0, "faceWidth"), true);
  assert.equal(hasEdits(edit), false);
});
