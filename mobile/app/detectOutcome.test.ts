import assert from "node:assert/strict";
import { test } from "node:test";
import { raceDetection, settleDetection } from "./detectOutcome";

const never = new Promise<never>(() => undefined);

test("검출이 정한 시간 안에 끝나면 결과를 쓴다", async () => {
  assert.deepEqual(await raceDetection(Promise.resolve("얼굴"), never), { kind: "found", detection: "얼굴" });
});

test("검출이 실패하면 failed이고 예외가 밖으로 새지 않는다", async () => {
  assert.deepEqual(await raceDetection(Promise.reject(new Error("모델 오류")), never), { kind: "failed" });
});

test("검출이 끝나지 않고 정한 시간이 지나면 timeout이다", async () => {
  assert.deepEqual(await raceDetection(never, Promise.resolve()), { kind: "timeout" });
});

test("시간이 지난 뒤 늦게 실패하는 검출도 처리되지 않은 거부가 되지 않는다", async () => {
  let fail: (error: Error) => void = () => undefined;
  const late = new Promise<never>((_, reject) => { fail = reject; });
  assert.deepEqual(await raceDetection(late, Promise.resolve()), { kind: "timeout" });
  fail(new Error("늦은 실패"));
  await Promise.resolve();
});

test("찾았으면 대기를 풀고 결과를 둔다", () => {
  assert.deepEqual(settleDetection({ kind: "found", detection: 1 }), { detection: 1, waiting: false, errorKey: null });
});

test("실패와 시간 초과는 대기를 풀고 얼굴을 못 찾은 상태로 떨어진다", () => {
  for (const kind of ["failed", "timeout"] as const) {
    assert.deepEqual(settleDetection<number>({ kind }), { detection: null, waiting: false, errorKey: "editor.noFaceMsg" });
  }
});

test("사진을 열지 못했으면 대기를 풀고 열기 실패로 알린다", () => {
  assert.deepEqual(settleDetection<number>(null), { detection: null, waiting: false, errorKey: "editor.openFailed" });
});
