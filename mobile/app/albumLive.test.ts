import assert from "node:assert/strict";
import { test } from "node:test";
import { albumFixtureKey, albumUsesFixture, createLiveAlbum, type AlbumBridge, type LiveView } from "./albumLive.ts";
import { composeLivePhotos, livePhase, openFailedCopy, photoLabel, sameIdList, takeOpenResult } from "./albumLiveFormat.ts";
import { createPhotoInputOwners } from "./photoInputOwners.ts";

const copy = "/tmp/HeiTuzPhotoLibrary-bc57ca1b-2dc0-41ab-a195-5b046bb887a9.heic";
const androidCopy = "/data/user/0/com.heituz.engineharness/cache/import-tmp/HeiTuzPhotoLibrary-bc57ca1b-2dc0-41ab-a195-5b046bb887a9.jpg";

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function flushMicrotasks() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function bridge(over: Partial<AlbumBridge> = {}): AlbumBridge & { thumbs: string[]; listed: number } {
  const api = {
    thumbs: [] as string[],
    listed: 0,
    async getAccess() { return "full"; },
    async requestAccess() { return "full"; },
    async listPhotos() {
      api.listed += 1;
      return JSON.stringify([{ id: "new", createdAt: 1_700_000_000_000 }, { id: "old", createdAt: 1_600_000_000_000 }]);
    },
    async thumbnail(id: string) { api.thumbs.push(id); return "data:image/jpeg;base64,AA"; },
    async openAsset() { return copy; },
    async manageLimited() {},
    getRevision() { return 1; },
  };
  return Object.assign(api, over);
}

test("iOS와 Android 기본은 실제 경로이고 픽스처 키나 web만 시험 모드다", () => {
  const previous = process.env[albumFixtureKey];
  try {
    delete process.env[albumFixtureKey];
    assert.equal(albumUsesFixture("ios"), false);
    assert.equal(albumUsesFixture("android"), false);
    assert.equal(albumUsesFixture("web"), true);
    process.env[albumFixtureKey] = "1";
    assert.equal(albumUsesFixture("ios"), true);
    assert.equal(albumUsesFixture("android"), true);
  } finally {
    if (previous === undefined) delete process.env[albumFixtureKey];
    else process.env[albumFixtureKey] = previous;
  }
});

test("연결 때는 권한만 읽고 요청은 누르기 전이다", async () => {
  let requested = 0;
  const native = bridge({
    async getAccess() { return "undetermined"; },
    async requestAccess() { requested += 1; return "denied"; },
  });
  const album = createLiveAlbum(native, () => {});
  await album.start();
  assert.equal(requested, 0);
  assert.equal(native.listed, 0);
  await album.request();
  assert.equal(requested, 1);
});

test("보이는 칸만 썸네일을 읽고 목록에서 빠진 칸은 갱신 뒤 버리며 유지된 썸네일은 보존한다", async () => {
  let listed = 0;
  const native = bridge({
    async listPhotos() {
      listed += 1;
      const photos = listed === 1
        ? [{ id: "keep", createdAt: 1_700_000_000_000 }, { id: "gone", createdAt: 1_600_000_000_000 }]
        : [{ id: "keep", createdAt: 1_700_000_000_100 }];
      return JSON.stringify(photos);
    },
  });
  const views: LiveView[] = [];
  const album = createLiveAlbum(native, () => {});
  album.subscribe((view) => views.push(view));
  await album.start();
  album.retainVisible("grid", ["keep", "gone"]);
  await flushMicrotasks();
  assert.deepEqual(native.thumbs, ["keep", "gone"]);
  assert.equal(views.at(-1)?.thumbs.has("gone"), true);
  native.getRevision = () => 2;
  await album.poll();
  await flushMicrotasks();
  assert.deepEqual(native.thumbs, ["keep", "gone"]);
  assert.equal(views.at(-1)?.thumbs.get("keep"), "data:image/jpeg;base64,AA");
  assert.equal(views.at(-1)?.thumbs.has("gone"), false);
});

test("revision이 같으면 poll은 다시 읽지 않고 바뀌면 수정본을 다시 읽는다", async () => {
  let revision = 3;
  const native = bridge({ getRevision: () => revision });
  const album = createLiveAlbum(native, () => {});
  await album.start();
  const reads = native.listed;
  album.poll();
  await Promise.resolve();
  assert.equal(native.listed, reads);
  revision = 4;
  await album.poll();
  assert.equal(native.listed, reads + 1);
});

test("늦은 open은 버리고 성공한 open만 경로를 돌려 준다", async () => {
  const gate = deferred<string>();
  const discarded: string[] = [];
  const native = bridge({ openAsset: () => gate.promise });
  const album = createLiveAlbum(native, (path) => discarded.push(path));
  await album.start();
  const pending = album.open("new");
  album.cancelOpen();
  gate.resolve(copy);
  assert.equal(await pending, null);
  assert.deepEqual(discarded, [copy]);
  const kept = await album.open("new");
  assert.deepEqual(kept, { ok: true, path: copy });
  assert.deepEqual(discarded, [copy]);
});

test("라벨은 식별자 대신 날짜나 사진 번호다", () => {
  assert.equal(photoLabel(1, 0), "사진 1");
  assert.match(photoLabel(1_700_000_000_000, 3), /일/);
});

test("poll과 화면 복귀는 권한 창을 열지 않는다", async () => {
  let requested = 0;
  let revision = 1;
  const native = bridge({
    async requestAccess() { requested += 1; return "full"; },
    getRevision: () => revision,
  });
  const album = createLiveAlbum(native, () => {});
  await album.start();
  revision = 2;
  await album.poll();
  await album.noteActive();
  assert.equal(requested, 0);
  assert.equal(native.listed > 1, true);
});

test("보이는 칸은 한 번만 요청하고 화면 밖 썸네일과 늦은 응답은 남기지 않는다", async () => {
  const gates: Array<ReturnType<typeof deferred<string>>> = [];
  let revision = 1;
  const native = bridge({
    getRevision: () => revision,
    async thumbnail() {
      const gate = deferred<string>();
      gates.push(gate);
      return gate.promise;
    },
  });
  const views: LiveView[] = [];
  const album = createLiveAlbum(native, () => {});
  album.subscribe((view) => views.push(view));
  await album.start();
  album.retainVisible("grid", ["new", "old"]);
  album.retainVisible("grid", ["new", "old"]);
  assert.equal(gates.length, 2);
  revision = 2;
  const polled = album.poll();
  for (let i = 0; i < 8 && gates.length < 4; i += 1) await Promise.resolve();
  assert.equal(gates.length, 4);
  album.retainVisible("grid", ["new"]);
  gates[2]?.resolve("data:image/jpeg;base64,NEW");
  gates[3]?.resolve("data:image/jpeg;base64,NEW2");
  await polled;
  gates[0]?.resolve("data:image/jpeg;base64,LATE");
  gates[1]?.resolve("data:image/jpeg;base64,LATE2");
  await flushMicrotasks();
  const last = views.at(-1);
  assert.equal(last?.thumbs.get("new"), "data:image/jpeg;base64,NEW");
  assert.equal(last?.thumbs.has("old"), false);
});

test("이어진 열기는 앞의 복사본을 버린다", async () => {
  const first = deferred<string>();
  const second = deferred<string>();
  const later = "/tmp/HeiTuzPhotoLibrary-later.heic";
  let calls = 0;
  const discarded: string[] = [];
  const native = bridge({
    openAsset: () => {
      calls += 1;
      return calls === 1 ? first.promise : second.promise;
    },
  });
  const album = createLiveAlbum(native, (path) => discarded.push(path));
  await album.start();
  const early = album.open("new");
  const kept = album.open("new");
  second.resolve(later);
  first.resolve(copy);
  assert.equal(await early, null);
  assert.deepEqual(await kept, { ok: true, path: later });
  assert.deepEqual(discarded, [copy]);
});

test("같은 칸 목록은 상태 갱신을 만들지 않는다", () => {
  const ids = new Set(["a", "b"]);
  assert.equal(sameIdList(ids, ["b", "a"]), true);
  assert.equal(sameIdList(ids, ["a"]), false);
  assert.equal(sameIdList(ids, ["a", "c"]), false);
});

test("원본 실패만 안내하고 취소된 열기는 조용하다", async () => {
  const native = bridge({
    async openAsset() { throw new Error("HeiTuzPhotoLibrary.openAsset(): network"); },
  });
  const album = createLiveAlbum(native, () => {});
  await album.start();
  assert.deepEqual(await album.open("new"), { ok: false, message: openFailedCopy });
  native.openAsset = async () => { throw new Error("사진을 찾지 못했어요."); };
  assert.deepEqual(await album.open("new"), { ok: false, message: "사진을 찾지 못했어요." });
  let rejectOpen: (error: Error) => void = () => {};
  native.openAsset = () => new Promise<string>((_resolve, reject) => { rejectOpen = reject; });
  const pending = album.open("new");
  album.cancelOpen();
  rejectOpen(new Error("사진을 찾지 못했어요."));
  assert.equal(await pending, null);
  const photos = composeLivePhotos([{ id: "b", createdAt: 1_700_000_000_000 }, { id: "a", createdAt: 1_700_000_000_000 }]);
  assert.deepEqual(photos.map((photo) => photo.id), ["a", "b"]);
  assert.match(photos[0]?.label ?? "", /일/);
  assert.equal(livePhase({ access: "limited", photos: [], loading: false, error: null, queryFailed: false, booting: false }), "empty");
});

test("거부 뒤 도착한 원본은 버리고 성공 결과는 마운트 중에만 넘긴다", async () => {
  const gate = deferred<string>();
  let access = "full";
  const discarded: string[] = [];
  const native = bridge({
    async getAccess() { return access; },
    openAsset: () => gate.promise,
  });
  const album = createLiveAlbum(native, (path) => discarded.push(path));
  await album.start();
  const pending = album.open("new");
  access = "denied";
  await album.noteActive();
  gate.resolve(copy);
  assert.equal(await pending, null);
  assert.deepEqual(discarded, [copy]);
  const seen: string[] = [];
  const dropped: string[] = [];
  takeOpenResult({ ok: true, path: copy }, true, "new", (path) => seen.push(path), (path) => dropped.push(path));
  takeOpenResult({ ok: true, path: copy }, false, "new", (path) => seen.push(path), (path) => dropped.push(path));
  takeOpenResult(null, true, "new", (path) => seen.push(path), (path) => dropped.push(path));
  assert.deepEqual(seen, [copy]);
  assert.deepEqual(dropped, [copy]);
});

test("복귀하면 제한 권한 이름과 변경 카운터가 같아도 현재 허용 사진을 다시 읽는다", async () => {
  let id = "first";
  const native = bridge({
    async getAccess() { return "limited"; },
    async listPhotos() { return JSON.stringify([{ id, createdAt: 1 }]); },
  });
  const album = createLiveAlbum(native, () => {});
  const views: LiveView[] = [];
  album.subscribe((view) => views.push(view));
  await album.start();
  id = "replacement";
  await album.noteActive();
  assert.deepEqual(views.at(-1)?.photos.map((photo) => photo.id), ["replacement"]);
});

test("manageLimited가 선택 사진을 바꾸거나 전체 접근으로 승격하면 새 목록을 반영한다", async () => {
  let access = "limited";
  let items = [{ id: "one", createdAt: 1_700_000_000_000 }];
  const native = bridge({
    async getAccess() { return access; },
    async listPhotos() { return JSON.stringify(items); },
    async manageLimited() {
      if (items.length === 1) {
        items = [{ id: "two", createdAt: 1_700_000_002_000 }, { id: "one", createdAt: 1_700_000_000_000 }];
      } else {
        access = "full";
        items = [{ id: "all", createdAt: 1_700_000_003_000 }];
      }
    },
  });
  const views: LiveView[] = [];
  const album = createLiveAlbum(native, () => {});
  album.subscribe((view) => views.push(view));
  await album.start();
  assert.equal(views.at(-1)?.access, "limited");
  assert.deepEqual(views.at(-1)?.photos.map((photo) => photo.id), ["one"]);
  await album.manageLimited();
  assert.equal(views.at(-1)?.access, "limited");
  assert.deepEqual(views.at(-1)?.photos.map((photo) => photo.id), ["two", "one"]);
  await album.manageLimited();
  assert.equal(views.at(-1)?.access, "full");
  assert.deepEqual(views.at(-1)?.photos.map((photo) => photo.id), ["all"]);
});

test("Android 캐시 임시 사본 경로도 취소된 열기에서 소유자 정리로 삭제된다", async () => {
  const gate = deferred<string>();
  const removed: string[] = [];
  const owners = createPhotoInputOwners((path) => removed.push(path));
  const native = bridge({ openAsset: () => gate.promise });
  const album = createLiveAlbum(native, owners.discard);
  await album.start();
  const pending = album.open("new");
  album.cancelOpen();
  gate.resolve(androidCopy);
  assert.equal(await pending, null);
  assert.deepEqual(removed, [androidCopy]);
});
