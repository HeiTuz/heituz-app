import assert from 'node:assert/strict';
import test from 'node:test';
import type { CloudJobView } from '../../shared/cloud/jobs';
import type { FaceIntent } from './cloudFaceJournal';
import { resumeFaceJob } from './cloudFaceRecovery';
import { beginEnrollment, enrollmentReviewKind } from './cloudFaceSelection';

const submitted: CloudJobView = { id: 'server-1', clientAttemptId: 'attempt-1', state: 'accepted', settlement: 'held',
  chargeCredits: 0, chargedCredits: null, code: null, resultReady: false };
const intent: FaceIntent = { jobId: null, beauty: 'natural', makeup: 'remove', cutCount: 1,
  selection: { attempt: 'attempt-1', before: 100, input: {kind:'image', modelId:'seedream-5-5', size:'fal:16:9:1.5K', quality:'high', format:'png', images:[], prompt:'fixture'},
    quote: { quoteId:'quote-1', chargeCredits:0, basis:'exact', expiresAt:1000, policyVersion:'test', inputDigest:'digest' } } };
const unexpected = () => { throw new Error('예기치 않은 추가 요청'); };

test('접수 응답을 저장하기 전에 종료해도 같은 시도에서 서버 작업을 찾아 이어간다', async () => {
  const ids: string[] = [];
  const job = await resumeFaceJob(intent, {find: async id => { assert.equal(id, intent.selection.attempt); return submitted; },
    submit: unexpected, get: unexpected}, id => ids.push(id));
  assert.equal(job.id, submitted.id);
  assert.deepEqual(ids, [submitted.id]);
});
test('작업 ID가 남으면 상태만 읽고, 서버에 도착하지 않은 의도만 원래 견적으로 제출한다', async () => {
  const job = await resumeFaceJob({...intent, jobId: submitted.id}, {find: unexpected, submit: unexpected,
    get: async id => { assert.equal(id, submitted.id); return submitted; }}, unexpected);
  assert.equal(job.id, submitted.id);
  await resumeFaceJob(intent, {find: async () => null, submit: async q => { assert.equal(q, intent.selection); return job; },
    get: unexpected}, id => assert.equal(id, job.id));
});
test('서버 조회가 실패하면 생성 요청을 다시 보내지 않는다', async () => {
  await assert.rejects(resumeFaceJob(intent, {find: async () => { throw Error('조회 실패'); }, submit: unexpected, get: unexpected}, unexpected), /조회 실패/);
});
test('체형 생성이 실패해 pending이 비워져도 재실행은 체형 화면으로 복구한다', () => {
  const body: FaceIntent = {...intent, kind: 'body', sourceFaceId: 'face', build: 'f_average'};
  const started = beginEnrollment(body, 'style');
  assert.equal(enrollmentReviewKind(started), 'body');
  assert.equal(enrollmentReviewKind({...started, pending: null}), 'body');
});
test('직전 결과가 체형이어도 새 얼굴 생성 실패 뒤에는 얼굴 화면으로 복구한다', () => {
  const started = {...{reviewKind: 'body' as const}, ...beginEnrollment(intent, 'style')};
  assert.equal(enrollmentReviewKind({...started, pending: null}), 'face');
});
