import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { CloudJobs } from '../cloud/jobs.ts';
import { jobSchema } from '../cloud/jobStore.ts';
import { CloudQuotes } from '../cloud/quotes.ts';
import { createEnrollmentService } from '../cloud/enrollment.ts';
import { deleteEnrollment, saveEnrollmentSheet } from '../cloud/enrollmentStore.ts';
import { cloudJobsFixture, cloudPng } from './_cloudJobsFixture.ts';

test('차감 승인 뒤 등록을 삭제해도 이미 완료된 공급자 건은 한 번만 정산하고 시트를 되살리지 않는다', async t => {
  const f = await cloudJobsFixture(t), job = await f.submit();
  const stored = f.store.get('job', job.id, jobSchema)!;
  f.store.put('job', job.id, { ...stored, enrollment: { kind: 'face_sheet', isSheet: true, templateVersion: 'face-sheet-v1' } });
  deleteEnrollment(f.store, 'account');
  const result = await f.worker.inspect('account', job.id);
  assert.equal(result.code, 'ENROLLMENT_DELETED');
  assert.equal(result.chargedCredits, 7);
  await f.worker.inspect('account', job.id);
  assert.equal(f.wallet.balance('account').spent, 7);
  assert.equal(f.wallet.ledger('account').filter(e => e.kind === 'commit').length, 1);
  assert.deepEqual(f.store.list('enrollment-sheet', z.unknown()), []);
  assert.deepEqual(f.store.list('enrollment-sheet-bytes', z.unknown()), []);
});

test('스타일 해석 중 삭제한 시트로는 공급자 제출이나 잔액 예약을 하지 않는다', async t => {
  const f = await cloudJobsFixture(t);
  let deleting = false;
  const service = createEnrollmentService({ store: f.store, now: f.now, resolveStylePrompt: () => {
    if (deleting) deleteEnrollment(f.store, 'account');
    return 'Local portrait';
  } });
  const bytes = cloudPng.toString('base64');
  const hash = createHash('sha256').update(cloudPng).digest('hex');
  saveEnrollmentSheet(f.store, { accountId: 'account', sheetId: 'confirmed', kind: 'face_sheet',
    templateVersion: 'face-sheet-v1', bytes: cloudPng, contentType: 'image/png', moderationResult: 'allow', minorRisk: false, nowMs: f.now() });
  const quotes = new CloudQuotes(f.store, f.wallet, f.pricing, f.now, 60_000, service);
  const jobs = new CloudJobs(f.store, f.wallet, quotes, f.port, f.now, 86400, { enrollment: service });
  const input = { kind: 'image', modelId: 'seedream-5-5', size: 'fal:3:4:1K', quality: 'medium', format: 'png',
    template: { id: 'imggen2.style.withSheet', styleId: 'portrait', sheetId: 'confirmed' }, images: [{ b64: bytes }] };
  const { quote } = await quotes.issue('account', input);
  deleting = true;
  await assert.rejects(jobs.create('account', { input, quoteId: quote.quoteId, clientAttemptId: 'delete-before-submit' }), /ENROLLMENT_DELETED/);
  assert.equal(f.wallet.balance('account').available, 100);
  assert.equal(f.queue.posts.length, 0);
  assert.equal(f.store.get('enrollment-sheet', 'confirmed', z.object({ resultHash: z.literal(hash) })), undefined);
});
