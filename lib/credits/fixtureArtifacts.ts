import { createHash } from 'node:crypto';
import { join } from 'node:path';
import sharp from 'sharp';
import { saveNode, loadNodeB64 } from '../nodeStore.js';
import { listHistoryRows } from '../historyList.js';
import { startJob, listJobs, listTerminalJobs, finishJob, updateJobAdmission } from '../inflight.js';
import type { RuntimeContext } from '../runtimeContext.js';
import { FIXTURE_SVG, type CreditFixtureRuntime } from './fixtureRuntime.js';

// Reuse the application's immutable file writer, embedded metadata and library index.
// No provider transport or auth discovery is reachable through this adapter.
export function createFixtureArtifacts(ctx: RuntimeContext, runtime: CreditFixtureRuntime) {
  const generatedDir = join(ctx.config.storage.configDir, 'generated');
  const running = new Map<string, Promise<ReturnType<typeof runtime.service.status>>>();
  return { track: (account: string, id: string) => track(runtime, account, id), generatedDir,
    async restore(account: string) { const jobs = runtime.store.jobs(account); for (const job of jobs) track(runtime, account, job.requestId);
      return jobs.map(job => runtime.service.status(account, job.requestId)); },
    save(account: string, id: string) {
      runtime.service.status(account, id); // Authorize before sharing any in-process work.
      if (!running.has(id)) running.set(id, save(ctx, runtime, generatedDir, account, id).finally(() => running.delete(id)));
      return running.get(id)!;
    },
    async image(account: string, id: string) {
      const job = await this.save(account, id);
      if (job.state !== 'success') throw Error('CREDIT_RESULT_NOT_READY');
      return Buffer.from(await loadNodeB64(ctx.rootDir, `credit-${id}.png`, generatedDir), 'base64');
    },
  };
}

function track(runtime: CreditFixtureRuntime, account: string, id: string) {
    const job = runtime.store.job(id);
    if (!job || job.accountId !== account) throw Error('CREDIT_JOB_NOT_FOUND');
    const meta = { fixtureOnly: true, creditState: job.state, autoResubmit: false };
    if (listTerminalJobs().some(row => row.requestId === id)) return;
    if (!listJobs().some(row => row.requestId === id)) {
      const started = startJob({ requestId: id, kind: 'classic', prompt: job.input.prompt, meta });
      if (started && !started.ok) throw Error('CREDIT_TRACKING_UNAVAILABLE');
    } else updateJobAdmission(id, { prompt: job.input.prompt, meta });
    if (job.state === 'failed' || job.state === 'unknown' || job.savedResult) finishJob(id, {
      status: job.savedResult ? 'completed' : 'error', meta,
      ...(job.state === 'unknown' ? { errorCode: 'CREDIT_SUBMISSION_UNKNOWN' } : {}) });
  }

async function save(ctx: RuntimeContext, runtime: CreditFixtureRuntime, generatedDir: string, account: string, id: string) {
    const job = runtime.store.job(id);
    if (!job || job.accountId !== account) throw Error('CREDIT_JOB_NOT_FOUND');
    if (job.state !== 'success') return runtime.service.status(account, id);
    const filename = `credit-${id}.png`;
    const row = (await listHistoryRows(generatedDir)).find(item => item.requestId === id && item.filename === filename);
    if (!row) {
      // A missing previously checkpointed file is an error, never a new generation.
      if (job.savedResult) throw Error('CREDIT_SAVED_FILE_MISSING');
      const buffer = await sharp(Buffer.from(FIXTURE_SVG)).png().toBuffer();
      await saveNode(ctx.rootDir, { nodeId: `credit-${id}`, generatedDir, b64: buffer.toString('base64'),
        meta: { requestId: id, prompt: job.input.prompt, model: job.input.modelId, provider: 'credit-fixture',
          fixtureOnly: true, mediaType: 'image', createdAt: Date.now(), format: 'png' } });
    }
    const bytes = Buffer.from(await loadNodeB64(ctx.rootDir, filename, generatedDir), 'base64');
    const result = runtime.service.saveResult(account, id, { resultId: id,
      storageKey: `/api/credit-fixture/jobs/${id}/image`, contentHash: createHash('sha256').update(bytes).digest('hex') });
    track(runtime, account, id); return result;
  }
