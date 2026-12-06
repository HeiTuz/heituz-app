import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { faceReducer, initialState } from "./faceModel";
import { createFaceStorage, type FaceStorageFiles } from "./faceStorageCore";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "heituz-face-storage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const privateRoot = join(root, "face-enrollment");
  const path = (name: string) => join(privateRoot, name);
  const files: FaceStorageFiles = {
    list: () => existsSync(privateRoot) ? readdirSync(privateRoot, { withFileTypes: true })
      .filter((entry) => entry.isFile()).map((entry) => entry.name) : [],
    uri: (name) => pathToFileURL(path(name)).href,
    hasImage: (name) => existsSync(path(name)) && statSync(path(name)).isFile() && statSync(path(name)).size > 0,
    read: (name) => readFileSync(path(name), "utf8"),
    write: (name, contents) => {
      mkdirSync(privateRoot, { recursive: true });
      writeFileSync(path(name), contents);
    },
    copy: (source, name) => {
      mkdirSync(privateRoot, { recursive: true });
      copyFileSync(new URL(source), path(name));
    },
    rename: (source, target) => renameSync(path(source), path(target)),
    remove: (name) => rmSync(path(name)),
  };
  const original = (name: string) => {
    writeFileSync(join(root, name), name);
    return pathToFileURL(join(root, name)).href;
  };
  return { files, original, open: () => createFaceStorage(files), path };
}

function front(path: string) {
  return faceReducer(initialState, { type: "useFrontPhoto", path });
}

const FAIL = new Error("injected disk failure");

test("컷과 전신시트를 개별 복사하고, 확정한 시험 미리보기는 컷 삭제와 재시작 후에도 읽는다", (t) => {
  const { files, original, open } = fixture(t);
  const source = original("front.jpg");
  const body = original("body.png");
  const store = open();
  const first = store.save(front(source), body);
  assert.notEqual(first.state.shots[0], source);
  assert.notEqual(first.bodySheet, body);
  const requested = faceReducer(first.state, { type: "requestSheet" });
  assert.ok(requested.pending);
  assert.equal(store.save(requested, first.bodySheet).state.pending, requested.pending);
  const preview = faceReducer(requested, {
    type: "sheetReady", id: requested.pending.id, image: { path: requested.pending.shots[0]!, origin: "preview" },
  });
  assert.ok(preview.result);
  assert.equal(store.save(preview, first.bodySheet).state.result, preview.result);
  const selected = faceReducer(preview, { type: "confirmSheet", sheet: preview.result });
  const saved = store.save(selected, first.bodySheet);
  assert.equal(saved.state.result, preview.result);
  assert.notEqual(saved.state.confirmed?.path, first.state.shots[0]);
  assert.deepEqual(saved.state.confirmed?.shots, first.state.shots);
  const cleared = store.save(faceReducer(saved.state, { type: "clearShots" }), saved.bodySheet);
  const restored = open().load();
  assert.deepEqual(restored.state.shots, initialState.shots);
  assert.deepEqual(restored.state.confirmed, cleared.state.confirmed);
  assert.deepEqual(restored.state.confirmed?.shots, initialState.shots);
  assert.equal(restored.state.result, null);
  assert.equal(restored.state.pending, null);
  assert.equal(restored.bodySheet, cleared.bodySheet);
  assert.equal(readFileSync(new URL(restored.state.confirmed!.path), "utf8"), "front.jpg");
  assert.equal(readFileSync(new URL(restored.bodySheet!), "utf8"), "body.png");
  assert.equal(files.list().some((name) => name.startsWith("shot-")), false);
  store.save(faceReducer(cleared.state, { type: "deleteAll" }), null);
  assert.deepEqual(files.list(), []);
  assert.equal(existsSync(new URL(source)), true);
  assert.equal(existsSync(new URL(body)), true);
});

for (const operation of ["copy", "write", "rename"] as const) {
  test(`${operation} 중 실패하면 기존 세대와 외부 원본을 보존한다`, (t) => {
    const { files, original, open } = fixture(t);
    const originalShot = original("original.jpg");
    const replacement = original("replacement.jpg");
    const saved = open().save(front(originalShot), null);
    const before = files.list();
    const copy = files.copy;
    const write = files.write;
    if (operation === "copy") files.copy = (source, name) => { copy(source, name); throw FAIL; };
    if (operation === "write") files.write = (name) => { write(name, "{"); throw FAIL; };
    if (operation === "rename") files.rename = () => { throw FAIL; };
    assert.throws(() => open().save(front(replacement), null), FAIL);
    assert.deepEqual(files.list(), before);
    assert.deepEqual(open().load(), saved);
    assert.equal(existsSync(new URL(replacement)), true);
    if (operation !== "copy") {
      assert.throws(() => open().save(initialState, null), FAIL);
      assert.deepEqual(open().load(), saved);
    }
  });
}

test("누락된 컷과 고아 파일을 정리하면서 recorded 확정 시트를 복구한다", (t) => {
  const { files, original, open } = fixture(t);
  const store = open();
  const shot = original("front.jpg");
  const recorded = original("recorded.png");
  const state = faceReducer(initialState, { type: "setShot", index: 0, path: shot, warning: "기울어짐" });
  const saved = store.save({ ...state, confirmed: { path: recorded, shots: state.shots, beauty: "original", makeup: "keep", origin: "recorded" } }, original("body.png"));
  rmSync(new URL(saved.state.shots[0]!));
  rmSync(new URL(saved.bodySheet!));
  files.write("shot-0000000000000000-0.jpg", "orphan");
  files.write("state-9999999999999999.tmp", "{");
  files.write("work.json", "unrelated");
  const recovered = open().load();
  assert.deepEqual(recovered.state.shots, initialState.shots);
  assert.deepEqual(recovered.state.warnings, initialState.warnings);
  assert.deepEqual(recovered.state.confirmed?.shots, initialState.shots);
  assert.equal(recovered.state.confirmed?.origin, "recorded");
  assert.equal(recovered.bodySheet, null);
  assert.equal(files.list().some((name) => name.endsWith(".tmp") || name.startsWith("shot-")), false);
  assert.equal(files.read("work.json"), "unrelated");
  rmSync(new URL(recovered.state.confirmed!.path));
  assert.equal(open().load().state.confirmed, null);
});

test("삭제 정리 중 실패해도 이전 등록자료가 부활하지 않는다", (t) => {
  const { files, original, open } = fixture(t);
  const saved = open().save(front(original("front.jpg")), null);
  const before = files.list();
  const remove = files.remove;
  files.remove = (name) => {
    if (before.includes(name)) throw FAIL;
    remove(name);
  };
  open().save(faceReducer(saved.state, { type: "deleteAll" }), null);
  assert.ok(files.list().length > before.length);
  assert.deepEqual(open().load().state, initialState);
  files.remove = remove;
  assert.deepEqual(open().load().state, initialState);
  assert.deepEqual(files.list(), []);
});

test("메타데이터의 외부 경로를 거부하고 명시적 삭제로 저장소를 초기화한다", (t) => {
  const { files, original, open } = fixture(t);
  const source = original("front.jpg");
  open().save(front(source), null);
  const meta = files.list().find((name) => name.endsWith(".json"));
  assert.ok(meta);
  const manifest = JSON.parse(files.read(meta));
  manifest.face.shots[0] = "../front.jpg";
  files.write(meta, JSON.stringify(manifest));
  assert.throws(() => open().load(), /저장 형식/);
  open().save(initialState, null);
  assert.deepEqual(files.list(), []);
  assert.equal(existsSync(new URL(source)), true);
});

test("옛 5단계 체형 값은 읽되 null로 복원하고 체형 시트는 남긴다", (t) => {
  const { files, original, open } = fixture(t);
  const saved = open().save(front(original("front.jpg")), original("body.png"));
  const name = files.list().find((entry) => /^state-\d{16}\.json$/.test(entry))!;
  const manifest = JSON.parse(files.read(name));
  manifest.face.body = "medium";
  files.write(name, JSON.stringify(manifest));
  const loaded = open().load();
  assert.equal(loaded.state.body, null);
  assert.equal(loaded.bodySheet, saved.bodySheet);
});

test("새 체형 선택은 저장과 복원을 거쳐 그대로 남는다", (t) => {
  const { original, open } = fixture(t);
  const state = faceReducer(front(original("front.jpg")), { type: "setBody", value: "m_sturdy" });
  open().save(state, null);
  assert.equal(open().load().state.body, "m_sturdy");
});

test("옛 앱이 4단계 strength로 저장한 기록도 같은 뜻의 두 축으로 읽는다", (t) => {
  const { files, original, open } = fixture(t);
  const recorded = original("recorded.png");
  const state = faceReducer(initialState, { type: "setShot", index: 0, path: original("front.jpg") });
  const saved = open().save({ ...state, beauty: "pretty", makeup: "keep", confirmed: { path: recorded, shots: state.shots, beauty: "natural", makeup: "remove", origin: "recorded" } }, null);
  assert.equal(saved.state.beauty, "pretty");
  const name = files.list().find((entry) => /^state-\d{16}\.json$/.test(entry))!;
  const manifest = JSON.parse(files.read(name));
  const legacy = (face: Record<string, unknown>, strength: string) => {
    const rest = Object.fromEntries(Object.entries(face).filter(([k]) => k !== "beauty" && k !== "makeup"));
    return { ...rest, strength };
  };
  manifest.face = { ...legacy(manifest.face, "r2"), confirmed: legacy(manifest.face.confirmed, "bare") };
  files.write(name, JSON.stringify(manifest));
  const loaded = open().load();
  assert.deepEqual([loaded.state.beauty, loaded.state.makeup], ["pretty", "keep"]);
  assert.deepEqual([loaded.state.confirmed?.beauty, loaded.state.confirmed?.makeup], ["natural", "remove"]);
});
