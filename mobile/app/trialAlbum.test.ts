import assert from "node:assert/strict";
import { test } from "node:test";
import {
  albumCopy, albumPhase, beginLimitEdit, beginLimitedPick, denyAccess, failRead, finishLoad, grantFull,
  grantLimited, initialAlbumModel, newestFirst, openSettings, photosFromSamples, recentAlbumCount, recentPhotos,
  choiceFromRead, classifySampleText, clearThumbFailure, holdLoading, markThumbFailure, replaceLimit, requestConnect, retryRead, returnFromSettings,
  settleRead, shouldLoadThumbnail, visiblePhotos,
} from "./albumState.ts";

const samples = [
  { id: "a.jpg", label: "가", path: "file:///a.jpg" },
  { id: "b.jpg", label: "나", path: "file:///b.jpg" },
  { id: "c.jpg", label: "다", path: "file:///c.jpg" },
];

test("목록 뒤를 최신으로 보고 전체 최신순으로만 보여 준다", () => {
  const photos = photosFromSamples(samples);
  assert.deepEqual(newestFirst(photos).map((photo) => photo.id), ["c.jpg", "b.jpg", "a.jpg"]);
  const full = finishLoad(grantFull(requestConnect(initialAlbumModel())));
  assert.equal(albumPhase(full, photos), "full");
  assert.deepEqual(visiblePhotos(full, photos).map((photo) => photo.id), ["c.jpg", "b.jpg", "a.jpg"]);
});

test("연결 전 권한 창과 접근 선택이 여덟 상태를 만든다", () => {
  const photos = photosFromSamples(samples);
  const start = initialAlbumModel();
  assert.equal(albumPhase(start, photos), "disconnected");
  const ignored = grantFull(start);
  assert.equal(ignored.access, "disconnected");
  assert.equal(albumPhase(ignored, photos), "disconnected");
  const prompt = requestConnect(start);
  assert.equal(prompt.access, "prompt");
  assert.equal(requestConnect(prompt).access, "prompt");
  const loading = grantFull(prompt);
  assert.equal(albumPhase(loading, photos), "loading");
  assert.equal(visiblePhotos(loading, photos).length, 3);
  const full = finishLoad(loading);
  assert.equal(albumPhase(full, photos), "full");
  const limited = finishLoad(grantLimited(prompt, ["a.jpg", "a.jpg"]));
  assert.deepEqual(limited.allowedIds, ["a.jpg"]);
  assert.deepEqual(visiblePhotos(limited, photos).map((photo) => photo.id), ["a.jpg"]);
  assert.equal(albumPhase(limited, photos), "limited");
  const denied = denyAccess(prompt);
  assert.equal(albumPhase(denied, photos), "denied");
  assert.deepEqual(visiblePhotos(denied, photos), []);
  const empty = finishLoad(grantLimited(prompt, []));
  assert.equal(albumPhase(empty, photos), "empty");
  const failed = failRead(grantFull(prompt));
  assert.equal(albumPhase(failed, photos), "failed");
  assert.equal(failed.error, albumCopy.failed);
  assert.equal(albumPhase(retryRead(failed), photos), "loading");
  assert.equal(albumPhase(failRead(denied, "무시"), photos), "denied");
});

test("제한 변경과 설정 복귀는 그 단계에서만 적용된다", () => {
  const photos = photosFromSamples(samples);
  const limited = finishLoad(grantLimited(requestConnect(initialAlbumModel()), ["b.jpg"]));
  assert.equal(beginLimitEdit(limited).editingLimit, true);
  assert.equal(beginLimitEdit(denyAccess(initialAlbumModel())).editingLimit, false);
  const picking = beginLimitedPick(requestConnect(initialAlbumModel()));
  assert.equal(picking.editingLimit, true);
  assert.equal(beginLimitedPick(limited).editingLimit, false);
  const changed = replaceLimit(limited, ["a.jpg"]);
  assert.equal(changed.access, "limited");
  assert.deepEqual(changed.allowedIds, ["a.jpg"]);
  assert.equal(changed.loading, true);
  const denied = denyAccess(requestConnect(initialAlbumModel()));
  assert.equal(openSettings(limited).awaitingSettings, false);
  const away = openSettings(denied);
  assert.equal(returnFromSettings(denied, "full"), denied);
  const restored = finishLoad(returnFromSettings(away, "limited", ["c.jpg", "a.jpg"]));
  assert.equal(restored.awaitingSettings, false);
  assert.deepEqual(visiblePhotos(restored, photos).map((photo) => photo.id), ["c.jpg", "a.jpg"]);
  assert.equal(returnFromSettings(away, "disconnected").access, "disconnected");
});

test("최근 줄은 보이는 사진 여섯 장이고 칸 밖 썸네일은 읽지 않는다", () => {
  const photos = photosFromSamples(Array.from({ length: 8 }, (_, index) => ({
    id: "p" + index + ".jpg", label: String(index), path: "file:///p" + index + ".jpg",
  })));
  const full = finishLoad(grantFull(requestConnect(initialAlbumModel())));
  assert.equal(recentAlbumCount, 6);
  assert.deepEqual(recentPhotos(full, photos).map((photo) => photo.id), ["p7.jpg", "p6.jpg", "p5.jpg", "p4.jpg", "p3.jpg", "p2.jpg"]);
  assert.equal(recentPhotos(initialAlbumModel(), photos).length, 0);
  const visible = new Set(["p7.jpg"]);
  assert.equal(shouldLoadThumbnail("p7.jpg", visible), true);
  assert.equal(shouldLoadThumbnail("p0.jpg", visible), false);
});

test("없는 목록은 빈 성공이고 깨진 목록과 시험 유지는 실패와 로딩으로 남는다", () => {
  const missing = classifySampleText(false, "");
  assert.equal(missing.ok, true);
  if (missing.ok) assert.deepEqual(missing.samples, []);
  assert.equal(classifySampleText(true, "{").ok, false);
  assert.equal(classifySampleText(true, "{}").ok, false);
  const prompt = requestConnect(initialAlbumModel());
  const loading = grantFull(prompt);
  const ready = settleRead(loading, { ok: true, samples });
  assert.equal(ready.loading, false);
  assert.equal(albumPhase(ready, photosFromSamples(samples)), "full");
  const empty = settleRead(loading, { ok: true, samples: [] });
  assert.equal(albumPhase(empty, []), "empty");
  const broken = settleRead(loading, { ok: false, error: albumCopy.failed });
  assert.equal(broken.loading, false);
  assert.equal(albumPhase(broken, []), "failed");
  assert.equal(broken.error, albumCopy.failed);
  const held = settleRead(holdLoading(loading), { ok: true, samples });
  assert.equal(held.loading, true);
  assert.equal(albumPhase(held, photosFromSamples(samples)), "loading");
  const released = settleRead({ ...held, trialHold: false }, { ok: false, error: albumCopy.thumb });
  assert.equal(released.error, albumCopy.thumb);
  assert.equal(albumPhase(released, []), "failed");
});

test("썸네일 실패는 그 칸만 표시하고 다시 시도하면 그 칸만 되돌린다", () => {
  const one = markThumbFailure([], "a.jpg");
  const two = markThumbFailure(one, "c.jpg");
  assert.deepEqual(two, ["a.jpg", "c.jpg"]);
  assert.deepEqual(clearThumbFailure(two, "a.jpg"), ["c.jpg"]);
  assert.deepEqual(markThumbFailure(two, "c.jpg"), ["a.jpg", "c.jpg"]);
});

test("제한 선택용 목록이 깨지면 빈 성공이 아니라 실패 사유를 남긴다", () => {
  const broken = choiceFromRead(classifySampleText(true, "{"));
  assert.equal(broken.error, albumCopy.failed);
  assert.deepEqual(broken.samples, []);
  const ready = choiceFromRead({ ok: true, samples });
  assert.equal(ready.error, null);
  assert.equal(ready.samples.length, 3);
});
