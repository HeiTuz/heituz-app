import assert from "node:assert/strict";
import { test } from "node:test";
import { faceReducer, initialState, nextCutIndex, type FaceAction, type FaceState } from "./faceModel.ts";
import { DEFAULT_RETOUCH, canRequestSheet, openFacePage, pickTrialSheet, readRetouch, resultIsCurrent, type RecordedSheet } from "./faceSheet.ts";

const SUBJECT = "/samples/juri-frontal.png";
const recorded: RecordedSheet[] = [
  { beauty: "original", makeup: "keep", path: "/sheets/none.png", subject: SUBJECT },
  { beauty: "natural", makeup: "remove", path: "/sheets/bare.png", subject: SUBJECT },
  { beauty: "pretty", makeup: "keep", path: "/sheets/r2.png", subject: SUBJECT },
];

function run(state: FaceState, ...actions: FaceAction[]) {
  return actions.reduce(faceReducer, state);
}

/** 대기 중인 요청을 시험용 생성기와 같은 규칙으로 끝낸다. */
function settle(state: FaceState) {
  assert.ok(state.pending);
  const image = pickTrialSheet(state.pending, recorded);
  assert.ok(image);
  return faceReducer(state, { type: "sheetReady", id: state.pending.id, image });
}

function captured(paths = [SUBJECT, SUBJECT, SUBJECT]) {
  return run(initialState, ...paths.map((path, index): FaceAction => ({ type: "setShot", index, path })));
}

function firstResult() {
  return settle(run(captured(), { type: "requestSheet" }));
}

test("처음 만든 결과는 만든 컷과 다듬기(두 축)를 함께 들고, 확정 전에는 내 얼굴 참조가 아니다", () => {
  const state = firstResult();
  assert.deepEqual(state.result, { path: "/sheets/none.png", origin: "recorded", shots: [SUBJECT, SUBJECT, SUBJECT], beauty: "original", makeup: "keep", fidelity: "strict" });
  assert.equal(state.confirmed, null);
  assert.equal(state.rerolls, initialState.rerolls);
  assert.equal(state.requests, 1);
  assert.equal(resultIsCurrent(state), true);
  assert.equal(resultIsCurrent(run(state, { type: "setFidelity", value: "standard" })), false);
});

test("한 컷만 다시 찍으면 다른 컷·다듬기·보던 결과가 남고 생성과 차감은 없다", () => {
  const before = run(firstResult(), { type: "setBeauty", value: "pretty" });
  const retaking = run(before, { type: "retake", index: 1 });
  assert.deepEqual(retaking.shots, [SUBJECT, null, SUBJECT]);
  assert.equal(nextCutIndex(retaking), 1);
  assert.equal(canRequestSheet(retaking), false);
  const after = run(retaking, { type: "setShot", index: 1, path: "/shots/left-2.png" });
  assert.deepEqual(after.shots, [SUBJECT, "/shots/left-2.png", SUBJECT]);
  assert.equal(after.beauty, "pretty");
  assert.equal(after.result, before.result);
  assert.equal(after.requests, 1);
  assert.equal(after.rerolls, before.rerolls);
  assert.equal(after.pending, null);
  assert.equal(resultIsCurrent(after), false);
});

test("사진첩 정면 한 장은 그 한 장만 다시 고르고 양옆은 건너뜀으로 남는다", () => {
  const front = settle(run(initialState, { type: "useFrontPhoto", path: "/album/a.jpg" }, { type: "requestSheet" }));
  assert.deepEqual(front.result?.shots, ["/album/a.jpg", null, null]);
  const retaking = run(front, { type: "retake", index: 0 });
  assert.equal(nextCutIndex(retaking), 0);
  assert.deepEqual(retaking.skipped, [false, true, true]);
  const again = run(retaking, { type: "useFrontPhoto", path: "/album/b.jpg" });
  assert.equal(nextCutIndex(again), -1);
  assert.equal(again.result, front.result);
  assert.equal(again.requests, 1);
});

test("다듬기만 바꾸면 생성 요청과 차감이 0회이고 보이는 결과의 다듬기는 그대로다", () => {
  const before = firstResult();
  const picked = run(before, { type: "setBeauty", value: "pretty" }, { type: "setBeauty", value: "original" }, { type: "setBeauty", value: "pretty" });
  assert.equal(picked.requests, before.requests);
  assert.equal(picked.rerolls, before.rerolls);
  assert.equal(picked.pending, null);
  assert.equal(picked.result, before.result);
  assert.equal(picked.result?.beauty, "original");
  assert.equal(picked.beauty, "pretty");
});

test("같은 컷으로 다듬기만 바꿔 다시 생성하면 새 결과가 요청 당시 다듬기와 컷을 갖는다", () => {
  const before = firstResult();
  const waiting = run(before, { type: "setBeauty", value: "pretty" }, { type: "requestSheet" });
  assert.equal(waiting.result, before.result);
  assert.deepEqual(waiting.pending, { id: 2, shots: before.shots, beauty: "pretty", makeup: "keep", fidelity: "strict" });
  const changedMind = run(waiting, { type: "setBeauty", value: "original" });
  const after = settle(changedMind);
  assert.deepEqual(after.result, { path: "/sheets/r2.png", origin: "recorded", shots: before.shots, beauty: "pretty", makeup: "keep", fidelity: "strict" });
  assert.equal(after.beauty, "original");
  assert.equal(after.requests, 2);
});

test("기존 저장 파일의 다시 만들기 횟수가 0이어도 새 요청을 받을 수 있다", () => {
  let state = { ...firstResult(), rerolls: 0 };
  for (let attempt = 0; attempt < 4; attempt += 1) state = settle(run(state, { type: "requestSheet" }));
  assert.equal(state.rerolls, 0);
  assert.equal(state.requests, 5);
});

test("다시 생성을 연달아 눌러도 요청은 한 번이고 지난 응답은 반영하지 않는다", () => {
  const before = firstResult();
  const once = run(before, { type: "requestSheet" });
  const twice = run(once, { type: "requestSheet" }, { type: "requestSheet" });
  assert.equal(twice, once);
  assert.equal(twice.requests, 2);
  const stale = run(twice, { type: "sheetReady", id: 1, image: { path: "/stale.png", origin: "preview" } });
  assert.equal(stale, twice);
  const after = settle(twice);
  assert.equal(run(after, { type: "sheetReady", id: 2, image: { path: "/late.png", origin: "preview" } }), after);
});

test("다시 생성이 실패하면 직전 결과·촬영 컷·횟수가 남고 다시 요청할 수 있다", () => {
  const before = run(firstResult(), { type: "setBeauty", value: "pretty" }, { type: "setFailNext", value: true });
  const waiting = run(before, { type: "requestSheet" });
  const failed = run(waiting, { type: "sheetFailed", id: waiting.pending!.id });
  assert.equal(failed.result, before.result);
  assert.deepEqual(failed.shots, before.shots);
  assert.equal(failed.rerolls, before.rerolls);
  assert.equal(failed.beauty, "pretty");
  assert.equal(failed.sheetFailed, true);
  assert.equal(failed.failNext, false);
  assert.equal(failed.pending, null);
  const retried = settle(run(failed, { type: "requestSheet" }));
  assert.equal(retried.sheetFailed, false);
  assert.equal(retried.result?.beauty, "pretty");
});

test("첫 생성이 실패해도 촬영 컷이 남고 횟수는 줄지 않는다", () => {
  const waiting = run(captured(), { type: "requestSheet" });
  const failed = run(waiting, { type: "sheetFailed", id: waiting.pending!.id });
  assert.equal(failed.result, null);
  assert.deepEqual(failed.shots, [SUBJECT, SUBJECT, SUBJECT]);
  assert.equal(failed.rerolls, initialState.rerolls);
  assert.equal(canRequestSheet(failed), true);
});

test("등록은 보고 있는 시트만 확정하고, 고르기만 한 다듬기나 만드는 중인 요청은 확정하지 않는다", () => {
  const seen = run(firstResult(), { type: "setBeauty", value: "pretty" });
  const confirmed = run(seen, { type: "confirmSheet", sheet: seen.result! });
  assert.equal(confirmed.confirmed, seen.result);
  assert.equal(confirmed.confirmed?.beauty, "original");
  assert.equal(confirmed.confirmations, 1);
  const waiting = run(confirmed, { type: "requestSheet" });
  assert.equal(run(waiting, { type: "confirmSheet", sheet: waiting.result! }), waiting);
  const regenerated = settle(waiting);
  assert.equal(regenerated.result?.beauty, "pretty");
  assert.equal(regenerated.confirmed?.beauty, "original");
  assert.equal(run(regenerated, { type: "confirmSheet", sheet: regenerated.result! }).confirmed?.path, "/sheets/r2.png");
  assert.equal(run(captured(), { type: "confirmSheet", sheet: seen.result! }).confirmed, null);
});

test("등록을 누른 사이 새 결과가 먼저 도착하면 화면에 있던 지난 시트도 새 시트도 확정하지 않는다", () => {
  const before = firstResult();
  const waiting = run(before, { type: "setBeauty", value: "pretty" }, { type: "requestSheet" });
  const arrived = settle(waiting);
  const late = run(arrived, { type: "confirmSheet", sheet: before.result! });
  assert.equal(late, arrived);
  assert.equal(late.confirmed, null);
  assert.equal(late.confirmations, 0);
});

test("다시 등록하려고 컷을 지우면 보던 결과는 사라지고 확정한 얼굴은 남는다", () => {
  const first = firstResult();
  const confirmed = run(first, { type: "confirmSheet", sheet: first.result! });
  const waiting = run(confirmed, { type: "requestSheet" });
  const cleared = run(waiting, { type: "clearShots" });
  assert.equal(cleared.result, null);
  assert.equal(cleared.pending, null);
  assert.equal(cleared.confirmed, confirmed.confirmed);
  assert.equal(run(cleared, { type: "sheetReady", id: waiting.pending!.id, image: { path: "/late.png", origin: "preview" } }), cleared);
});

test("기록 시트는 같은 시험 사진과 같은 다듬기에만 쓰고 다른 사진에는 그 사진의 미리보기를 쓴다", () => {
  const request = { id: 1, beauty: "natural" as const, makeup: "remove" as const };
  assert.deepEqual(pickTrialSheet({ ...request, shots: [SUBJECT, null, null] }, recorded), { path: "/sheets/bare.png", origin: "recorded" });
  assert.deepEqual(pickTrialSheet({ ...request, shots: ["/album/other.jpg", null, null] }, recorded), { path: "/album/other.jpg", origin: "preview" });
  assert.deepEqual(pickTrialSheet({ ...request, shots: [SUBJECT, "/album/other.jpg", SUBJECT] }, recorded), { path: SUBJECT, origin: "preview" });
  assert.deepEqual(pickTrialSheet({ id: 2, beauty: "natural", makeup: "keep", shots: [SUBJECT, SUBJECT, SUBJECT] }, recorded), { path: SUBJECT, origin: "preview" });
  assert.deepEqual(pickTrialSheet({ ...request, shots: [SUBJECT, SUBJECT, SUBJECT] }, []), { path: SUBJECT, origin: "preview" });
  assert.equal(pickTrialSheet({ ...request, shots: [null, SUBJECT, SUBJECT] }, recorded), null);
});

test("결과에서 촬영 확인으로 돌아갔다 오면 화면이 쌓이지 않는다", () => {
  assert.deepEqual(openFacePage([14, 15, 16], 15), [14, 15]);
  assert.deepEqual(openFacePage([14, 15], 16), [14, 15, 16]);
  assert.deepEqual(openFacePage([18, 16], 15), [18, 16, 15]);
  assert.deepEqual(openFacePage([18, 16, 15], 16), [18, 16]);
  assert.deepEqual(openFacePage([16], 16), [16]);
});

test("정면 1장을 고르거나 skipRemaining을 누르면 나머지 컷을 건너뛰고 확인 화면으로 간다", () => {
  const picked = run(initialState, { type: "agree", value: true }, { type: "useFrontPhoto", path: SUBJECT });
  assert.deepEqual(picked.shots, [SUBJECT, null, null]);
  assert.deepEqual(picked.skipped, [false, true, true]);
  assert.equal(nextCutIndex(picked), -1);

  const shotOne = run(initialState, { type: "agree", value: true }, { type: "setShot", index: 0, path: SUBJECT });
  assert.equal(nextCutIndex(shotOne), 1);
  const doneWithOne = faceReducer(shotOne, { type: "skipRemaining" });
  assert.deepEqual(doneWithOne.skipped, [false, true, true]);
  assert.equal(nextCutIndex(doneWithOne), -1);

  assert.equal(faceReducer(initialState, { type: "skipRemaining" }), initialState);
});

test("정면과 왼쪽 3/4을 찍은 뒤 Cut 2 상태에서도 촬영 수와 skipRemaining이 일관된다", () => {
  const twoShots = run(
    initialState,
    { type: "agree", value: true },
    { type: "setShot", index: 0, path: SUBJECT },
    { type: "setShot", index: 1, path: "/shots/left.png" },
  );
  assert.equal(twoShots.shots.filter(Boolean).length, 2);
  assert.equal(nextCutIndex(twoShots), 2);
  const finished = faceReducer(twoShots, { type: "skipRemaining" });
  assert.deepEqual(finished.skipped, [false, false, true]);
  assert.equal(nextCutIndex(finished), -1);
});

test("처음 상태의 다듬기는 옛 기본(none)과 같은 원본 + 사진 그대로다", () => {
  assert.deepEqual(DEFAULT_RETOUCH, { beauty: "original", makeup: "keep" });
  assert.equal(initialState.beauty, "original");
  assert.equal(initialState.makeup, "keep");
});

test("두 축은 서로 독립이라 하나를 바꿔도 다른 하나는 그대로고, 보던 결과와 달라지면 현재 선택이 아니다", () => {
  const before = firstResult();
  const beauty = run(before, { type: "setBeauty", value: "natural" });
  assert.deepEqual([beauty.beauty, beauty.makeup], ["natural", "keep"]);
  assert.equal(resultIsCurrent(beauty), false);
  const makeup = run(before, { type: "setMakeup", value: "add" });
  assert.deepEqual([makeup.beauty, makeup.makeup], ["original", "add"]);
  assert.equal(resultIsCurrent(makeup), false);
  assert.equal(resultIsCurrent(run(makeup, { type: "setMakeup", value: "keep" })), true);
  assert.equal(makeup.requests, before.requests);
  assert.equal(makeup.pending, null);
});

test("옛 4단계 값은 같은 뜻의 두 축으로 읽고, 두 축이 있으면 그대로 쓴다", () => {
  assert.deepEqual(readRetouch({ strength: "none" }), { beauty: "original", makeup: "keep" });
  assert.deepEqual(readRetouch({ strength: "bare" }), { beauty: "natural", makeup: "remove" });
  assert.deepEqual(readRetouch({ strength: "r1" }), { beauty: "natural", makeup: "keep" });
  assert.deepEqual(readRetouch({ strength: "r2" }), { beauty: "pretty", makeup: "keep" });
  assert.deepEqual(readRetouch({ beauty: "pretty", makeup: "add", strength: "none" }), { beauty: "pretty", makeup: "add" });
});

test("알 수 없는 값은 읽지 않고 null이다(prototype 키와 반쪽짜리 축 포함)", () => {
  for (const bad of [null, undefined, "r2", 3, {}, { strength: "r3" }, { strength: "toString" }, { strength: "__proto__" }, { beauty: "pretty" }, { makeup: "keep" }, { beauty: "bad", makeup: "keep" }]) {
    assert.equal(readRetouch(bad), null, JSON.stringify(bad));
  }
});
