export type DeleteIntent = { owner: string; kind: 'enrollment' | 'account'; done: boolean; accountGone?: boolean };
type DeletePort = {
  remove: (kind: DeleteIntent['kind']) => Promise<void>;
  markDone: (intent: DeleteIntent) => void;
  cleanup: (intent: DeleteIntent, accountGone?: boolean) => void;
  accountMissing?: () => Promise<boolean>;
};
export function deletionNeedsCommit(intent: Pick<DeleteIntent, 'done' | 'accountGone'>) {
  return !intent.done || intent.accountGone === undefined;
}
async function removeOnServer(intent: DeleteIntent, port: DeletePort) {
  try { await port.remove(intent.kind); return false; }
  catch (error) {
    if (error instanceof Error && error.message === 'CLOUD_SESSION_REQUIRED' && port.accountMissing && await port.accountMissing()) return true;
    throw error;
  }
}
/** 계정이 사라진 정리인지. 얼굴 등록만 지우는 정리는 원본 사본·로그인 상태를 건드리지 않는다. */
export function isAccountCleanup(intent: Pick<DeleteIntent, 'kind' | 'accountGone'>, accountGone = false) {
  return intent.kind === 'account' || intent.accountGone === true || accountGone;
}
export function canTreatRemoteAccountGone(intent: Pick<DeleteIntent, 'kind' | 'done' | 'accountGone'>) {
  return intent.accountGone === true || (intent.done && intent.kind === 'account');
}
export function shouldCompleteDeletionForOwner(intent: Pick<DeleteIntent, 'owner'> | null, owner: string) {
  return Boolean(intent && intent.owner === owner);
}
export async function runDeletion(intent: DeleteIntent, target: Pick<DeleteIntent, 'owner' | 'kind'>, port: DeletePort) {
  if (intent.owner !== target.owner || intent.kind !== target.kind) throw new Error('CLOUD_DELETE_TARGET_MISMATCH');
  let accountGone = intent.accountGone ?? false;
  if (intent.accountGone === undefined && intent.done) {
    if (!port.accountMissing) throw new Error('CLOUD_DELETE_ACCOUNT_UNCHECKED');
    accountGone = await port.accountMissing();
  }
  if (!intent.done) {
    accountGone = await removeOnServer(intent, port);
  }
  if (deletionNeedsCommit(intent)) port.markDone({...intent, done: true, accountGone});
  port.cleanup({...intent, accountGone}, accountGone);
  return intent.kind === 'account' || accountGone;
}
