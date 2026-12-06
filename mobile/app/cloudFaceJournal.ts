import { Directory, File, Paths } from 'expo-file-system';
import type { BodyId, FidelityId, LegacyBodyId } from './faceModel';
import { DEFAULT_RETOUCH, readRetouch, type BeautyId, type MakeupId } from './faceSheet';
import { toImageUri } from './firstFlow';
import type { LocalQuote } from './localCloud';
import { parseStoredCloudSession, type StoredCloudSession } from './cloudSessionStore';

export type CloudFaceSheet = {
  id: string; path: string; beauty: BeautyId; makeup: MakeupId; fidelity?: FidelityId; build?: BodyId | LegacyBodyId; cutCount: number; charge: number; before: number; after: number;
};
export type CloudBodySheet = CloudFaceSheet & { build: BodyId | LegacyBodyId; sourceFaceId: string };
export type FaceProfile = {
  id: string;
  label: string;
  face: CloudFaceSheet;
  body: CloudBodySheet | null;
  createdAt: number;
};
type IntentBase = {
  selection: LocalQuote; beauty: BeautyId; makeup: MakeupId; fidelity?: FidelityId; build?: BodyId; cutCount: number; jobId: string | null;
};
export type FaceIntent = IntentBase & ({ kind?: 'face' } | { kind: 'body'; build: BodyId; sourceFaceId: string });
export type FaceJournal = {
  styleId: string; pending: FaceIntent | null; candidate: CloudFaceSheet | null; confirmed: CloudFaceSheet | null;
  ackId: string | null; reviewing: boolean;
  bodyCandidate: CloudBodySheet | null; bodyConfirmed: CloudBodySheet | null;
  profiles?: FaceProfile[];
  activeProfileId?: string | null;
  reviewKind?: 'face' | 'body';
  reviewKindReliable?: boolean;
};
const blank = (): FaceJournal => ({ styleId: '', pending: null, candidate: null, confirmed: null, ackId: null, reviewing: false,
  bodyCandidate: null, bodyConfirmed: null, profiles: [], activeProfileId: null });
export function faceFolder(owner: string) {
  if (!/^[\da-f-]{36}$/i.test(owner)) throw new Error('계정 정보를 확인할 수 없어요.');
  return 'cloud-face-' + owner;
}
const revision = /^job-([0-9]{16})\.json$/;
const sheetName = /^sheet-[0-9a-f-]{36}\.png$/i;
function directory(owner: string) { return new Directory(Paths.document, faceFolder(owner)); }
function revisions(dir: Directory) {
  return dir.exists ? dir.list().map(f => f.name).filter(name => revision.test(name)).sort() : [];
}
export function readJournal(owner: string): FaceJournal {
  const dir = directory(owner);
  const last = revisions(dir).at(-1);
  if (!last) return blank();
  const row = JSON.parse(new File(dir, last).textSync()) as FaceJournal;
  if (typeof row?.reviewing !== 'boolean' || typeof row.styleId !== 'string' || !('pending' in row)) {
    throw new Error('등록 작업 기록을 확인할 수 없어요.');
  }
  row.bodyCandidate ??= null; row.bodyConfirmed ??= null;
  if (!Array.isArray(row.profiles)) {
    const matchedBody = row.confirmed && row.bodyConfirmed?.sourceFaceId === row.confirmed.id ? row.bodyConfirmed : null;
    row.profiles = row.confirmed
      ? [{ id: row.confirmed.id, label: '인물 1', face: row.confirmed, body: matchedBody, createdAt: 0 }]
      : [];
  }
  // 옛 앱이 쓴 기록은 4단계 strength만 갖고 있다. 두 축으로 바꿔 읽는다.
  const upgrade = (value: object | null | undefined) => {
    if (value) Object.assign(value, readRetouch(value) ?? DEFAULT_RETOUCH);
  };
  const rebase = (sheet: CloudFaceSheet | null | undefined) => {
    if (!sheet) return;
    upgrade(sheet);
    sheet.path = new File(dir, 'sheet-' + sheet.id + '.png').uri;
  };
  upgrade(row.pending);
  for (const sheet of [row.candidate, row.confirmed, row.bodyCandidate, row.bodyConfirmed]) rebase(sheet);
  for (const profile of row.profiles) {
    rebase(profile.face);
    rebase(profile.body);
  }
  row.activeProfileId ??= row.confirmed?.id ?? row.profiles[0]?.id ?? null;
  return row;
}
export function retainDownloadedSheet(owner: string, id: string, path: string) {
  const name = 'sheet-' + id + '.png';
  if (!sheetName.test(name)) throw new Error('등록 작업 번호를 확인할 수 없어요.');
  const result = new File(directory(owner), name);
  const downloaded = new File(toImageUri(path));
  downloaded.moveSync(result, { overwrite: true });
  return result.uri;
}
export function writeJournal(owner: string, row: FaceJournal) {
  const dir = directory(owner);
  dir.create({ intermediates: true, idempotent: true });
  const older = revisions(dir);
  const generation = Math.max(Date.now(), Number(older.at(-1)?.slice(4, -5) ?? 0) + 1);
  const name = 'job-' + String(generation).padStart(16, '0') + '.json';
  const temporary = new File(dir, 'job.tmp');
  temporary.writeSync(JSON.stringify(row));
  temporary.moveSync(new File(dir, name));
  // 새 기록이 확정된 다음에만 오래된 기록과 교체된 후보 이미지를 치운다.
  const keep = new Set([row.candidate?.path, row.confirmed?.path, row.bodyCandidate?.path, row.bodyConfirmed?.path]);
  for (const profile of row.profiles ?? []) {
    keep.add(profile.face.path);
    if (profile.body) keep.add(profile.body.path);
  }
  for (const entry of dir.list()) {
    if (older.includes(entry.name) || (sheetName.test(entry.name) && !keep.has(entry.uri))) {
      try { entry.delete(); } catch { /* 다음 저장 때 다시 정리한다. */ }
    }
  }
}
export function rememberedLocalLogin() {
  const file = new File(Paths.document, 'local-fixture-login');
  const owner = file.exists ? file.textSync() : '';
  return /^[\da-f-]{36}$/i.test(owner) ? owner : null;
}
export function rememberLocalLogin(owner: string) {
  new File(Paths.document, 'local-fixture-login').writeSync(owner);
}
export function forgetLocalLogin() {
  const file = new File(Paths.document, 'local-fixture-login');
  if (file.exists) file.delete();
}
const cloudSessionFile = () => new File(Paths.document, 'cloud-session.json');
export function readCloudSession(): StoredCloudSession | null {
  try {
    const file = cloudSessionFile();
    if (!file.exists) return null;
    return parseStoredCloudSession(JSON.parse(file.textSync()));
  } catch {
    return null;
  }
}
export function writeCloudSession(session: StoredCloudSession) {
  try {
    const temporary = new File(Paths.document, 'cloud-session.tmp');
    temporary.writeSync(JSON.stringify(session));
    temporary.moveSync(cloudSessionFile(), { overwrite: true });
  } catch {
    // 기기 저장 실패가 현재 로그인 세션을 깨뜨리지 않게 한다.
  }
}
export function clearCloudSession() {
  try {
    const file = cloudSessionFile();
    if (file.exists) file.delete();
  } catch {
    // 이미 지워졌거나 접근할 수 없어도 로그아웃을 계속한다.
  }
}
