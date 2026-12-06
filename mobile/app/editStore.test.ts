import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkItem } from "./firstFlow";
import {
  dropFaceValues, extensionOf, filesToDelete, formatBytes, isKeptAsSource, orphanRemovals, orphanReport, mayWrite, needsCopy, normalizeWork, placeOriginal, planReopen,
  pickWork, planFirstWrite, readWorkText, sourceFor, startupPlan, sweepPlan, UNREADABLE, type OriginalPort, type ReopenFacts, type SourceRef, type WorkText,
} from "./editStore";

const sha = (char: string) => char.repeat(64);
const original = (char: string, ext = "heic") => `originals/${sha(char)}.${ext}`;
const item = (token: string, extra: Partial<WorkItem> = {}): WorkItem =>
  ({ id: `file:///docs/edits/${token}.png`, path: `file:///docs/edits/${token}.png`, sourceId: `file:///docs/edits/${token}.png`, ...extra });
const linked = (token: string, source: SourceRef) => item(token, { edit: { source } });
const copyOf = (char: string): SourceRef => ({ kind: "copy", file: original(char), sha256: sha(char) });

test("원본 복사가 중간에 실패해도 잘린 파일이 해시 이름으로 남지 않고 다음 저장이 새로 복사한다", () => {
  const disk = new Map<string, number>();
  let failNext = true;
  const port = (): OriginalPort => ({
    sourceSize: () => 100,
    sizeOf: (file) => disk.get(file) ?? null,
    copyTo: (temp) => { disk.set(temp, 40); if (failNext) { failNext = false; throw new Error("disk full"); } disk.set(temp, 100); },
    move: (temp, file) => { disk.set(file, disk.get(temp) ?? 0); disk.delete(temp); },
    remove: (file) => { disk.delete(file); },
  });
  const file = original("a");
  assert.throws(() => placeOriginal(port(), file, "originals/.tmp-1"), /disk full/);
  assert.deepEqual([...disk.keys()], []);
  placeOriginal(port(), file, "originals/.tmp-2");
  assert.deepEqual([...disk.entries()], [[file, 100]]);
});

test("크기가 같은 원본은 다시 복사하지 않고, 크기가 다른 같은 이름은 덮지 않고 던진다", () => {
  const file = original("b");
  const copies: string[] = [];
  const disk = new Map<string, number>([[file, 100]]);
  const port: OriginalPort = {
    sourceSize: () => 100,
    sizeOf: (name) => disk.get(name) ?? null,
    copyTo: (temp) => { copies.push(temp); disk.set(temp, 100); },
    move: (temp, name) => { disk.set(name, disk.get(temp) ?? 0); disk.delete(temp); },
    remove: (name) => { disk.delete(name); },
  };
  placeOriginal(port, file, "originals/.tmp-1");
  assert.deepEqual(copies, []);
  disk.set(file, 30);
  assert.throws(() => placeOriginal(port, file, "originals/.tmp-2"), /다른 크기/);
  assert.deepEqual(copies, []);
  assert.deepEqual([...disk.entries()], [[file, 30]]);
});

test("다른 저장이 먼저 같은 원본을 넣었으면 tmp만 지우고 성공한다", () => {
  const file = original("c");
  const disk = new Map<string, number>();
  const port: OriginalPort = {
    sourceSize: () => 100,
    sizeOf: (name) => disk.get(name) ?? null,
    copyTo: (temp) => { disk.set(temp, 100); disk.set(file, 100); },
    move: () => { throw new Error("옮기면 안 된다"); },
    remove: (name) => { disk.delete(name); },
  };
  placeOriginal(port, file, "originals/.tmp-1");
  assert.deepEqual([...disk.keys()], [file]);
});

type Disk = { work: string | null; bad: string[]; originals: Set<string>; root: Set<string> };

/** previewFiles의 시작 순서와 같다: 읽기 → 깨진 파일 치우기 → 정리 → 첫 쓰기 판단. */
function boot(disk: Disk) {
  const plan = startupPlan(disk.work, { originals: [...disk.originals], root: [...disk.root] });
  if (plan.bad && disk.work !== null) { disk.bad.push(disk.work); disk.root.add(`work.json.bad-${disk.bad.length}`); disk.work = null; }
  for (const name of plan.remove) {
    if (name.startsWith("originals/")) disk.originals.delete(name.slice("originals/".length));
    else disk.root.delete(name);
  }
  if (mayWrite(plan.ok, plan.items, plan.items)) disk.work = JSON.stringify(plan.items);
  return plan;
}

test("work.json이 깨진 뒤 두 번 기동해도 원본과 레시피를 지우지 않는다", () => {
  const disk: Disk = {
    work: "{\"truncated\": [",
    bad: [],
    originals: new Set([`${sha("d")}.heic`, ".tmp-old"]),
    root: new Set(["1-1.png", "1-1.recipe.json"]),
  };
  const first = boot(disk);
  assert.equal(first.ok, false);
  assert.equal(disk.work, null);
  assert.equal(disk.bad.length, 1);
  assert.ok(disk.originals.has(`${sha("d")}.heic`));
  assert.ok(disk.root.has("1-1.recipe.json"));
  const second = boot(disk);
  assert.equal(second.ok, false);
  assert.equal(disk.work, null);
  assert.ok(disk.originals.has(`${sha("d")}.heic`));
  assert.ok(disk.originals.has(".tmp-old"));
  assert.ok(disk.root.has("1-1.recipe.json"));
});

test("깨짐 뒤 새 항목이 저장돼 work.json이 다시 읽혀도, 격리된 목록의 원본과 레시피는 지우지 않는다", () => {
  const disk: Disk = {
    work: "{\"truncated\": [", bad: [],
    originals: new Set([`${sha("d")}.heic`]), root: new Set(["1-1.png", "1-1.recipe.json"]),
  };
  boot(disk);
  disk.work = JSON.stringify([item("5-1")]);
  const next = boot(disk);
  assert.equal(next.ok, true);
  assert.deepEqual(next.remove, []);
  assert.ok(disk.originals.has(`${sha("d")}.heic`));
  assert.ok(disk.root.has("1-1.recipe.json"));
});

test("work.json이 없는 기동도 정리하지 않고, 정상 기동만 참조 없는 파일을 치운다", () => {
  const disk: Disk = { work: null, bad: [], originals: new Set([`${sha("e")}.png`]), root: new Set(["2-1.recipe.json"]) };
  boot(disk);
  assert.equal(disk.originals.size, 1);
  assert.equal(disk.work, null);
  const kept = linked("3-1", copyOf("f"));
  const healthy: Disk = {
    work: JSON.stringify([kept]),
    bad: [],
    originals: new Set([`${sha("f")}.heic`, `${sha("9")}.heic`, ".tmp-x", "notes.txt"]),
    root: new Set(["3-1.png", "3-1.recipe.json", "7-7.recipe.json", "9-9.png"]),
  };
  const plan = boot(healthy);
  assert.equal(plan.ok, true);
  assert.deepEqual([...healthy.originals].sort(), [`${sha("f")}.heic`, "notes.txt"].sort());
  assert.deepEqual([...healthy.root].sort(), ["3-1.png", "3-1.recipe.json", "9-9.png"]);
});

test("읽지 못한 프로세스는 처음 만든 빈 목록을 쓰지 않고 이후 바뀐 목록부터 쓴다", () => {
  const initial: WorkItem[] = [];
  assert.equal(mayWrite(false, initial, initial), false);
  assert.equal(mayWrite(false, initial, [item("1-1")]), true);
  assert.equal(mayWrite(true, initial, initial), true);
});

test("work.json 본문이 배열이 아니면 깨진 것으로 본다", () => {
  assert.deepEqual(readWorkText(null), { items: [], ok: false, bad: false, unreadable: false });
  assert.equal(readWorkText("{}").bad, true);
  assert.equal(readWorkText("not json").ok, false);
  assert.deepEqual(readWorkText("[]"), { items: [], ok: true, bad: false, unreadable: false });
});

test("경로를 바꾼 원본 이름은 거부하고 항목은 살린다", () => {
  const bad = (file: string) => normalizeWork({ ...item("1-1"), edit: { source: { kind: "copy", file, sha256: sha("a") } } });
  for (const file of [
    "originals/../../x.heic", "../1-1.png", "/etc/passwd", "originals/" + sha("a") + ".HEIC",
    "originals/" + sha("a") + "/x.heic", "originals/short.heic", "1-1.png/../2-2.png", "1-1.jpg",
  ]) {
    const next = bad(file);
    assert.equal(next.edit, undefined, file);
    assert.equal(next.id, item("1-1").id);
  }
  const wrongSha = normalizeWork({ ...item("1-1"), edit: { source: { kind: "copy", file: original("a"), sha256: "ABC" } } });
  assert.equal(wrongSha.edit, undefined);
  const kind = normalizeWork({ ...item("1-1"), edit: { source: { kind: "link", file: original("a"), sha256: sha("a") } as never } });
  assert.equal(kind.edit, undefined);
  const good = normalizeWork(linked("1-1", copyOf("a")));
  assert.deepEqual(good.edit, { source: copyOf("a") });
  const asset = normalizeWork(linked("1-1", { kind: "asset", assetId: "AB12/L0/001", sha256: sha("b") }));
  assert.equal(asset.edit?.source.kind, "asset");
});

test("지우는 파일 이름은 정해진 모양만 돌려주고 조작된 링크는 무시한다", () => {
  const forged = { ...item("1-1"), videoPath: "file:///docs/edits/../../secret.mp4", edit: { source: { kind: "copy" as const, file: "originals/../../x", sha256: sha("a") } } };
  assert.deepEqual(filesToDelete(forged, []), ["1-1.png", "1-1.recipe.json"]);
  const strange = item("1-1", { path: "file:///etc/passwd" });
  assert.deepEqual(filesToDelete(strange, []), []);
});

test("같은 원본을 쓰는 보정본을 하나 지우면 원본을 남기고 마지막을 지울 때 함께 지운다", () => {
  const a = linked("1-1", copyOf("a"));
  const b = linked("2-1", copyOf("a"));
  assert.deepEqual(filesToDelete(a, [b]), ["1-1.png", "1-1.recipe.json"]);
  assert.deepEqual(filesToDelete(b, []), ["2-1.png", "2-1.recipe.json", original("a")]);
});

test("영상이 있는 항목은 mp4와 레시피까지 지우고 앨범 원본은 건드리지 않는다", () => {
  const withVideo = item("4-1", { videoPath: "file:///docs/edits/4-2.mp4", edit: { source: { kind: "asset", assetId: "X", sha256: sha("c") } } });
  assert.deepEqual(filesToDelete(withVideo, []), ["4-1.png", "4-2.mp4", "4-1.recipe.json"]);
});

test("생성 결과가 다른 보정본의 원본이면 지워도 파일을 남기고 보정본을 지울 때 회수한다", () => {
  const parent = item("5-1", { trial: true, generated: true });
  const child = linked("6-1", { kind: "copy", file: "5-1.png", sha256: sha("d") });
  assert.deepEqual(filesToDelete(parent, [child]), ["5-1.recipe.json"]);
  assert.deepEqual(filesToDelete(child, []), ["6-1.png", "6-1.recipe.json", "5-1.png"]);
  assert.deepEqual(filesToDelete(child, [parent]), ["6-1.png", "6-1.recipe.json"]);
});

test("삭제 확인 문구용: 남은 보정본이 이 결과를 원본으로 쓸 때만 참", () => {
  const parent = item("5-1", { trial: true, generated: true });
  const child = linked("6-1", { kind: "copy", file: "5-1.png", sha256: sha("d") });
  assert.equal(isKeptAsSource(parent, [child]), true);
  assert.equal(isKeptAsSource(parent, [linked("7-1", copyOf("a"))]), false);
  assert.equal(isKeptAsSource(parent, [linked("7-1", { kind: "asset", assetId: "A", sha256: sha("d") })]), false);
  assert.equal(isKeptAsSource(child, [parent]), false);
  assert.equal(isKeptAsSource(parent, [item("5-1", { trial: true, generated: true })]), true); // 같은 png를 다른 항목이 가리켜도 파일은 남는다
});

test("정리는 참조 없는 해시 원본·tmp·레시피만 고른다", () => {
  const items = [linked("1-1", copyOf("a")), linked("2-1", { kind: "asset", assetId: "Z", sha256: sha("b") })];
  const plan = sweepPlan(items, true, {
    originals: [`${sha("a")}.heic`, `${sha("c")}.heic`, ".tmp-abc", "readme.txt"],
    root: ["1-1.png", "1-1.recipe.json", "2-1.recipe.json", "8-8.recipe.json", "8-8.png", "work.json"],
  });
  assert.deepEqual(plan.sort(), [`originals/${sha("c")}.heic`, "originals/.tmp-abc", "8-8.recipe.json"].sort());
  assert.deepEqual(sweepPlan(items, false, { originals: [".tmp-abc"], root: ["8-8.recipe.json"] }), []);
});

test("저장 출처: 다시 연 사진은 해시 없이 그대로, 앨범은 asset, 앱 결과는 이름만, 나머지는 사본", () => {
  const hashes: string[] = [];
  const hash = () => { hashes.push("x"); return sha("7"); };
  const reopened = copyOf("1");
  assert.deepEqual(sourceFor({ path: "/tmp/x.heic", source: reopened, assetId: "A" }, hash), reopened);
  assert.equal(hashes.length, 0);
  assert.deepEqual(sourceFor({ path: "/tmp/HeiTuzPhotoLibrary-1.heic", assetId: "A/B" }, hash), { kind: "asset", assetId: "A/B", sha256: sha("7") });
  assert.deepEqual(sourceFor({ path: "file:///docs/edits/12-3.png" }, hash), { kind: "copy", file: "12-3.png", sha256: sha("7") });
  const picked = sourceFor({ path: "file:///cache/HeiTuzPhotoLibrary-1.HEIC" }, hash);
  assert.deepEqual(picked, { kind: "copy", file: original("7", "heic"), sha256: sha("7") });
  assert.equal(needsCopy(picked), true);
  assert.equal(needsCopy({ kind: "copy", file: "12-3.png", sha256: sha("7") }), false);
  assert.equal(needsCopy({ kind: "asset", assetId: "A", sha256: sha("7") }), false);
  assert.equal(sourceFor({ path: "file:///cache/other/12-3.png" }, hash).kind, "copy");
  assert.equal((sourceFor({ path: "file:///cache/other/12-3.png" }, hash) as { file: string }).file, original("7", "png"));
  assert.equal(extensionOf("/a/b/noext"), "img");
  assert.equal(extensionOf("/a/b/photo.JPEG"), "jpeg");
});

const facts = (over: Partial<ReopenFacts> = {}): ReopenFacts =>
  ({ edit: { source: copyOf("a") }, recipe: "ok", original: "ok", sha: "same", ...over });

test("다시 열기 결정표", () => {
  assert.deepEqual(planReopen(facts({ edit: undefined })), { kind: "plain" });
  assert.deepEqual(planReopen(facts({ recipe: "missing" })), { kind: "fallback", notice: "recipe" });
  assert.deepEqual(planReopen(facts({ recipe: "invalid" })), { kind: "fallback", notice: "recipe" });
  assert.deepEqual(planReopen(facts({ original: "missing" })), { kind: "fallback", notice: "original" });
  assert.deepEqual(planReopen(facts({ original: "failed" })), { kind: "fallback", notice: "original" });
  assert.deepEqual(planReopen(facts({ original: "denied" })), { kind: "fallback", notice: "access" });
  assert.deepEqual(planReopen(facts()), { kind: "replay", dropAuto: false, changed: false });
  assert.deepEqual(planReopen(facts({ sha: "changed" })), { kind: "replay", dropAuto: true, changed: true });
  assert.equal(dropFaceValues(sha("a"), sha("b")), true);
  assert.equal(dropFaceValues(sha("a"), sha("a")), false);
  assert.equal(dropFaceValues(null, sha("b")), false);
  assert.equal(dropFaceValues(sha("a"), null), true);
});

test("work.json을 못 읽은 것은 깨진 것이 아니라서 격리하지 않고 정리도 멈춘다", () => {
  const read = readWorkText(UNREADABLE);
  assert.deepEqual([read.ok, read.bad, read.unreadable], [false, false, true]);
  const plan = startupPlan(UNREADABLE, { originals: [`${sha("d")}.heic`, ".tmp-old"], root: ["1-1.recipe.json"] });
  assert.deepEqual([plan.ok, plan.bad, plan.unreadable, plan.remove], [false, false, true, []]);
  assert.equal(mayWrite(plan.ok, plan.items, plan.items), false);
});

test("통째로 읽히는 work.json.next가 있으면 정상인 work.json보다 next를 쓴다(next는 더 새 목록이다)", () => {
  const main = JSON.stringify([item("1-1")]);
  const picked = pickWork(main, JSON.stringify([item("2-2"), item("1-1")]));
  assert.deepEqual(picked.items, [item("2-2"), item("1-1")]);
  assert.equal(pickWork(main, "{\"truncated\": [").ok, true);
  assert.deepEqual(pickWork(main, "{\"truncated\": [").items, [item("1-1")]);
});

test("main을 옮기기 직전에 멈췄어도 시작 정리가 새 항목의 레시피와 원본을 지우지 않는다", () => {
  const added = linked("2-2", copyOf("b"));
  const next = JSON.stringify([added, linked("1-1", copyOf("a"))]);
  const main = JSON.stringify([linked("1-1", copyOf("a"))]);
  const plan = startupPlan(main, { originals: [`${sha("a")}.heic`, `${sha("b")}.heic`], root: ["1-1.recipe.json", "2-2.recipe.json"] }, next);
  assert.deepEqual(plan.remove, []);
  assert.equal(plan.items.length, 2);
});

test("main이 없거나 깨졌고 next를 못 읽었으면 unreadable로 알려 유일한 사본을 덮지 않게 한다", () => {
  for (const main of [null, "{\"truncated\": [", "{}"] as WorkText[]) {
    const picked = pickWork(main, UNREADABLE);
    assert.deepEqual([picked.ok, picked.unreadable], [false, true]);
  }
  // main이 정상이어도 더 새 next를 못 읽었으니 정리는 멈춘다.
  const plan = startupPlan(JSON.stringify([linked("1-1", copyOf("a"))]), { originals: [`${sha("9")}.heic`], root: ["7-7.recipe.json"] }, UNREADABLE);
  assert.deepEqual([plan.ok, plan.unreadable, plan.remove], [true, true, []]);
});

test("못 읽은 채 시작한 뒤 첫 쓰기에서 다시 읽어 보고, 읽히면 옛 목록을 합치고, 아직 못 읽으면 치운다", () => {
  const fresh = [item("9-9")];
  const old = JSON.stringify([item("1-1"), item("9-9")]);
  const merged = planFirstWrite(old, null, fresh, true);
  assert.deepEqual(merged.items.map((entry) => entry.id), [fresh[0].id, item("1-1").id]);
  assert.deepEqual([merged.asideMain, merged.asideNext], [false, false]);
  // 지금은 next만 읽히고 main은 아직 못 읽는다.
  const onlyNext = planFirstWrite(UNREADABLE, JSON.stringify([item("1-1")]), fresh, true);
  assert.equal(onlyNext.items.length, 2);
  assert.deepEqual([onlyNext.asideMain, onlyNext.asideNext], [true, false]);
  // 둘 다 못 읽으면 새 항목만 쓰고 못 읽은 파일은 옆으로 치운다.
  const stuck = planFirstWrite(UNREADABLE, UNREADABLE, fresh, true);
  assert.deepEqual([stuck.items, stuck.asideMain, stuck.asideNext], [fresh, true, true]);
  // 시작 때 이미 화면에 올린 목록이면 합치지 않는다(지운 항목이 되살아나지 않게).
  assert.deepEqual(planFirstWrite(old, UNREADABLE, fresh, false).items, fresh);
});

test("work.json이 없거나 잘리거나 못 읽혔을 때 통째로 읽히는 work.json.next로 되살린다", () => {
  const next = JSON.stringify([item("3-3")]);
  const mains: WorkText[] = [null, "{\"truncated\": [", "{}", UNREADABLE];
  for (const main of mains) {
    const picked = pickWork(main, next);
    assert.deepEqual([picked.ok, picked.bad, picked.unreadable], [true, false, false]);
    assert.deepEqual(picked.items, [item("3-3")]);
  }
  const plan = startupPlan("{\"truncated\": [", { originals: [], root: ["3-3.png"] }, next);
  assert.deepEqual([plan.ok, plan.bad], [true, false]);
  assert.equal(plan.items.length, 1);
});

test("work.json.next도 쓰다 만 것이면 work.json을 읽은 결과 그대로 둔다", () => {
  const partial = "[{\"id\":";
  assert.equal(pickWork("{\"truncated\": [", partial).bad, true);
  assert.equal(pickWork(null, partial).bad, false);
  assert.equal(pickWork(UNREADABLE, partial).unreadable, true);
  assert.equal(pickWork(null, UNREADABLE).ok, false);
});

const file = (name: string, bytes = 1000) => ({ name, bytes });
const okRead = { ok: true, unreadable: false };
const scan = (over: Partial<Parameters<typeof orphanReport>[0]> = {}) => orphanReport({
  persisted: [], live: [], read: okRead, root: [], kept: [], ...over,
});

test("남은 파일 정리: 목록에 없는 결과 png·mp4만 고아이고, 목록에 있는 것·work.json·레시피·originals는 세지 않는다", () => {
  const report = scan({
    persisted: [item("1-1", { videoPath: "file:///docs/edits/1-3.mp4" })],
    root: [file("1-1.png"), file("1-3.mp4"), file("2-1.png", 500), file("2-2.mp4", 700), file("work.json"), file("work.json.next"),
      file("2-1.recipe.json"), file("quick-pending.json")],
  });
  assert.deepEqual(report, { block: null, files: [file("2-1.png", 500), file("2-2.mp4", 700)], bytes: 1200 });
});

test("남은 파일 정리: 파일에 아직 안 쓴 화면의 항목과 다른 항목의 원본으로 쓰이는 결과 png는 고아가 아니다", () => {
  const report = scan({
    persisted: [linked("5-1", { kind: "copy", file: "3-1.png", sha256: sha("c") })],
    live: [item("4-1")],
    root: [file("3-1.png"), file("4-1.png"), file("5-1.png"), file("6-1.png")],
  });
  assert.deepEqual(report.files.map(({ name }) => name), ["6-1.png"]);
});

test("남은 파일 정리: 이번 실행에서 쓴 파일과 진행 중인 퀵 애니메이트 항목은 목록에 오르기 전이어도 지킨다", () => {
  const report = scan({
    root: [file("7-1.png"), file("7-2.mp4"), file("8-1.png"), file("9-1.png")],
    kept: ["7-1.png", "file:///docs/edits/8-1.png"],
  });
  assert.deepEqual(report.files.map(({ name }) => name), ["7-2.mp4", "9-1.png"]);
});

test("남은 파일 정리: 목록을 못 읽었거나 없거나 깨졌으면, 격리된 목록이 있으면 파일이 있어도 세지 않고 이유를 알린다", () => {
  const root = [file("1-1.png"), file("2-1.png")];
  assert.deepEqual(scan({ root, read: { ok: false, unreadable: true } }), { block: "unreadable", files: [], bytes: 0 });
  assert.deepEqual(scan({ root, read: { ok: false, unreadable: false } }), { block: "unreadable", files: [], bytes: 0 });
  assert.equal(scan({ root: [...root, file("work.json.bad-1700000000000")] }).block, "quarantined");
  assert.equal(scan({ root: [file("work.json.bad-1")], read: { ok: false, unreadable: false } }).block, null);
});

test("남은 파일 정리: 지울 때 고아 png의 레시피 사이드카도 함께 지우고 mp4는 그 파일만 지운다", () => {
  assert.deepEqual(orphanRemovals([file("2-1.png"), file("2-2.mp4")]), ["2-1.png", "2-1.recipe.json", "2-2.mp4"]);
  assert.deepEqual(orphanRemovals([]), []);
});

test("용량 표기", () => {
  assert.equal(formatBytes(0), "1 KB");
  assert.equal(formatBytes(512 * 1024), "512 KB");
  assert.equal(formatBytes(1024 * 1024), "1.0 MB");
  assert.equal(formatBytes(3.25 * 1024 * 1024), "3.3 MB");
});
