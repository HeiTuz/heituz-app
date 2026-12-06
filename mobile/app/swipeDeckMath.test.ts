import assert from 'node:assert/strict';
import test from 'node:test';
import { clampSplitRatio, rubberBandOffset, shouldCommitSwipe, snapIndexFromRatio } from './swipeDeckMath';

test('shouldCommitSwipe는 거리(26%) 또는 속도(0.42) 기준으로 스와이프 방향을 판정한다', () => {
  assert.equal(shouldCommitSwipe(-90, -0.1, 300), 1);
  assert.equal(shouldCommitSwipe(90, 0.1, 300), -1);
  assert.equal(shouldCommitSwipe(-10, -0.5, 300), 1);
  assert.equal(shouldCommitSwipe(10, 0.5, 300), -1);
  assert.equal(shouldCommitSwipe(-30, -0.1, 300), 0);
  assert.equal(shouldCommitSwipe(30, 0.1, 300), 0);
});

test('rubberBandOffset은 끝단에서 상한 미만으로 부드럽게 감속한다', () => {
  assert.equal(rubberBandOffset(0, 36), 0);
  assert.ok(rubberBandOffset(100, 36) > 0 && rubberBandOffset(100, 36) < 36);
  assert.ok(rubberBandOffset(-100, 36) < 0 && rubberBandOffset(-100, 36) > -36);
});

test('snapIndexFromRatio는 비율을 가장 가까운 단계 인덱스로 맞춘다', () => {
  assert.equal(snapIndexFromRatio(-0.2, 3), 0);
  assert.equal(snapIndexFromRatio(0.24, 3), 0);
  assert.equal(snapIndexFromRatio(0.48, 3), 1);
  assert.equal(snapIndexFromRatio(0.76, 3), 2);
  assert.equal(snapIndexFromRatio(1.4, 3), 2);
});

test('clampSplitRatio는 전후 비교 분할선을 0.06..0.94로 제한한다', () => {
  assert.equal(clampSplitRatio(-0.5), 0.06);
  assert.equal(clampSplitRatio(0.5), 0.5);
  assert.equal(clampSplitRatio(1.2), 0.94);
});
