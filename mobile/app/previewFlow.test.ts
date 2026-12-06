import assert from "node:assert/strict";
import { test } from "node:test";
import { flowReducer, initialFlowState, libraryGridItems, photoFromPath } from "./firstFlow";
import { hasEdits, neutralEdit, readPortraitInfo, warpRecipe } from "./editModel";
import { createTrialResult, initialAccount, previewOffer } from "./trialCloud";

test("편집에서 연 사진은 취소하면 원래 화면, 저장하면 보정본과 내 작업으로 이어진다", () => {
  const edit = flowReducer(initialFlowState, { type: "selectTab", tab: "edit" });
  const open = flowReducer(edit, { type: "openEditor", photo: photoFromPath("/sample.png") });
  assert.deepEqual(flowReducer(open, { type: "cancelEditor" }), edit);
  const saved = flowReducer(open, { type: "saveEditor", path: "file:///new.png" });
  assert.equal(saved.editor, null);
  assert.equal(saved.items[0].path, "file:///new.png");
  assert.equal(saved.stacks.edit[0].itemId, saved.items[0].id);
  const style = flowReducer(saved, { type: "useForStyle", itemId: saved.items[0].id });
  assert.equal(style.tab, "style");
  assert.equal(style.stylePhotoPath, "file:///new.png");
});

test("시험 만들기는 동의 뒤 하루 한 장을 우선 사용하고 이후 부족한 잔액은 거절한다", () => {
  const account = { ...initialAccount, method: "apple" as const };
  assert.equal(createTrialResult(account, "9:16", "/input.png"), null);
  const first = createTrialResult({ ...account, agreed: true }, "9:16", "/input.png");
  assert.ok(first);
  assert.equal(first.account.credits, 0);
  assert.equal(first.account.freeUsed, true);
  assert.equal(previewOffer(first.account, "9:16").enough, false);
  assert.equal(createTrialResult(first.account, "9:16", "/input.png"), null);
});

test("두 얼굴의 값을 선택한 얼굴과 다른 얼굴로 나눠 보내고 전체 강도를 적용한다", () => {
  const edit = { ...neutralEdit, intensity: 50, face: { 0: { faceSize: 20 }, 1: { faceSize: -30 } }, body: { shoulder: 60 } };
  const recipe = warpRecipe(edit, 1, null);
  assert.equal(recipe.face.selected, 1);
  assert.equal(recipe.face.values.faceSize, -15);
  assert.equal(recipe.otherFaces[0].values.faceSize, 10);
  assert.equal(recipe.body.legs, 0);
  assert.equal(recipe.body.shoulder, 0.3);
  assert.equal(hasEdits(neutralEdit), false);
  assert.equal(hasEdits(edit), true);
});

test("사진에서 찾은 몸 정보가 모자라면 읽기를 멈춘다", () => {
  const packet = new ArrayBuffer(48);
  const view = new DataView(packet);
  view.setUint32(0, 0x48545244);
  view.setUint32(4, 1, true);
  assert.deepEqual(readPortraitInfo(packet), { faces: 0, poses: 0, boundaries: null });
  view.setUint32(32, 1, true);
  assert.throws(() => readPortraitInfo(packet), /정보가 부족/);
});

test("같은 사진의 두 생성 결과를 구분하고 반복 보정본은 처음 결과 옆에 둔다", () => {
  let state = flowReducer(initialFlowState, { type: "saveTrial", path: "/input.png" });
  const original = state.items[0];
  state = flowReducer(state, { type: "saveTrial", path: original.path });
  const other = state.items[0];
  state = flowReducer(state, { type: "openEditor", photo: original });
  state = flowReducer(state, { type: "saveEditor", path: "/first.png" });
  state = flowReducer(state, { type: "openEditor", photo: state.items[0] });
  state = flowReducer(state, { type: "saveEditor", path: "/second.png" });
  assert.deepEqual(libraryGridItems(state.items).map((item) => item.id),
    [original.id, "/second.png", "/first.png", other.id]);
});

test("사진첩에서 스타일 입히기를 누르면 선택한 원본을 들고 스타일 홈으로 돌아간다", () => {
  const start = flowReducer(initialFlowState, { type: "saveTrial", path: "/older.png" });
  const library = flowReducer(start, { type: "selectTab", tab: "library" });
  const next = flowReducer(library, { type: "stylePhoto", path: "/from-album.png" });
  assert.equal(next.tab, "style");
  assert.equal(next.stylePhotoPath, "/from-album.png");
  assert.deepEqual(next.stacks.style, []);
  assert.deepEqual(next.items, start.items);
});

test("다른 탭에서 완료되면 편집과 탐색 위치를 보존하고 보기에서만 해당 결과로 이동한다", () => {
  const edited = flowReducer(initialFlowState, { type: "selectTab", tab: "edit" });
  const before = flowReducer(edited, { type: "openEditor", photo: photoFromPath("/previous.png") });
  const done = flowReducer(before, { type: "saveTrial", path: "/generated.png" });
  assert.equal(done.tab, "edit");
  assert.equal(done.editor, before.editor);
  assert.deepEqual(done.stacks, before.stacks);
  assert.equal(done.newResult, done.items[0].id);
  const dismissed = flowReducer(done, { type: "dismissResultNotice" });
  assert.equal(dismissed.newResult, null);
  assert.deepEqual(dismissed.items, done.items);
  const view = flowReducer(flowReducer(done, { type: "cancelEditor" }), { type: "viewNewResult" });
  assert.equal(view.tab, "library");
  assert.equal(view.stacks.library.at(-1)?.itemId, done.newResult);
  assert.equal(view.newResult, null);
});

test("생성 때 결정한 표시는 반복 보정과 라이브러리 이동 뒤에도 해당 파일에만 남는다", () => {
  for (const watermarked of [true, false]) {
    let state = flowReducer(initialFlowState, { type: "saveTrial", path: "/result.png", watermarked });
    for (const path of ["/first.png", "/second.png"]) {
      state = flowReducer(state, { type: "openEditor", photo: state.items[0] });
      state = flowReducer(state, { type: "saveEditor", path, generated: true });
      assert.equal(state.items[0].generated, true);
      assert.equal(state.items[0].watermarked, watermarked);
    }
    state = flowReducer(state, { type: "openEditor", photo: photoFromPath("/personal.png") });
    state = flowReducer(state, { type: "saveEditor", path: "/personal-edit.png", generated: false });
    assert.equal(state.items[0].generated, false);
    assert.equal(state.items[0].watermarked, undefined);
  }
});

test("서버 결과 알림을 다시 받아도 영수증과 이미지가 한 작업에 남고 보정본은 그 아래 저장된다", () => {
  const receipt = { jobId: "server-job", quoteId: "quote", quotedCredits: 9, chargedCredits: 9, balanceBefore: 50, balanceAfter: 41 };
  const done = { type: "saveCloudResult" as const, path: "file:///server.png", receipt };
  const state = flowReducer(initialFlowState, done);
  assert.equal(flowReducer(state, done), state);
  assert.deepEqual(state.items[0].receipt, receipt);
  const open = flowReducer(state, { type: "viewNewResult" });
  const editor = flowReducer(open, { type: "openEditor", photo: open.items[0] });
  const saved = flowReducer(editor, { type: "saveEditor", path: "file:///edited.png" });
  assert.equal(saved.items[0].sourceId, state.items[0].id);
  assert.equal(saved.items[0].generated, true);
});

test("스타일 상세에서 완료된 클라우드 결과는 openNow로 결과 화면을 바로 열고 배너를 비운다", () => {
  const receipt = { jobId: "live-job", quoteId: "quote-2", quotedCredits: 9, chargedCredits: 9, balanceBefore: 40, balanceAfter: 31 };
  const opened = flowReducer(initialFlowState, { type: "saveCloudResult", path: "file:///live.png", receipt, openNow: true });
  assert.equal(opened.newResult, null);
  assert.equal(opened.stacks.style.at(-1)?.itemId, "cloud-live-job");
  assert.equal(opened.items[0].id, "cloud-live-job");
  assert.equal(flowReducer(opened, { type: "saveCloudResult", path: "file:///live.png", receipt, openNow: true }), opened);
});

test("보정본을 저장하면 원본 링크가 항목에 남고, 링크가 없으면 키가 생기지 않는다", () => {
  const source = { kind: "copy" as const, file: `originals/${"a".repeat(64)}.heic`, sha256: "a".repeat(64) };
  const open = flowReducer(initialFlowState, { type: "openEditor", photo: photoFromPath("/sample.png") });
  const saved = flowReducer(open, { type: "saveEditor", path: "file:///edits/1-1.png", edit: { source } });
  assert.deepEqual(saved.items[0].edit, { source });
  assert.deepEqual(JSON.parse(JSON.stringify(saved.items[0])).edit, { source });
  const plain = flowReducer(open, { type: "saveEditor", path: "file:///edits/1-2.png" });
  assert.equal("edit" in plain.items[0], false);
});

test("앨범에서 연 사진은 assetId를 에디터 세션까지 들고 가고, 경로로만 연 사진에는 키가 없다", () => {
  const fromAlbum = photoFromPath("/tmp/HeiTuzPhotoLibrary-1.heic", "AB/L0/001");
  assert.equal(fromAlbum.assetId, "AB/L0/001");
  const open = flowReducer(initialFlowState, { type: "openEditor", photo: fromAlbum });
  assert.equal(open.editor?.photo.assetId, "AB/L0/001");
  assert.equal("assetId" in photoFromPath("/sample.png"), false);
});
