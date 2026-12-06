import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canTreatRemoteAccountGone, isAccountCleanup, runDeletion, shouldCompleteDeletionForOwner, type DeleteIntent,
} from './localDeletionCore';

const intent: DeleteIntent = {owner: 'owner', kind: 'enrollment', done: false, accountGone: false};
test('서버 삭제 응답 전에 기기 자료를 지우지 않고, 실패하면 삭제 의도와 촬영 컷을 보존한다', async () => {
  const calls: string[] = [];
  await assert.rejects(runDeletion(intent, {owner: 'owner', kind: 'enrollment'}, {
    remove: async () => { calls.push('서버'); throw Error('연결 종료'); },
    markDone: () => calls.push('완료 기록'), cleanup: () => calls.push('기기 삭제'),
  }), /연결 종료/);
  assert.deepEqual(calls, ['서버']);
  assert.equal(intent.done, false);
});
test('서버 완료 기록 뒤 종료돼도 재실행 때 서버를 재호출하지 않고 기기 정리를 이어간다', async () => {
  let saved = intent;
  await assert.rejects(runDeletion(intent, {owner: 'owner', kind: 'enrollment'}, {
    remove: async () => {}, markDone: next => { saved = next; }, cleanup: () => { throw Error('앱 종료'); },
  }), /앱 종료/);
  assert.equal(saved.done, true);
  let removed = 0;
  const account = await runDeletion(saved, {owner: 'owner', kind: 'enrollment'}, {
    remove: async () => { throw Error('중복 서버 삭제'); }, markDone: () => assert.fail(), cleanup: () => { removed++; },
  });
  assert.equal(account, false); assert.equal(removed, 1);
});
test('다른 계정으로 삭제를 계속할 수 없고 계정 삭제도 서버→완료 기록→기기 순서를 지킨다', async () => {
  const calls: string[] = [];
  const port = {remove: async (kind: string) => {calls.push(kind);}, markDone: () => {calls.push('기록');}, cleanup: () => {calls.push('기기');}};
  await assert.rejects(runDeletion(intent, {owner: '다른 계정', kind: 'enrollment'}, port), /CLOUD_DELETE_TARGET_MISMATCH/);
  await assert.rejects(runDeletion({...intent, kind: 'account'}, {owner: 'owner', kind: 'enrollment'}, port), /CLOUD_DELETE_TARGET_MISMATCH/);
  assert.deepEqual(calls, []);
  assert.equal(await runDeletion({...intent, kind: 'account'}, {owner: 'owner', kind: 'account'}, port), true);
  assert.deepEqual(calls, ['account', '기록', '기기']);
});
test('삭제 응답 유실 뒤 세션이 사라졌으면 계정 부재를 확인하고 같은 화면에서 기기 정리를 마친다', async () => {
  const calls: string[] = [];
  const signedOut = await runDeletion(intent, {owner: 'owner', kind: 'enrollment'}, {
    remove: async () => { calls.push('서버'); throw Error('CLOUD_SESSION_REQUIRED'); },
    accountMissing: async () => { calls.push('계정 부재 확인'); return true; },
    markDone: () => calls.push('완료 기록'), cleanup: (_value, gone) => {assert.equal(gone, true); calls.push('기기 정리');},
  });
  assert.equal(signedOut, true);
  assert.deepEqual(calls, ['서버', '계정 부재 확인', '완료 기록', '기기 정리']);
});
test('401만으로 삭제 완료를 추측하지 않고 계정이 남아 있으면 자료와 의도를 보존한다', async () => {
  await assert.rejects(runDeletion({...intent, kind: 'account'}, {owner: 'owner', kind: 'account'}, {
    remove: async () => { throw Error('CLOUD_SESSION_REQUIRED'); }, accountMissing: async () => false,
    markDone: () => assert.fail('완료로 기록하면 안 됨'), cleanup: () => assert.fail('기기를 지우면 안 됨'),
  }), /CLOUD_SESSION_REQUIRED/);
});
test('등록 삭제 중 계정 부재 확인 뒤 기기 정리가 실패해도 재시도는 로그인 정리와 로그아웃을 유지한다', async () => {
  let saved = intent;
  await assert.rejects(runDeletion(intent, {owner: 'owner', kind: 'enrollment'}, {
    remove: async () => { throw Error('CLOUD_SESSION_REQUIRED'); }, accountMissing: async () => true,
    markDone: next => { saved = next; }, cleanup: () => { throw Error('기기 정리 실패'); },
  }), /기기 정리 실패/);
  assert.equal(saved.done, true); assert.equal(saved.accountGone, true);
  assert.equal(await runDeletion(saved, {owner: 'owner', kind: 'enrollment'}, {
    remove: async () => assert.fail('서버 재요청 금지'), markDone: () => assert.fail(),
    cleanup: (value, gone) => { assert.equal(value.accountGone, true); assert.equal(gone, true); },
  }), true);
});
test('계정 부재 필드가 없던 예전 완료 기록도 서버 상태를 확인해 로그인 정리까지 복구한다', async () => {
  const legacy = {owner: 'owner', kind: 'enrollment' as const, done: true};
  assert.equal(await runDeletion(legacy, legacy, {
    remove: async () => assert.fail('삭제 재요청 금지'), accountMissing: async () => true,
    markDone: value => assert.equal(value.accountGone, true),
    cleanup: (value, gone) => { assert.equal(value.accountGone, true); assert.equal(gone, true); },
  }), true);
});
test('예전 완료 기록의 계정 상태를 확인하지 못하면 기기 정리를 보류한다', async () => {
  const legacy = {owner: 'owner', kind: 'enrollment' as const, done: true};
  await assert.rejects(runDeletion(legacy, legacy, {
    remove: async () => assert.fail(), accountMissing: async () => { throw Error('상태 조회 실패'); },
    markDone: () => assert.fail(), cleanup: () => assert.fail(),
  }), /상태 조회 실패/);
});
test('원격 계정 삭제는 완료 전 401을 삭제 완료로 오인하지 않고 다른 계정 로그인도 막지 않는다', async () => {
  const pendingAccount: DeleteIntent = { owner: 'owner-a', kind: 'account', done: false, accountGone: false };
  assert.equal(canTreatRemoteAccountGone(pendingAccount), false);
  assert.equal(canTreatRemoteAccountGone({ ...pendingAccount, done: true }), true);
  assert.equal(canTreatRemoteAccountGone({ kind: 'enrollment', done: true, accountGone: false }), false);
  assert.equal(shouldCompleteDeletionForOwner(pendingAccount, 'owner-b'), false);
  assert.equal(shouldCompleteDeletionForOwner(pendingAccount, 'owner-a'), true);
  await assert.rejects(runDeletion(pendingAccount, { owner: 'owner-a', kind: 'account' }, {
    remove: async () => { throw Error('CLOUD_SESSION_REQUIRED'); },
    accountMissing: async () => canTreatRemoteAccountGone(pendingAccount),
    markDone: () => assert.fail('완료 전 401에 완료 기록 금지'),
    cleanup: () => assert.fail('완료 전 401에 기기 정리 금지'),
  }), /CLOUD_SESSION_REQUIRED/);
});
test('등록만 지우는 정리는 계정이 이미 없는 경우가 아니면 계정 정리로 보지 않는다', () => {
  assert.equal(isAccountCleanup(intent), false);
  assert.equal(isAccountCleanup(intent, true), true);
  assert.equal(isAccountCleanup({...intent, accountGone: true}), true);
  assert.equal(isAccountCleanup({...intent, kind: 'account'}), true);
});
