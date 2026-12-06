import type express from 'express';
import { z } from 'zod';
import type { CloudAuth } from './auth.js';
import { bearer } from './app.js';
import type { CloudJobs } from './jobs.js';
import type { CloudWorker } from './worker.js';
import { getJob } from './jobStore.js';
import { readResult } from './results.js';
import { CloudError } from './errors.js';
import { hasCurrentConsent } from './consent.js';
import { grantDailyFree, type DailyFreeConfig, type DailyFreeDenyReason } from './dailyFree.js';
import { mountCloudEnrollment } from './enrollmentRoutes.js';
import { readEnrollmentSheetBytes } from './enrollmentStore.js';
import { detectImageMimeFromB64, detectVideoMimeFromB64 } from '../lib/refs.js';

function walletBalancePayload(auth: CloudAuth, jobs: CloudJobs, accountId: string, consentRequired: boolean) {
  return {
    ...jobs.wallet.balance(accountId),
    trialAvailable: jobs.wallet.trialAvailable(accountId),
    ...auth.creditAccess(accountId),
    ...(consentRequired ? { consentCurrent: hasCurrentConsent(jobs.store, accountId) } : {}),
  };
}

function extractDeviceIdHash(req: express.Request): string | undefined {
  const header = req.header('x-device-id-hash');
  if (typeof header === 'string' && header.trim()) return header.trim();
  const body = req.body as { deviceIdHash?: unknown } | undefined;
  return typeof body?.deviceIdHash === 'string' && body.deviceIdHash.trim() ? body.deviceIdHash.trim() : undefined;
}

function dailyFreeErrorStatus(reason: DailyFreeDenyReason): number {
  return reason === 'DEVICE_ATTESTATION_REQUIRED' || reason === 'REPEAT_REFUND_BLOCKED' ? 403 : 429;
}

export function mountCloudJobs(
  app: express.Express,
  auth: CloudAuth,
  jobs: CloudJobs,
  worker: CloudWorker,
  consentRequired = false,
  dailyFree?: DailyFreeConfig,
  isActiveSubscriber?: (accountId: string) => boolean,
) {
  const account = (req: express.Request) => auth.account(bearer(req.headers.authorization));
  app.get('/v1/wallet', (req, res) => {
    res.json(walletBalancePayload(auth, jobs, account(req), consentRequired));
  });
  app.post('/v1/wallet/daily-free', (req, res) => {
    const accountId = account(req);
    const deviceIdHash = extractDeviceIdHash(req);
    const result = grantDailyFree(jobs.store, jobs.wallet, accountId, {
      ...dailyFree,
      now: dailyFree?.now ?? jobs.now,
      isSubscriber: Boolean(isActiveSubscriber?.(accountId)),
      ...(deviceIdHash ? { deviceIdHash } : {}),
    });
    if ('reason' in result) {
      res.status(dailyFreeErrorStatus(result.reason)).json({ code: result.reason, granted: false, reason: result.reason, kstDate: result.kstDate });
      return;
    }
    res.json({
      granted: true, replayed: result.replayed, kstDate: result.kstDate,
      expiresAt: result.bucket.expiresAt, amount: result.bucket.amount, bucket: result.bucket,
      balance: walletBalancePayload(auth, jobs, accountId, consentRequired),
    });
  });
  app.post('/v1/quotes', async (req, res) => { res.json(await jobs.quotes.issue(account(req), req.body)); });
  app.post('/v1/jobs', async (req, res) => { res.json(await jobs.create(account(req), req.body)); });
  app.get('/v1/jobs', (req, res) => { res.json(jobs.byAttempt(account(req), z.string().parse(req.query.clientAttemptId))); });
  app.get('/v1/jobs/:id', (req, res) => { res.json(jobs.status(account(req), z.string().parse(req.params.id))); });
  app.post('/v1/jobs/:id/reconcile', async (req, res) => { res.json(await worker.inspect(account(req), z.string().parse(req.params.id))); });
  app.post('/v1/jobs/:id/cancel', async (req, res) => { res.json(await worker.cancel(account(req), z.string().parse(req.params.id))); });
  app.get('/v1/jobs/:id/result', (req, res) => {
    const accountId = account(req);
    const job = getJob(jobs.store, accountId, z.string().parse(req.params.id));
    if (job.state !== 'succeeded' || !job.resultHash) throw new CloudError('CLOUD_RESULT_NOT_READY');
    const result = job.enrollment?.isSheet
      ? readEnrollmentSheetBytes(jobs.store, accountId, job.id, jobs.now())
      : readResult(jobs.store, job.id);
    if (!result) throw new CloudError('CLOUD_RESULT_NOT_FOUND', 404);
    const b64 = result.bytes.toString('base64');
    const mime = job.kind === 'video'
      ? (detectVideoMimeFromB64(b64) === 'video/mp4' ? 'video/mp4' : null)
      : detectImageMimeFromB64(b64);
    if (!mime) throw new CloudError('CLOUD_RESULT_CORRUPT', 500);
    res.set('X-Content-Type-Options', 'nosniff').type(mime).send(result.bytes);
  });
  mountCloudEnrollment(app, auth, jobs.store, jobs.now);
}
