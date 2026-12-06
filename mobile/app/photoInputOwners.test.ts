import assert from "node:assert/strict";
import { test } from "node:test";
import { createPhotoInputOwners } from "./photoInputOwners";

const copy = "/tmp/HeiTuzPhotoLibrary-bc57ca1b-2dc0-41ab-a195-5b046bb887a9.heic";

test("사진 보기에서 편집기로 넘긴 사본은 마지막 화면과 비동기 읽기가 끝나야 정리한다", async () => {
  const deleted: string[] = [];
  const files = createPhotoInputOwners((path) => deleted.push(path));
  const exitViewer = files.retain(copy);
  exitViewer();
  const exitEditor = files.retain(copy);
  const finishDetection = files.retain(copy);
  await Promise.resolve();
  assert.deepEqual(deleted, []);
  exitEditor();
  files.discard(copy);
  assert.deepEqual(deleted, []);
  finishDetection();
  finishDetection();
  await Promise.resolve();
  assert.deepEqual(deleted, [copy]);
});

test("사용하지 못한 임시 입력만 정리하고 내 작업·시험 사진은 유지한다", () => {
  const deleted: string[] = [];
  const files = createPhotoInputOwners((path) => deleted.push(path));
  for (const path of ["/Documents/edits/123-1.png", "/cache/preview-samples/a.png", copy]) files.discard(path);
  assert.deepEqual(deleted, [copy]);
});
