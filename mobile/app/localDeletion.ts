import { Directory, File, Paths } from 'expo-file-system';
import { z } from 'zod';
import { clearCloudSession, faceFolder, forgetLocalLogin, rememberedLocalLogin } from './cloudFaceJournal';
import { removePacketTemps } from './packetTemps';
import { deleteLocal, isRemoteCloud, localJson } from './localCloud';
import { canTreatRemoteAccountGone, deletionNeedsCommit, isAccountCleanup, runDeletion, shouldCompleteDeletionForOwner } from './localDeletionCore';

const operation = z.object({ owner: z.string().uuid(), kind: z.enum(['enrollment', 'account']), done: z.boolean(), accountGone: z.boolean().optional() });
type Operation = z.infer<typeof operation>;
const marker = () => new File(Paths.document, 'local-delete-intent.json');
const fixtureAccountMissing = async (owner: string) => !(await localJson<{ exists: boolean }>('/__local/account-status/' + owner)).exists;
function writeIntent(value: Operation) {
  const temporary = new File(Paths.document, 'local-delete-intent.tmp');
  temporary.writeSync(JSON.stringify(value));
  temporary.moveSync(marker(), { overwrite: true });
}
export function pendingDeletion(): Operation | null {
  const file = marker();
  return file.exists ? operation.parse(JSON.parse(file.textSync())) : null;
}
export function beginDeletion(owner: string, kind: Operation['kind']) {
  if (pendingDeletion()) throw new Error('CLOUD_DELETE_PENDING');
  const value = operation.parse({ owner, kind, done: false, accountGone: false });
  writeIntent(value);
}
export async function completeDeletion(token: string, owner: string, kind?: Operation['kind']) {
  const value = pendingDeletion();
  if (!value || !shouldCompleteDeletionForOwner(value, owner)) return false;
  const checkAccountMissing = isRemoteCloud
    ? async () => canTreatRemoteAccountGone(value)
    : () => fixtureAccountMissing(owner);
  return runDeletion(value, { owner, kind: kind ?? value.kind }, {
    remove: async targetKind => { await deleteLocal(targetKind === 'account' ? '/v1/account' : '/v1/enrollment', token); },
    markDone: writeIntent, cleanup: cleanupDeletion, accountMissing: checkAccountMissing,
  });
}
// 계정 삭제는 edits/originals/(원본 사본: 얼굴 사진일 수 있다)만 지운다. 결과물(png·mp4)과 레시피는 남긴다.
// 원본이 없는 보정본은 다시 열 때 결과 사진에서 시작한다(editStore.planReopen). 얼굴 등록만 지울 때는 건드리지 않는다.
// 폴더째 지우지 않고 안의 파일만 지운다: iOS 백업 제외 표시가 폴더에 걸려 있어 새로 만들면 사라진다.
function removeOriginals() {
  const dir = new Directory(Paths.document, 'edits', 'originals');
  if (dir.exists) for (const entry of dir.list()) entry.delete();
}
export function cleanupDeletion(value: Operation, accountGone = false) {
  const dir = new Directory(Paths.document, faceFolder(value.owner));
  if (dir.exists) dir.delete();
  if (isAccountCleanup(value, accountGone)) {
    clearCloudSession();
    if (rememberedLocalLogin() === value.owner) forgetLocalLogin();
    removePacketTemps(); // 얼굴 격자 임시 파일. 실패해도 던지지 않는다.
    removeOriginals(); // 지우다 던져도 로그인 정리는 끝나 있다. 던지면 marker가 남아 다음 기동에서 다시 시도한다.
  }
  marker().delete();
}
export async function recoverCompletedDeletion() {
  const value = pendingDeletion();
  if (!value) return false;
  const absent = isRemoteCloud
    ? canTreatRemoteAccountGone(value)
    : value.accountGone === true || ((value.accountGone === undefined || !value.done) && await fixtureAccountMissing(value.owner));
  if (!value.done && !absent) return false;
  if (deletionNeedsCommit(value)) writeIntent({ ...value, done: true, accountGone: absent });
  cleanupDeletion(value, absent);
  return value.kind === 'account' || absent;
}
export function finishPendingRemoteAccountDeletion() {
  if (!isRemoteCloud) return false;
  const value = pendingDeletion();
  if (!value || value.kind !== 'account' || !value.done) return false;
  if (deletionNeedsCommit(value)) writeIntent({ ...value, done: true, accountGone: true });
  cleanupDeletion(value, true);
  return true;
}
