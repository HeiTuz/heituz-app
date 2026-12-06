import assert from 'node:assert/strict';
import test from 'node:test';
import { accountRowPlan } from './accountRows';

test('체험 빌드는 기존 화면 그대로', () => {
  assert.deepEqual(accountRowPlan(false, null), { trialSections: true, remoteCredits: false, hideSwitch: true });
  assert.deepEqual(accountRowPlan(false, 5), { trialSections: true, remoteCredits: false, hideSwitch: true });
});

test('실서버 로그인 전이나 잔액 미상이면 잔액 줄과 스위치를 숨긴다', () => {
  assert.deepEqual(accountRowPlan(true, null), { trialSections: false, remoteCredits: false, hideSwitch: false });
});

test('실서버 로그인 후에는 0이어도 실제 잔액으로 그린다', () => {
  assert.deepEqual(accountRowPlan(true, 0), { trialSections: false, remoteCredits: true, hideSwitch: true });
  assert.deepEqual(accountRowPlan(true, 12), { trialSections: false, remoteCredits: true, hideSwitch: true });
});
