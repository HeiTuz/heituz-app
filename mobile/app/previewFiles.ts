import { Directory, File, Paths } from "expo-file-system";
import type { WorkItem } from "./firstFlow";
import {
  isWork, mayWrite, nameOf, normalizeWork, orphanRemovals, orphanReport, pickWork, planFirstWrite, startupPlan, UNREADABLE,
  type OrphanReport, type RootFile, type WorkText,
} from "./editStore";
import { removePacketTemps } from "./packetTemps";
import { editsWrittenThisRun } from "./writtenThisRun";
import { albumCopy, classifySampleText, type SampleRead } from "./albumState";
import { parsePending, type PendingAttempts } from "./quickAnimateLogic";
import { readRetouch, type RecordedSheet } from "./faceSheet";

function parseList<T>(file: File, check: (value: unknown) => value is T): T[] {
  try {
    const value: unknown = file.exists ? JSON.parse(file.textSync()) : [];
    return Array.isArray(value) ? value.filter(check) : [];
  } catch {
    return [];
  }
}

type Sample = { name: string; label: string };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";
const FILE_NAME = /^[^/\\]+\.(png|jpg|heic)$/i;
function isSample(value: unknown): value is Sample {
  return record(value) && typeof value.name === "string" && FILE_NAME.test(value.name) &&
    typeof value.label === "string";
}

export function listSamples() {
  const dir = new Directory(Paths.cache, "preview-samples");
  return parseList(new File(dir, "list.json"), isSample).map(({ name, label }) => ({
    id: name, label, path: new File(dir, name).uri,
  }));
}

export function readSampleList(): SampleRead {
  const dir = new Directory(Paths.cache, "preview-samples");
  const file = new File(dir, "list.json");
  const read = readSampleText(file);
  if (!read.ok) return read;
  return { ok: true, samples: read.samples.map((sample) => ({ id: sample.id, label: sample.label, path: new File(dir, sample.id).uri })) };
}

// 기록 목록의 옛 항목은 4단계 strength를 쓴다. readRetouch가 두 축으로 바꿔 읽는다.
function isSheet(value: unknown): value is { name: string; subject: string } {
  return record(value) && typeof value.name === "string" && FILE_NAME.test(value.name) &&
    typeof value.subject === "string" && FILE_NAME.test(value.subject) && readRetouch(value) !== null;
}

/** 같은 시험 사진으로 예전에 실제 생성해 둔 얼굴 시트(scripts/stage-mobile-face-sheets.sh가 넣는다). 없으면 빈 목록이다. */
export function listFaceSheets(): RecordedSheet[] {
  const dir = new Directory(Paths.cache, "preview-sheets");
  const subjects = new Directory(Paths.cache, "preview-samples");
  return parseList(new File(dir, "list.json"), isSheet).flatMap((sheet) => {
    const file = new File(dir, sheet.name);
    return file.exists ? [{ ...readRetouch(sheet)!, path: file.uri, subject: new File(subjects, sheet.subject).uri }] : [];
  });
}

function readSampleText(file: File): SampleRead {
  if (!file.exists) return classifySampleText(false, "");
  try {
    return classifySampleText(true, file.textSync());
  } catch {
    return { ok: false, error: albumCopy.failed };
  }
}

const directory = () => new Directory(Paths.document, "edits");

// 이 프로세스가 work.json을 읽었는지. 못 읽었으면(없거나 깨짐) 처음 만든 빈 목록으로 파일을 덮지 않는다.
let startupOk = true;
// 시작 때 work.json(또는 .next)을 못 읽었다(깨진 것이 아니라 읽기 예외). 읽히던 파일일 수 있어 첫 쓰기 전에 다시 읽는다.
let startupUnreadable = false;
let startupItems: readonly WorkItem[] | null = null;
let swept = false;

const listNames = (dir: Directory) => {
  try { return dir.exists ? dir.list().filter((entry) => entry instanceof File).map((entry) => nameOf(entry.uri)) : []; }
  catch { return []; }
};

function readWorkText(file: File): WorkText {
  try { return file.exists ? file.textSync() : null; } catch { return UNREADABLE; }
}

/**
 * 이름.next에 다 쓴 뒤 옮겨 덮는다. 쓰는 도중 멈춰도 원래 파일은 그대로다.
 * expo-file-system의 iOS 덮어쓰기는 지우고 옮기므로 그 사이 멈추면 원래 파일이 없다. 읽는 쪽이 .next에서 되살린다(pickWork).
 */
function writeThenMove(dir: Directory, name: string, text: string) {
  const next = new File(dir, `${name}.next`);
  next.writeSync(text);
  next.moveSync(new File(dir, name), { overwrite: true });
}

/** 깨진 work.json은 지우지 않고 옆으로 옮겨 둔다. suffix로 같은 때의 다른 파일(.next)과 이름이 겹치지 않게 한다. */
function quarantine(file: File, dir: Directory, suffix = "") {
  try { file.moveSync(new File(dir, `work.json.bad-${Date.now()}${suffix}`)); } catch { /* 못 옮겨도 읽은 쪽은 이미 쓰지 않기로 했다 */ }
}

/**
 * 시작 때 못 읽은 work.json(.next)은 첫 쓰기 전에 다시 읽는다. 일시적인 실패였다면 옛 목록을 합쳐 쓰고,
 * 아직 못 읽으면 덮어쓰지 않고 옆으로 옮겨 둔다. 못 옮겼으면 던진다(호출자가 저장 실패로 알린다).
 */
function itemsForFirstWrite(dir: Directory, items: WorkItem[]): WorkItem[] {
  if (!startupUnreadable) return items;
  const main = new File(dir, "work.json");
  const next = new File(dir, "work.json.next");
  const plan = planFirstWrite(readWorkText(main), readWorkText(next), items, !startupOk);
  if (plan.asideMain) quarantine(main, dir);
  if (plan.asideNext) quarantine(next, dir, "-next");
  if ((plan.asideMain && main.exists) || (plan.asideNext && next.exists)) throw new Error("읽지 못한 보정 목록을 옆으로 옮기지 못했어요");
  startupUnreadable = false;
  return plan.items;
}

/** edits/ 아래 이름(originals/ 포함)의 파일을 지운다. 이름 모양은 editStore가 이미 정했다. */
export function removeEditFiles(names: readonly string[]) {
  const dir = directory();
  for (const name of names) {
    try {
      const file = new File(dir, name);
      if (file.exists) file.delete();
    } catch { /* 이미 없다 */ }
  }
}

export function readWork() {
  const dir = directory();
  const file = new File(dir, "work.json");
  const listing = { originals: listNames(new Directory(dir, "originals")), root: listNames(dir) };
  const plan = startupPlan(readWorkText(file), listing, readWorkText(new File(dir, "work.json.next")));
  if (plan.bad) quarantine(file, dir);
  if (!swept) { swept = true; removeEditFiles(plan.remove); removePacketTemps(); }
  const items = plan.items.flatMap((item) => {
    const name = nameOf(item.path);
    if (!/^\d+-\d+\.png$/.test(name)) return [];
    const result = new File(dir, name);
    return result.exists ? [{ ...item, path: result.uri, ...readVideo(dir, item) }] : [];
  });
  startupOk = plan.ok;
  startupUnreadable = plan.unreadable;
  startupItems = items;
  return items;
}

/** 저장된 영상 파일이 없거나 이름이 틀리면 영상 정보만 뺀다. 사진은 그대로 둔다. */
function readVideo(dir: Directory, item: WorkItem): Pick<WorkItem, "videoPath" | "videoReceipt"> {
  const name = item.videoPath?.split("/").at(-1);
  if (!name || !/^\d+-\d+\.mp4$/.test(name)) return { videoPath: undefined, videoReceipt: undefined };
  const file = new File(dir, name);
  return file.exists ? { videoPath: file.uri, videoReceipt: item.videoReceipt } : { videoPath: undefined, videoReceipt: undefined };
}

/** 퀵 애니메이트 제출 직전에 남기는 작업 번호(작업 목록 id → clientAttemptId). 앱을 다시 열어도 같은 작업을 이어받는다. */
export function readQuickPending(): PendingAttempts {
  const file = new File(directory(), "quick-pending.json");
  try { return file.exists ? parsePending(file.textSync()) : {}; } catch { return {}; }
}

export function writeQuickPending(pending: PendingAttempts) {
  const dir = directory();
  dir.create({ idempotent: true, intermediates: true });
  new File(dir, "quick-pending.json").writeSync(JSON.stringify(pending));
}

export function writeWork(items: WorkItem[]) {
  if (startupItems && !mayWrite(startupOk, startupItems, items)) return;
  const dir = directory();
  dir.create({ idempotent: true, intermediates: true });
  writeThenMove(dir, "work.json", JSON.stringify(itemsForFirstWrite(dir, items)));
}

function rootFiles(dir: Directory): RootFile[] {
  try {
    return dir.exists ? dir.list().flatMap((entry) => (entry instanceof File ? [{ name: nameOf(entry.uri), bytes: entry.size }] : [])) : [];
  } catch { return []; }
}

/**
 * 작업 목록에 없는 남은 결과 파일(고아)을 센다. 파일은 지우지 않고, 격리도 하지 않는다. 목록은 파일에서 새로 읽고 화면의 목록과 합쳐 센다.
 * 진행 중인 작업을 지키려고 이번 실행에서 쓴 파일과 퀵 애니메이트 진행 중 항목의 이름도 고아로 보지 않는다.
 */
export function scanOrphans(live: readonly WorkItem[]): OrphanReport {
  const dir = directory();
  const read = pickWork(readWorkText(new File(dir, "work.json")), readWorkText(new File(dir, "work.json.next")));
  return orphanReport({
    persisted: read.items.filter(isWork).map(normalizeWork), live, read, root: rootFiles(dir),
    kept: [...editsWrittenThisRun(), ...Object.keys(readQuickPending())],
  });
}

/** 사용자가 확인한 파일(confirmed)만 지운다. 확인한 뒤에 목록에 오른 파일을 빼려고 지우기 직전에 다시 센다. 실제로 사라진 결과 파일 수를 돌려준다. */
export function removeOrphans(live: readonly WorkItem[], confirmed: readonly string[]): number {
  const sure = new Set(confirmed);
  const files = scanOrphans(live).files.filter(({ name }) => sure.has(name));
  removeEditFiles(orphanRemovals(files));
  const dir = directory();
  return files.filter(({ name }) => !new File(dir, name).exists).length;
}
