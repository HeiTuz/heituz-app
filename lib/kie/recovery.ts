import type { Request, Response } from 'express';
import type { RuntimeContext } from '../runtimeContext.js';
import { runGeneratePipeline } from '../generatePipeline.js';
import { runNodeGeneration } from '../nodeGeneration.js';
import { listHistoryRows } from '../historyList.js';
import { listJobs, listTerminalJobs, startJob, finishJob, updateJobAdmission } from '../inflight.js';
import { publishJobEvent } from '../ssePublish.js';
import { createDbKieTaskStore } from './dbTaskStore.js';
import { listKieReceipts, claimKieRecovery, markKieSaved } from './recoveryStore.js';
import type { KieReceipt } from './taskStore.js';
import { KieError } from './client.js';
import { isLegacyKieSeedreamData } from '../../shared/workflow/legacyKieSeedream.js';
import { logEvent } from '../logger.js';

const running = new Map<string, Promise<void>>();
function restoreTracking(receipt: KieReceipt) {
  if (listJobs().some(job => job.requestId === receipt.requestId)) return;
  const body = receipt.recovery?.body ?? {};
  const kind = receipt.recovery?.surface ?? 'classic';
  startJob({ requestId: receipt.requestId, kind, prompt: String(body.prompt ?? ''), respectCanceledTombstone: true,
    meta: { kind, sessionId: body.sessionId, clientNodeId: body.clientNodeId,
      kie: { taskId: receipt.taskId ?? null, state: receipt.status, autoResubmit: false } } });
}
async function savedResult(ctx: RuntimeContext, receipt: KieReceipt): Promise<boolean> {
  // Covers a normal interruption after the image was written but before the
  // SQLite saved checkpoint. Embedded metadata survives a missing sidecar.
  // A layer decomposition saved several files under the one request, the base image first; any other request saved one.
  const rows = (await listHistoryRows(ctx.config.storage.generatedDir))
    .filter(item => item.requestId === receipt.requestId && item.provider === 'kie')
    .sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0));
  const row = rows[0];
  if (!row && !receipt.savedFilename) return false;
  const filename = row?.filename ?? receipt.savedFilename!;
  if (row) await markKieSaved(receipt.requestId, row.filename);
  const payload = { ...row, filename, image: row?.url, requestId: receipt.requestId,
    ...(rows.length > 1 ? { images: rows.map(item => ({ filename: item.filename, url: item.url, layer: item.layer ?? null })), count: rows.length } : {}) };
  publishJobEvent(receipt.requestId, 'done', payload);
  finishJob(receipt.requestId, { status: 'completed', httpStatus: 200,
    meta: { filenames: rows.length > 1 ? rows.map(item => item.filename) : [filename], imageCount: Math.max(rows.length, 1) } });
  return true;
}
async function resumeOwned(ctx: RuntimeContext, receipt: KieReceipt) {
  if (!receipt.recovery && receipt.taskId && !receipt.savedFilename) throw new KieError('KIE_RECOVERY_UNAVAILABLE', receipt.taskId);
  restoreTracking(receipt);
  if (await savedResult(ctx, receipt)) return;
  if (!receipt.taskId) {
    receipt.status = 'unknown';
    await createDbKieTaskStore().write(receipt);
    const job = listJobs().find(job => job.requestId === receipt.requestId);
    if (job) updateJobAdmission(receipt.requestId, { meta: { ...job.meta,
      kie: { taskId: null, state: 'unknown', autoResubmit: false } } });
    finishJob(receipt.requestId, { status: 'error', httpStatus: 409, errorCode: 'KIE_SUBMISSION_UNKNOWN' });
    return;
  }
  if (!receipt.recovery) throw new KieError('KIE_RECOVERY_UNAVAILABLE', receipt.taskId);
  // A Seedream 5.5 task KIE accepted before its model moved to fal (an image, or a layer decomposition: both run at fal now). The pipelines below would read its
  // recorded model and size through lanes that no longer have them, fail half way (a node run would already have taken its ledger attempt over) and throw out of the
  // startup loop that resumes the receipts after it. It is settled here by name instead: the job ends in doubt (the result exists at KIE and was billed), the ledger
  // keeps the attempt parked as it already is, and the next receipt is looked at. A receipt of surface 'layers' can only be one of those (nothing writes one any more).
  // These jobs are to be emptied before the update.
  if (isLegacyKieSeedreamData(receipt.recovery.body) || receipt.recovery.surface === 'layers') {
    logEvent('kie', 'recovery_legacy_seedream', { requestId: receipt.requestId, taskId: receipt.taskId, surface: receipt.recovery.surface });
    finishJob(receipt.requestId, { status: 'error', httpStatus: 409, errorCode: 'KIE_RECOVERY_MODEL_MOVED' });
    return;
  }
  const req = { body: { ...receipt.recovery.body, provider: 'kie', n: 1,
    requestId: receipt.requestId, async: true }, id: receipt.requestId, get: () => undefined } as unknown as Request;
  const response = { headersSent: false, writableEnded: false, status: () => response, setHeader() {},
    json: () => { response.headersSent = true; response.writableEnded = true; return response; } };
  const res = response as unknown as Response;
  if (receipt.recovery.surface === 'node') await runNodeGeneration(req, res, ctx, { kieRecovery: receipt.recovery });
  else await runGeneratePipeline(req, res, ctx, { kieRecovery: receipt.recovery });
}
export async function resumeKieJob(ctx: RuntimeContext, id: string): Promise<void> {
  if (running.has(id)) return running.get(id);
  const stored = await createDbKieTaskStore().read(id);
  if (!stored) throw new KieError('KIE_TASK_NOT_FOUND');
  if (stored.taskId && !ctx.kieApiKey?.trim()) throw new KieError('KIE_NOT_CONFIGURED');
  if (stored.canceled) return;
  if (listTerminalJobs().some(job => job.requestId === id && job.status === 'canceled')) return;
  const work = (async () => {
    const receipt = await claimKieRecovery(id);
    if (!receipt) return;
    try { await resumeOwned(ctx, receipt); }
    finally {
      const store = createDbKieTaskStore(), latest = await store.read(id);
      if (latest) { latest.ownerPid = 0; delete latest.ownerStartedAt; await store.write(latest); }
    }
  })();
  running.set(id, work);
  try { await work; } finally { running.delete(id); }
}
export async function resumeKieJobs(ctx: RuntimeContext): Promise<void> {
  // Sequential recovery respects the current one-image request lane and avoids
  // introducing another batch scheduler. Missing snapshots are left untouched.
  for (const receipt of listKieReceipts()) {
    if (!receipt.canceled && receipt.recovery && receipt.status !== 'failed'
      && (!receipt.taskId || ctx.kieApiKey?.trim())
      && (!receipt.savedFilename || listJobs().some(job => job.requestId === receipt.requestId))) {
      await resumeKieJob(ctx, receipt.requestId);
    }
  }
}
