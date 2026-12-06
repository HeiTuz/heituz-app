import assert from "node:assert/strict";
import { test } from "node:test";
import { createLiveAlbum, type AlbumBridge, type LiveView } from "./albumLive.ts";
import { composeLivePhotos, livePhase } from "./albumLiveFormat.ts";
import { MAX_THUMB_CACHE, MAX_THUMB_CONCURRENCY } from "./albumThumbCache.ts";
import { createPhotoInputOwners } from "./photoInputOwners.ts";
import { openEditorWithGuard } from "./openEditorGuard.ts";
import { createPhotoChoiceQueue } from "./photoChoiceQueue.ts";

const copy = "/tmp/HeiTuzPhotoLibrary-bc57ca1b-2dc0-41ab-a195-5b046bb887a9.heic";
const secondCopy = "/tmp/HeiTuzPhotoLibrary-11111111-2222-4333-8444-555555555555.heic";

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason?: unknown) => void = () => {};
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function flushTasks() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function bridge(over: Partial<AlbumBridge> = {}): AlbumBridge & { listed: number; thumbs: string[] } {
  const api = {
    listed: 0,
    thumbs: [] as string[],
    async getAccess() { return "full"; },
    async requestAccess() { return "full"; },
    async listPhotos() {
      api.listed += 1;
      return JSON.stringify([{ id: "p1", createdAt: 1_700_000_000_000 }, { id: "p2", createdAt: 1_600_000_000_000 }]);
    },
    async thumbnail(id: string) { api.thumbs.push(id); return "data:image/jpeg;base64," + id; },
    async openAsset() { return copy; },
    async manageLimited() {},
    getRevision() { return 1; },
  };
  return Object.assign(api, over);
}

test("full 권한과 revision이 같으면 noteActive는 목록 재조회를 건너뛰고 openAsset을 취소하지 않는다", async () => {
  const openGate = deferred<string>();
  const discarded: string[] = [];
  const native = bridge({ openAsset: () => openGate.promise });
  const album = createLiveAlbum(native, (path) => discarded.push(path));
  await album.start();
  const initialReads = native.listed;
  const opening = album.open("p1");
  await album.noteActive();
  openGate.resolve(copy);
  assert.deepEqual(await opening, { ok: true, path: copy });
  assert.equal(native.listed, initialReads);
  assert.deepEqual(discarded, []);
});

test("진행 중인 requestAccess와 noteActive가 겹쳐도 권한 반영을 덮어쓰지 않는다", async () => {
  let access = "undetermined";
  const promptGate = deferred<string>();
  const native = bridge({
    async getAccess() { return access; },
    async requestAccess() { return promptGate.promise; },
  });
  const views: LiveView[] = [];
  const album = createLiveAlbum(native, () => {});
  album.subscribe((view) => views.push(view));
  await album.start();
  const req = album.request();
  await album.noteActive();
  access = "full";
  promptGate.resolve("full");
  await req;
  assert.equal(views.at(-1)?.access, "full");
  assert.equal(native.listed, 1);
});

test("noteActive의 getAccess 대기 중 requestAccess가 시작되면 늦은 noteActive를 무시한다", async () => {
  const noteGate = deferred<string>();
  const native = bridge({
    getAccess: () => noteGate.promise,
    async requestAccess() { return "limited"; },
  });
  const views: LiveView[] = [];
  const album = createLiveAlbum(native, () => {});
  album.subscribe((view) => views.push(view));
  const note = album.noteActive();
  const req = album.request();
  await req;
  noteGate.resolve("denied");
  await note;
  assert.equal(views.at(-1)?.access, "limited");
});

test("이미 불러온 목록을 새로 고칠 때는 스켈레톤 로딩으로 바꾸지 않고 기존 썸네일을 유지한다", async () => {
  const listGate = deferred<string>();
  let calls = 0;
  let revision = 1;
  const native = bridge({
    getRevision: () => revision,
    async listPhotos() {
      calls += 1;
      if (calls === 1) return JSON.stringify([{ id: "p1", createdAt: 2 }, { id: "p2", createdAt: 1 }]);
      return listGate.promise;
    },
  });
  const phases: string[] = [];
  const views: LiveView[] = [];
  const album = createLiveAlbum(native, () => {});
  album.subscribe((view) => { views.push(view); phases.push(livePhase(view)); });
  await album.start();
  album.retainVisible("grid", ["p1", "p2"]);
  await flushTasks();
  revision = 2;
  const polling = album.poll();
  await Promise.resolve();
  assert.equal(views.at(-1)?.loading, true);
  assert.equal(phases.at(-1), "full");
  listGate.resolve(JSON.stringify([{ id: "p3", createdAt: 3 }, { id: "p1", createdAt: 2 }]));
  await polling;
  assert.equal(views.at(-1)?.thumbs.get("p1"), "data:image/jpeg;base64,p1");
  assert.equal(views.at(-1)?.thumbs.has("p2"), false);
});

test("listPhotos 중 revision이 바뀌면 loading에 갇히지 않고 즉시 다시 읽는다", async () => {
  let revision = 1;
  let calls = 0;
  const native = bridge({
    getRevision: () => revision,
    async listPhotos() {
      calls += 1;
      if (calls === 1) {
        revision = 2;
        return JSON.stringify([{ id: "stale", createdAt: 1 }]);
      }
      if (calls === 2) {
        revision = 3;
        throw new Error("superseded");
      }
      return JSON.stringify([{ id: "fresh", createdAt: 3 }]);
    },
  });
  const views: LiveView[] = [];
  const album = createLiveAlbum(native, () => {});
  album.subscribe((view) => views.push(view));
  await album.start();
  assert.equal(calls, 3);
  assert.equal(views.at(-1)?.loading, false);
  assert.deepEqual(views.at(-1)?.photos.map((photo) => photo.id), ["fresh"]);
});

test("listPhotos 거절과 JSON 파싱 실패 후 같은 revision에서 poll이 무한 재시도하지 않는다", async () => {
  let revision = 1;
  let mode: "reject" | "bad-json" | "ok" = "reject";
  const native = bridge({
    getRevision: () => revision,
    async listPhotos() {
      native.listed += 1;
      if (mode === "reject") throw new Error("read failed");
      if (mode === "bad-json") return "{broken";
      return JSON.stringify([{ id: "p1", createdAt: 1 }]);
    },
  });
  const album = createLiveAlbum(native, () => {});
  await album.start();
  assert.equal(native.listed, 1);
  await album.poll();
  assert.equal(native.listed, 1);
  revision = 2;
  mode = "bad-json";
  await album.poll();
  assert.equal(native.listed, 2);
  await album.poll();
  assert.equal(native.listed, 2);
  mode = "ok";
  await album.retry();
  assert.equal(native.listed, 3);
});

test("retry는 full 상태에서도 getAccess를 다시 확인해 외부 권한 철회 시 denied로 전환한다", async () => {
  let access = "full";
  let shouldFail = true;
  const native = bridge({
    async getAccess() { return access; },
    async listPhotos() {
      if (shouldFail) throw new Error("denied");
      return "[]";
    },
  });
  const views: LiveView[] = [];
  const album = createLiveAlbum(native, () => {});
  album.subscribe((view) => views.push(view));
  await album.start();
  assert.equal(livePhase(views.at(-1)!), "failed");
  access = "denied";
  shouldFail = false;
  await album.retry();
  assert.equal(views.at(-1)?.access, "denied");
  assert.equal(livePhase(views.at(-1)!), "denied");
});

test("manageLimited 실패는 오류를 노출하고 cancelOpen은 openError를 지운다", async () => {
  let rejectManage = true;
  const native = bridge({
    async getAccess() { return "limited"; },
    async manageLimited() {
      if (rejectManage) throw new Error("선택한 사진 관리는 제한된 접근에서만 열 수 있어요.");
    },
    async openAsset() { throw new Error("사진을 찾지 못했어요."); },
  });
  const views: LiveView[] = [];
  const album = createLiveAlbum(native, () => {});
  album.subscribe((view) => views.push(view));
  await album.start();
  await album.open("p1");
  assert.equal(views.at(-1)?.openError, "사진을 찾지 못했어요.");
  album.cancelOpen();
  assert.equal(views.at(-1)?.openError, null);
  assert.equal(views.at(-1)?.openErrorId, null);
  await album.manageLimited();
  assert.equal(views.at(-1)?.error, "선택한 사진 관리는 제한된 접근에서만 열 수 있어요.");
  rejectManage = false;
  await album.retry();
  assert.equal(views.at(-1)?.error, null);
});

test("pumpThumbs는 동시 요청을 상한 이하로 제한하고 배치 emit으로 묶는다", async () => {
  let active = 0;
  let peak = 0;
  const gates = new Map<string, ReturnType<typeof deferred<string>>>();
  const ids = Array.from({ length: 18 }, (_, i) => `p${i}`);
  const native = bridge({
    async listPhotos() { return JSON.stringify(ids.map((id, i) => ({ id, createdAt: 100 - i }))); },
    async thumbnail(id: string) {
      active += 1;
      peak = Math.max(peak, active);
      const gate = deferred<string>();
      gates.set(id, gate);
      try { return await gate.promise; }
      finally { active -= 1; }
    },
  });
  let emits = 0;
  const views: LiveView[] = [];
  const album = createLiveAlbum(native, () => {});
  album.subscribe((view) => { emits += 1; views.push(view); });
  await album.start();
  emits = 0;
  album.retainVisible("grid", ids);
  assert.equal(peak, MAX_THUMB_CONCURRENCY);
  for (let round = 0; round < 3; round += 1) {
    for (const [id, gate] of [...gates.entries()]) {
      gates.delete(id);
      gate.resolve("data:image/jpeg;base64," + id);
    }
    await flushTasks();
  }
  assert.equal(peak, MAX_THUMB_CONCURRENCY);
  assert.equal(views.at(-1)?.thumbs.size, 18);
  assert.equal(emits <= 4, true);
});

test("LRU 썸네일 캐시는 200개까지 화면 밖 항목을 유지하고 초과 시 가장 오래된 비가시 항목을 비운다", async () => {
  const total = MAX_THUMB_CACHE + 15;
  const ids = Array.from({ length: total }, (_, i) => `id-${i}`);
  const native = bridge({
    async listPhotos() { return JSON.stringify(ids.map((id, i) => ({ id, createdAt: total - i }))); },
  });
  const views: LiveView[] = [];
  const album = createLiveAlbum(native, () => {});
  album.subscribe((view) => views.push(view));
  await album.start();
  for (let start = 0; start < total; start += 25) {
    album.retainVisible("grid", ids.slice(start, start + 25));
    await flushTasks();
  }
  assert.equal(views.at(-1)?.thumbs.size, MAX_THUMB_CACHE);
  assert.equal(views.at(-1)?.thumbs.has("id-0"), false);
  assert.equal(views.at(-1)?.thumbs.has(`id-${total - 1}`), true);
  const callsBeforeBack = native.thumbs.length;
  album.retainVisible("grid", ids.slice(total - 50, total - 25));
  await flushTasks();
  assert.equal(native.thumbs.length, callsBeforeBack);
});

test("composeLivePhotos는 라벨 포맷을 지연 평가하고 내림차순 목록은 다시 정렬하지 않는다", () => {
  const originalSort = Array.prototype.sort;
  const originalToLocale = Date.prototype.toLocaleString;
  let sortCalls = 0;
  let localeCalls = 0;
  Array.prototype.sort = function sort(compareFn?: (a: never, b: never) => number) {
    sortCalls += 1;
    return originalSort.call(this, compareFn as never);
  };
  Date.prototype.toLocaleString = function toLocaleString() {
    localeCalls += 1;
    return "";
  };
  try {
    const descending = Array.from({ length: 2_000 }, (_, i) => ({
      id: `photo-${i}`, createdAt: 1_700_000_000_000 - i * 1_000,
    }));
    const composed = composeLivePhotos(descending);
    assert.equal(sortCalls, 0);
    assert.equal(localeCalls, 0);
    assert.equal(typeof Object.getOwnPropertyDescriptor(Object.getPrototypeOf(composed[0]), "label")?.get, "function");
    assert.match(composed[0].label, /일/);
    assert.equal(localeCalls, 0);
    const unsorted = composeLivePhotos([{ id: "old", createdAt: 1_700_000_000_000 }, { id: "new", createdAt: 1_700_000_010_000 }]);
    assert.equal(sortCalls, 1);
    assert.deepEqual(unsorted.map((photo) => photo.id), ["new", "old"]);
  } finally {
    Array.prototype.sort = originalSort;
    Date.prototype.toLocaleString = originalToLocale;
  }
});

test("편집기가 이미 열렸거나 동시에 열릴 때 늦은 입력 파일은 즉시 폐기하고 진행 중인 열기를 취소한다", () => {
  const discarded: string[] = [];
  const owners = createPhotoInputOwners((path) => discarded.push(path));
  const busy = { current: false };
  let canceled = 0;
  const opened: string[] = [];
  const ok1 = openEditorWithGuard(busy, { id: "1", path: copy }, () => { canceled += 1; }, (p) => opened.push(p.path), owners.discard);
  const ok2 = openEditorWithGuard(busy, { id: "2", path: secondCopy }, () => { canceled += 1; }, (p) => opened.push(p.path), owners.discard);
  assert.equal(ok1, true);
  assert.equal(ok2, false);
  assert.equal(canceled, 2);
  assert.deepEqual(opened, [copy]);
  assert.deepEqual(discarded, [secondCopy]);
});

test("photoChoiceQueue는 재열기·언마운트 시 대기 입력을 폐기하고 onDismiss 누락 시 폴백 타이머로 복구한다", async () => {
  const discarded: string[] = [];
  const mounted = { current: true };
  const ran: string[] = [];
  const queue = createPhotoChoiceQueue((path) => discarded.push(path), mounted, 20);
  let visible = true;
  queue.syncVisible(true);
  queue.defer(() => ran.push("first"), copy, () => { visible = false; });
  assert.equal(visible, false);
  queue.showChoice("style", () => { visible = true; });
  assert.deepEqual(discarded, [copy]);
  assert.equal(queue.hasWaiting(), false);
  queue.syncVisible(true);
  queue.defer(() => ran.push("fallback"), secondCopy, () => { visible = false; });
  queue.syncVisible(false);
  await new Promise<void>((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(ran, ["fallback"]);
  assert.equal(queue.hasWaiting(), false);
  queue.defer(() => ran.push("unmounted"), copy, () => {});
  queue.dispose();
  assert.deepEqual(discarded, [copy, copy]);
  assert.deepEqual(ran, ["fallback"]);
  queue.syncVisible(true);
  queue.defer(() => ran.push("dismissed"), copy, () => { visible = false; });
  queue.syncVisible(false);
  queue.onDismiss();
  await new Promise<void>((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(ran, ["fallback", "dismissed"]);
});

test("subscribeStructural은 썸네일 도착·LRU 정리 시 호출되지 않고 subscribeThumb만 해당 id에 호출된다", async () => {
  const total = MAX_THUMB_CACHE + 5;
  const ids = Array.from({ length: total }, (_, i) => `id-${i}`);
  const native = bridge({
    async listPhotos() { return JSON.stringify(ids.map((id, i) => ({ id, createdAt: total - i }))); },
  });
  const album = createLiveAlbum(native, () => {});
  let structuralCalls = 0;
  album.subscribeStructural(() => { structuralCalls += 1; });
  await album.start();
  structuralCalls = 0;
  let id0Calls = 0;
  let id1Calls = 0;
  let idLastCalls = 0;
  const lastId = `id-${total - 1}`;
  album.subscribeThumb("id-0", () => { id0Calls += 1; });
  album.subscribeThumb("id-1", () => { id1Calls += 1; });
  const unsubLast = album.subscribeThumb(lastId, () => { idLastCalls += 1; });
  album.retainVisible("grid", ids.slice(0, 25));
  await flushTasks();
  assert.equal(structuralCalls, 0);
  assert.equal(id0Calls, 1);
  assert.equal(id1Calls, 1);
  assert.equal(idLastCalls, 0);
  assert.equal(album.thumbUri("id-0"), "data:image/jpeg;base64,id-0");
  for (let start = 25; start < total; start += 25) {
    album.retainVisible("grid", ids.slice(start, start + 25));
    await flushTasks();
  }
  assert.equal(structuralCalls, 0);
  assert.equal(album.thumbCount(), MAX_THUMB_CACHE);
  assert.equal(album.thumbUri("id-0"), "");
  assert.equal(id0Calls, 2);
  assert.equal(idLastCalls, 1);
  assert.equal(album.thumbUri(lastId), `data:image/jpeg;base64,${lastId}`);
  unsubLast();
});

test("failThumb와 retryThumb도 subscribeStructural을 깨우지 않고 해당 id만 갱신한다", async () => {
  let retryGate: ReturnType<typeof deferred<string>> | null = null;
  const native = bridge({
    async thumbnail(id: string) {
      if (retryGate) return retryGate.promise;
      return "data:image/jpeg;base64," + id;
    },
  });
  const album = createLiveAlbum(native, () => {});
  let structuralCalls = 0;
  album.subscribeStructural(() => { structuralCalls += 1; });
  await album.start();
  album.retainVisible("grid", ["p1", "p2"]);
  await flushTasks();
  structuralCalls = 0;
  let p1Calls = 0;
  let p2Calls = 0;
  album.subscribeThumb("p1", () => { p1Calls += 1; });
  album.subscribeThumb("p2", () => { p2Calls += 1; });
  album.failThumb("p1");
  await flushTasks();
  assert.equal(structuralCalls, 0);
  assert.equal(p1Calls, 1);
  assert.equal(p2Calls, 0);
  assert.equal(album.isThumbFailed("p1"), true);
  assert.equal(album.thumbUri("p1"), "");
  retryGate = deferred<string>();
  album.retryThumb("p1");
  await flushTasks();
  assert.equal(p1Calls, 2);
  assert.equal(album.isThumbFailed("p1"), false);
  retryGate.resolve("data:image/jpeg;base64,p1-retried");
  await flushTasks();
  assert.equal(structuralCalls, 0);
  assert.equal(p1Calls, 3);
  assert.equal(p2Calls, 0);
  assert.equal(album.thumbUri("p1"), "data:image/jpeg;base64,p1-retried");
});
