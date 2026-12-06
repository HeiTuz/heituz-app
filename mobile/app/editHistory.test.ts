import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyHistory, recordEdit, redoEdit, undoEdit, withoutShape, withoutShapeHistory } from "./editHistory";
import { neutralEdit, type EditValues } from "./editModel";

const shaped: EditValues = { ...neutralEdit, face: { 1: { jaw: 20 } }, faceSides: { 1: { unlinked: [], right: {} } }, body: { waist: 10 } };
const brighter = (edit: EditValues, brightness: number): EditValues => ({ ...edit, color: { ...edit.color, brightness } });

test("얼굴 값을 버린 뒤 되돌리기·다시 하기로 옛 얼굴·체형 값이 돌아오지 않는다", () => {
  // 검출을 기다리는 동안 색을 바꿨다: 기록에 옛 패킷 기준 얼굴·체형 값이 들어 있다.
  const waiting = brighter(shaped, 30);
  let history = recordEdit(emptyHistory, waiting, shaped);
  history = withoutShapeHistory(history);
  const current = withoutShape(waiting);
  const undone = undoEdit(history, current);
  assert.ok(undone);
  assert.deepEqual(undone.target.face, {});
  assert.deepEqual(undone.target.body, {});
  assert.equal(undone.target.faceSides, undefined);
  assert.equal(undone.target.color.brightness, 0);
  const redone = redoEdit(undone.history, undone.target);
  assert.ok(redone);
  assert.deepEqual(redone.target.face, {});
  assert.equal(redone.target.color.brightness, 30);
});

test("되돌리기 기록은 새 편집이 오면 다시 하기를 비우고 같은 값은 쌓지 않는다", () => {
  const one = recordEdit(emptyHistory, brighter(neutralEdit, 5), neutralEdit);
  assert.equal(one.past.length, 1);
  assert.equal(recordEdit(one, neutralEdit, neutralEdit), one);
  const undone = undoEdit(one, brighter(neutralEdit, 5));
  assert.ok(undone);
  assert.equal(undone.history.future.length, 1);
  assert.equal(recordEdit(undone.history, brighter(neutralEdit, 9), neutralEdit).future.length, 0);
  assert.equal(undoEdit(emptyHistory, neutralEdit), null);
  assert.equal(redoEdit(emptyHistory, neutralEdit), null);
});
