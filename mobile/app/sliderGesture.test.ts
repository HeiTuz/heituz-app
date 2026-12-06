import assert from "node:assert/strict";
import { test } from "node:test";
import { canYieldSliderGesture, cancelSliderGesture, moveSliderGesture, releaseSliderGesture,
  startSliderGesture, startsOnSliderThumb, type SliderGesture } from "./sliderGesture";

function harness() {
  const events: string[] = [];
  const actions = {
    begin: () => events.push("begin"),
    set: (value: number) => events.push(`set:${value}`),
    commit: (value: number) => events.push(`commit:${value}`),
    valueAt: (x: number) => Math.round(x),
  };
  return { actions, events };
}

test("빈 트랙 가로 스와이프는 슬라이더 값을 바꾸지 않는다", () => {
  const h = harness();
  let g = startSliderGesture(20, 12, 20, startsOnSliderThumb(20, 50));
  g = moveSliderGesture(g, 70, 13, h.actions);
  void releaseSliderGesture(g, 90, 13, h.actions);
  assert.deepEqual(h.events, []);
});

test("엄지의 원형 터치 영역 안에서만 드래그를 시작한다", () => {
  assert.equal(startsOnSliderThumb(62, 50), true);
  assert.equal(startsOnSliderThumb(63, 50), false);
});

test("엄지 가로 스와이프는 이동 중 값을 바꾸고 손을 떼면 한 번 확정한다", () => {
  const h = harness();
  let g = startSliderGesture(20, 12, 20, true);
  assert.equal(canYieldSliderGesture(g), true);
  g = moveSliderGesture(g, 32, 13, h.actions);
  assert.equal(canYieldSliderGesture(g), false);
  g = moveSliderGesture(g, 45, 13, h.actions);
  g = releaseSliderGesture(g, 50, 13, h.actions);
  assert.deepEqual(h.events, ["begin", "set:32", "set:45", "set:50", "commit:50"]);
});

test("빈 트랙 탭은 값을 바꾸고 undo용 begin/commit을 한 번씩 호출한다", () => {
  const h = harness();
  const g = startSliderGesture(20, 12, 20, false);
  void releaseSliderGesture(g, 20, 12, h.actions);
  assert.deepEqual(h.events, ["begin", "set:20", "commit:20"]);
});

test("빈 트랙 세로 스와이프는 목록 스크롤에 양보하고 값을 바꾸지 않는다", () => {
  const h = harness();
  let g = startSliderGesture(20, 12, 20, false);
  g = moveSliderGesture(g, 21, 30, h.actions);
  assert.equal(canYieldSliderGesture(g), true);
  g = cancelSliderGesture(g, h.actions);
  g = releaseSliderGesture(g, 21, 30, h.actions);
  assert.deepEqual(h.events, []);
});

test("엄지 세로 스와이프는 수평 의도로 확정되기 전에 스크롤에 양보한다", () => {
  const h = harness();
  let g = startSliderGesture(20, 12, 20, true);
  g = moveSliderGesture(g, 21, 25, h.actions);
  assert.equal(canYieldSliderGesture(g), true);
  g = cancelSliderGesture(g, h.actions);
  g = releaseSliderGesture(g, 21, 25, h.actions);
  assert.deepEqual(h.events, []);
});

test("가로 드래그 뒤 responder가 취소되면 시작 값을 복원하고 undo 단계를 만들지 않는다", () => {
  const h = harness();
  let g: SliderGesture = startSliderGesture(20, 12, 20, true);
  g = moveSliderGesture(g, 35, 12, h.actions);
  assert.equal(canYieldSliderGesture(g), false);
  g = cancelSliderGesture(g, h.actions);
  assert.deepEqual(h.events, ["begin", "set:35", "set:20"]);
  assert.equal(g.phase, "cancelled");
});

test("엄지 누름만으로는 값을 바꾸거나 확정하지 않는다", () => {
  const h = harness();
  const g = startSliderGesture(20, 12, 20, true);
  void releaseSliderGesture(g, 20, 12, h.actions);
  assert.deepEqual(h.events, []);
});
