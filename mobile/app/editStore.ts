/**
 * 편집 결과의 원본 링크, 삭제·정리 규칙, 다시 열기 결정표. 순수 모듈이다(RN·expo·js-sha256를 import하지 않는다).
 *
 * 파일 이름은 모두 `edits/` 기준 상대 이름이다. item.path·item.id는 절대 URI라서 비교는 항상 파일명으로 한다.
 */
import type { EditorPhoto, WorkItem } from "./firstFlow";

export type SourceRef =
  | { kind: "asset"; assetId: string; sha256: string }
  | { kind: "copy"; file: string; sha256: string };
export type EditLink = { source: SourceRef };

const SHA = /^[0-9a-f]{64}$/;
const ORIGINAL_FILE = /^originals\/[0-9a-f]{64}\.[a-z0-9]{1,5}$/;
const RESULT_FILE = /^\d+-\d+\.png$/;
const TEMP_FILE = /^\.tmp-[A-Za-z0-9-]{1,64}$/;
const RECIPE_FILE = /^(\d+-\d+)\.recipe\.json$/;
const BAD_WORK = /^work\.json\.bad-/;
const MEDIA_FILE = /^\d+-\d+\.(png|mp4)$/;

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";

/** URI나 경로의 마지막 이름. */
export const nameOf = (path?: string | null): string => path?.split("/").at(-1) ?? "";

export const originalFile = (sha256: string, extension: string) => `originals/${sha256}.${extension}`;
export const recipeFile = (resultName: string) => resultName.replace(/\.png$/, ".recipe.json");

/** 원본 확장자. 소문자로 맞추고, 쓸 수 없는 모양이면 img로 둔다. */
export function extensionOf(path: string): string {
  const match = /\.([A-Za-z0-9]{1,5})$/.exec(nameOf(path));
  return match ? match[1].toLowerCase() : "img";
}

function readSource(value: unknown): SourceRef | null {
  if (!record(value) || typeof value.sha256 !== "string" || !SHA.test(value.sha256)) return null;
  if (value.kind === "asset") {
    const id = value.assetId;
    return typeof id === "string" && id.length > 0 && id.length <= 512 ? { kind: "asset", assetId: id, sha256: value.sha256 } : null;
  }
  const file = value.file;
  if (value.kind === "copy" && typeof file === "string" && (ORIGINAL_FILE.test(file) || RESULT_FILE.test(file))) {
    return { kind: "copy", file, sha256: value.sha256 };
  }
  return null;
}

/** 읽은 항목의 edit 필드만 검사한다. 형식이 틀리면 edit만 버리고 항목은 살린다. file로 파일을 지우므로 신뢰 경계다. */
export function normalizeWork(item: WorkItem): WorkItem {
  const raw: unknown = (item as { edit?: unknown }).edit;
  if (raw === undefined) return item;
  const source = record(raw) ? readSource(raw.source) : null;
  const next: WorkItem = { ...item };
  delete next.edit;
  return source ? { ...next, edit: { source } } : next;
}

export function isWork(value: unknown): value is WorkItem {
  return record(value) && typeof value.path === "string" && typeof value.id === "string" && typeof value.sourceId === "string";
}

/** 파일을 읽다가 예외가 난 상태. 본문이 깨진 것(bad)과 달리 지금은 못 읽었을 뿐이라 격리하지 않는다(iOS 파일 보호 등). */
export const UNREADABLE = Symbol("unreadable");
/** 읽은 본문. null은 파일이 없다는 뜻이다. */
export type WorkText = string | null | typeof UNREADABLE;

export type WorkRead = { items: unknown[]; ok: boolean; bad: boolean; unreadable: boolean };

/**
 * work.json 본문을 읽는다. ok는 "파일이 있고 배열로 읽혔다"는 뜻이다. 없거나 깨졌거나 못 읽었으면 정리하지 않는다.
 * bad는 본문을 읽었는데 배열이 아닌 경우로, 호출자가 파일을 work.json.bad-<ts>로 옮겨 둔다. 못 읽은 것(unreadable)은 옮기지 않는다.
 */
export function readWorkText(text: WorkText): WorkRead {
  if (text === UNREADABLE) return { items: [], ok: false, bad: false, unreadable: true };
  if (text === null) return { items: [], ok: false, bad: false, unreadable: false };
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value)
      ? { items: value, ok: true, bad: false, unreadable: false }
      : { items: [], ok: false, bad: true, unreadable: false };
  } catch {
    return { items: [], ok: false, bad: true, unreadable: false };
  }
}

/**
 * work.json(main)과 work.json.next(next) 가운데 쓸 목록을 고른다. next가 통째로 읽히면 next다.
 * next는 다 쓴 뒤에야 main으로 옮겨지고, 옮기면 사라지며, 쓰다 멈추면 배열로 읽히지 않는다. 그래서 읽히는 next는 언제나
 * "끝까지 쓰였는데 아직 옮기지 못한" 더 새 목록이다(iOS·Android의 덮어쓰기는 지우고 옮겨서 그 사이에 멈출 수 있다).
 * next를 못 읽었으면(UNREADABLE) 더 새 목록이 있을지 모르니 어느 쪽을 골라도 unreadable로 알린다.
 */
export function pickWork(main: WorkText, next: WorkText): WorkRead {
  const spare = readWorkText(next);
  if (spare.ok) return spare;
  const read = readWorkText(main);
  return next === UNREADABLE ? { ...read, unreadable: true } : read;
}

export type FirstWrite = { items: WorkItem[]; asideMain: boolean; asideNext: boolean };

/**
 * 시작 때 work.json(.next)을 못 읽은 프로세스가 처음 쓰기 전에 다시 읽은 본문으로 쓸 목록과 옆으로 치울 파일을 정한다.
 * 이제 읽히면 옛 목록을 앞 항목 뒤에 합친다. merge=false는 시작 때 이미 그 목록을 화면에 올린 경우라, 지운 항목이 되살아나지 않게 합치지 않는다.
 * 아직 못 읽은 파일은 덮어쓰지 않고 치운다.
 */
export function planFirstWrite(main: WorkText, next: WorkText, items: readonly WorkItem[], merge: boolean): FirstWrite {
  const read = pickWork(main, next);
  const ids = new Set(items.map((item) => item.id));
  const old = merge && read.ok ? read.items.filter(isWork).map(normalizeWork).filter((item) => !ids.has(item.id)) : [];
  return { items: [...items, ...old], asideMain: main === UNREADABLE, asideNext: next === UNREADABLE };
}

/** 시작할 때 읽지 못한 프로세스는 처음 만든 빈 목록을 그대로 쓰지 않는다. 쓰면 [] 가 깨진 파일을 덮는다. */
export const mayWrite = (ok: boolean, initial: readonly unknown[], items: readonly unknown[]) => ok || items !== initial;

export type SweepListing = { originals: readonly string[]; root: readonly string[] };

/** 시작 때 지울 고아. originals/ 안의 해시 파일·.tmp-* 와 루트의 *.recipe.json 만 본다. 루트의 png/mp4는 건드리지 않는다. */
export function sweepPlan(items: readonly WorkItem[], ok: boolean, listing: SweepListing): string[] {
  // 격리된 work.json이 남아 있으면 그 목록이 참조하던 원본·레시피를 지키려고 정리하지 않는다(사람이 되살릴 때까지).
  if (!ok || listing.root.some((name) => BAD_WORK.test(name))) return [];
  const used = new Set(items.flatMap((item) => (item.edit?.source.kind === "copy" ? [item.edit.source.file] : [])));
  const live = new Set(items.map((item) => nameOf(item.path).replace(/\.png$/, "")));
  const originals = listing.originals.flatMap((name) => {
    if (TEMP_FILE.test(name)) return [`originals/${name}`];
    return ORIGINAL_FILE.test(`originals/${name}`) && !used.has(`originals/${name}`) ? [`originals/${name}`] : [];
  });
  const recipes = listing.root.flatMap((name) => {
    const token = RECIPE_FILE.exec(name)?.[1];
    return token && !live.has(token) ? [name] : [];
  });
  return [...originals, ...recipes];
}

export type StartupPlan = { items: WorkItem[]; ok: boolean; bad: boolean; unreadable: boolean; remove: string[] };

/** 시작할 때 work.json(과 work.json.next) 본문에서 항목을 읽고, 정리할 파일을 정한다. 목록은 png 존재 확인 전의 것이라 참조를 보수적으로 센다. */
export function startupPlan(text: WorkText, listing: SweepListing, nextText: WorkText = null): StartupPlan {
  const read = pickWork(text, nextText);
  const items = read.items.filter(isWork).map(normalizeWork);
  return { items, ok: read.ok, bad: read.bad, unreadable: read.unreadable, remove: sweepPlan(items, read.ok && !read.unreadable, listing) };
}

const DELETABLE = (name: string) => MEDIA_FILE.test(name) || RECIPE_FILE.test(name) || ORIGINAL_FILE.test(name);

/** 남은 항목이 file을 원본 사본으로 쓰거나 결과 이미지로 갖고 있는지. */
const isReferenced = (file: string, remaining: readonly WorkItem[]): boolean =>
  remaining.some((item) => item.edit?.source.kind === "copy" && item.edit.source.file === file)
  || remaining.some((item) => nameOf(item.path) === file);

/** 지우려는 결과 이미지가 남은 항목 때문에 파일로 남는지. 삭제 확인 문구를 바꾸는 데 쓴다. */
export const isKeptAsSource = (removed: WorkItem, remaining: readonly WorkItem[]): boolean =>
  isReferenced(nameOf(removed.path), remaining);

/** 항목을 지울 때 함께 지울 파일. 남은 항목이 참조하는 파일은 남긴다. */
export function filesToDelete(removed: WorkItem, remaining: readonly WorkItem[]): string[] {
  const files: string[] = [];
  const png = nameOf(removed.path);
  if (MEDIA_FILE.test(png) && !isReferenced(png, remaining)) files.push(png);
  const video = nameOf(removed.videoPath);
  if (MEDIA_FILE.test(video)) files.push(video);
  if (RESULT_FILE.test(png)) files.push(recipeFile(png));
  const source = removed.edit?.source;
  if (source?.kind === "copy" && !isReferenced(source.file, remaining)) files.push(source.file);
  return [...new Set(files.filter(DELETABLE))];
}

export type RootFile = { name: string; bytes: number };
/** 정리를 막는 이유. unreadable은 작업 목록을 못 읽었거나 없거나 깨진 것, quarantined는 격리된 옛 목록(work.json.bad-*)이 남아 있는 것이다. */
export type OrphanBlock = "unreadable" | "quarantined";
export type OrphanReport = { block: OrphanBlock | null; files: RootFile[]; bytes: number };
export type OrphanInput = {
  /** 파일에서 새로 읽은 작업 목록(png 존재 확인 전). */
  persisted: readonly WorkItem[];
  /** 지금 화면이 들고 있는 작업 목록. 파일에 쓰기 전의 항목도 지킨다. */
  live: readonly WorkItem[];
  read: Pick<WorkRead, "ok" | "unreadable">;
  /** edits/ 루트의 파일 이름과 크기. */
  root: readonly RootFile[];
  /** 목록에 오르기 전일 수 있는 파일의 이름. 이번 실행에서 쓴 결과 파일, 진행 중인 퀵 애니메이트 작업의 항목 이름. */
  kept: readonly string[];
};

/** 항목이 파일로 붙들고 있는 이름. 결과·영상·원본 사본뿐 아니라 id·sourceId도 센다(보수적으로 센다). */
const namesOfItem = (item: WorkItem): string[] => [
  nameOf(item.path), nameOf(item.videoPath), nameOf(item.id), nameOf(item.sourceId),
  ...(item.edit?.source.kind === "copy" ? [item.edit.source.file] : []),
];

/**
 * 작업 목록에 없는 edits/ 루트의 결과 png·mp4(고아). 목록을 못 읽었거나 격리된 목록이 있으면 그 목록이 쓰던 파일일 수 있어 세지 않는다.
 * 파일에서 읽은 목록과 화면의 목록 어느 쪽이든 붙든 파일, 다른 항목이 원본으로 쓰는 파일, kept에 든 파일은 고아가 아니다.
 */
export function orphanReport(input: OrphanInput): OrphanReport {
  const media = input.root.filter(({ name }) => MEDIA_FILE.test(name));
  const quarantined = input.root.some(({ name }) => BAD_WORK.test(name));
  const block: OrphanBlock | null = media.length === 0 ? null
    : quarantined ? "quarantined" : !input.read.ok || input.read.unreadable ? "unreadable" : null;
  if (block) return { block, files: [], bytes: 0 };
  const held = new Set([...input.persisted, ...input.live].flatMap(namesOfItem).concat(input.kept.map(nameOf)));
  const files = media.filter(({ name }) => !held.has(name)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { block: null, files, bytes: files.reduce((sum, file) => sum + file.bytes, 0) };
}

/** 고아 결과 png와 함께 지울 파일 이름. png의 레시피 사이드카도 쓸모가 없어진다. */
export function orphanRemovals(files: readonly RootFile[]): string[] {
  return files.flatMap(({ name }) => (RESULT_FILE.test(name) ? [name, recipeFile(name)] : [name]));
}

/** 용량 표기. 단위는 모든 언어에서 같다. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type OriginalPort = {
  sourceSize(): number;
  /** edits/ 기준 이름의 크기. 없으면 null. */
  sizeOf(file: string): number | null;
  copyTo(temp: string): void;
  move(temp: string, file: string): void;
  remove(file: string): void;
};

/**
 * 원본 사본을 originals/ 에 둔다. tmp에 다 쓴 뒤에만 <sha>.<ext> 이름으로 옮기므로 중간에 실패해도 잘린 파일이
 * 해시 이름으로 남지 않는다. 이미 크기가 같은 파일이 있으면 건너뛰고, 크기가 다른 파일이 있으면 덮지 않고 던진다.
 */
export function placeOriginal(port: OriginalPort, file: string, temp: string): void {
  const size = port.sourceSize();
  const existing = port.sizeOf(file);
  if (existing === size) return;
  // 해시 이름 파일은 tmp 뒤 이동으로만 생기니 크기가 다르면 해시가 틀린 것이다. 다른 항목의 원본을 덮지 않는다.
  if (existing !== null) throw new Error("원본 이름이 이미 다른 크기의 파일이에요");
  try {
    port.copyTo(temp);
    if (port.sizeOf(file) === size) { port.remove(temp); return; }
    port.move(temp, file);
  } catch (error) {
    port.remove(temp);
    throw error;
  }
}

type SourceInput = Pick<EditorPhoto, "path" | "assetId" | "source">;

/**
 * 저장하는 사진의 출처. 해시는 필요할 때만 부른다(다시 연 사진은 처음 해시를 그대로 쓴다).
 * 앱이 이미 가진 결과 파일(edits/ 루트의 <ms>-<n>.png)은 복사하지 않고 그 이름을 가리킨다.
 */
export function sourceFor(photo: SourceInput, sha256: () => string): SourceRef {
  if (photo.source) return photo.source;
  if (photo.assetId) return { kind: "asset", assetId: photo.assetId, sha256: sha256() };
  const name = nameOf(photo.path);
  if (RESULT_FILE.test(name) && /(^|\/)edits\/[^/]+$/.test(photo.path)) return { kind: "copy", file: name, sha256: sha256() };
  const hash = sha256();
  return { kind: "copy", file: originalFile(hash, extensionOf(photo.path)), sha256: hash };
}

/** copy 원본 중 앱이 새로 복사해 둬야 하는 것(originals/ 아래)인지. */
export const needsCopy = (source: SourceRef): source is Extract<SourceRef, { kind: "copy" }> =>
  source.kind === "copy" && ORIGINAL_FILE.test(source.file);

export type ReopenFacts = {
  edit: EditLink | undefined;
  recipe: "ok" | "missing" | "invalid";
  /** 원본을 다시 얻으려 해 본 결과. 앨범은 권한·열기 실패, 사본은 없음·디코드 실패가 여기에 들어온다. */
  original: "ok" | "missing" | "denied" | "failed";
  sha: "same" | "changed";
};

export type FallbackNotice = "recipe" | "original" | "access";
/** 에디터 위에 띄우는 안내. 키는 i18n의 reopen.<이름>이다. */
export type ReopenNotice = FallbackNotice | "changed" | "faces" | "loss";
export type ReopenPlan =
  | { kind: "plain" }
  | { kind: "fallback"; notice: FallbackNotice }
  | { kind: "replay"; dropAuto: boolean; changed: boolean };

/** 다시 열기 결정표. fallback은 지금처럼 결과 사진을 새 원본으로 열고 안내만 띄운다. */
export function planReopen(facts: ReopenFacts): ReopenPlan {
  if (!facts.edit) return { kind: "plain" };
  if (facts.recipe !== "ok") return { kind: "fallback", notice: "recipe" };
  if (facts.original === "denied") return { kind: "fallback", notice: "access" };
  if (facts.original !== "ok") return { kind: "fallback", notice: "original" };
  const changed = facts.sha === "changed";
  return { kind: "replay", dropAuto: changed, changed };
}

/** 검출 패킷이 저장 때와 다르면 얼굴 인덱스가 어긋날 수 있다. 값을 알 수 없으면 가져오지 않는다. */
export const dropFaceValues = (saved: string | null, now: string | null) => saved !== null && saved !== now;
