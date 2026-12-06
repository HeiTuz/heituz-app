import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveAndroidBackAction, type AndroidBackState } from "./androidBack";

const rootState: AndroidBackState = {
  viewer: null,
  faceOpen: false,
  trialPage: null,
  trialStyle: null,
  stackLength: 0,
};

test("열려 있는 뷰어가 있으면 다른 상태보다 먼저 뷰어를 닫는다", () => {
  const action = resolveAndroidBackAction({
    viewer: "file:///photo.png",
    faceOpen: true,
    trialPage: 10,
    trialStyle: { id: "s1" },
    stackLength: 2,
  });
  assert.equal(action, "closeViewer");
});

test("얼굴 등록 흐름이 열려 있으면 계정 페이지·스타일·스택보다 먼저 뒤로 간다", () => {
  const action = resolveAndroidBackAction({
    ...rootState,
    faceOpen: true,
    trialPage: 14,
    trialStyle: { id: "s1" },
    stackLength: 1,
  });
  assert.equal(action, "faceBack");
});

test("계정·결제 페이지가 열려 있으면 스타일 상세와 결과 스택보다 먼저 닫는다", () => {
  for (const trialPage of [9, 10, 11, 12, 13]) {
    const action = resolveAndroidBackAction({
      ...rootState,
      trialPage,
      trialStyle: { id: "s1" },
      stackLength: 1,
    });
    assert.equal(action, "trialBack");
  }
});

test("스타일 상세가 열려 있으면 탭 스택보다 먼저 스타일 상세를 닫는다", () => {
  const action = resolveAndroidBackAction({
    ...rootState,
    trialPage: undefined,
    trialStyle: { id: "s1" },
    stackLength: 2,
  });
  assert.equal(action, "closeStyle");
});

test("결과 화면 등 탭 스택이 쌓여 있으면 pop을 반환한다", () => {
  const action = resolveAndroidBackAction({
    ...rootState,
    stackLength: 1,
  });
  assert.equal(action, "popStack");
});

test("탭 루트 화면에서는 false를 반환해 Android가 앱을 종료할 수 있게 한다", () => {
  assert.equal(resolveAndroidBackAction(rootState), false);
  assert.equal(resolveAndroidBackAction({ ...rootState, trialPage: undefined }), false);
});
