import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { executionTestProcess } from './_executionTestProcess.ts';
import { openRouteHarness, type RouteCase } from './_executionRouteHarness.ts';
import type { KieReceipt } from '../lib/kie/taskStore.ts';
import { KIE_MODEL } from '../lib/kie/schema.ts';
import { LEGACY_KIE_SEEDREAM_MODEL } from '../shared/workflow/legacyKieSeedream.ts';

const json = (data: unknown) => new Response(JSON.stringify({ code: 200, data }));
const key = 'network-free-fixture';
async function seed(f: RouteCase, suffix: string, status: KieReceipt['status'] = 'accepted', surface: 'classic' | 'node' | 'layers' = 'node') {
  const { createDbKieTaskStore } = await import('../lib/kie/dbTaskStore.ts');
  const id = `${f.requestId}-${suffix}`;
  const receipt: KieReceipt = { requestId: id, fingerprint: suffix, status, ownerPid: 0,
    ...(status === 'unknown' || status === 'submitting' ? {} : { taskId: `task-${suffix}` }),
    ...(status === 'success' ? { resultUrls: [`https://fixture.invalid/${suffix}.png`] } : {}),
    recovery: { surface, actualPrompt: `Captured actual prompt ${suffix}`,
      body: { provider: 'kie', model: KIE_MODEL, prompt: `Original ${suffix}`, size: 'kie:16:9:2K',
        format: 'png', n: 1, mode: 'direct', sessionId: 'batch-session', clientNodeId: suffix } } };
  await createDbKieTaskStore().reserve(receipt);
  return receipt;
}
async function recover(f: RouteCase, id?: string) {
  const recovery = await import('../lib/kie/recovery.ts');
  await f.trackWork(id ? recovery.resumeKieJob(f.ctx, id) : recovery.resumeKieJobs(f.ctx));
  await f.waitSettled();
}
async function rows(f: RouteCase) { return (await import('../lib/historyList.ts')).listHistoryRows(f.generatedDir); }
async function receipt(id: string) { return (await import('../lib/kie/dbTaskStore.ts')).createDbKieTaskStore().read(id); }
if (executionTestProcess(import.meta.url)) {
  const harness = await openRouteHarness();
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
  test.after(() => harness.close());

  test('DB reopen recovers independent batch tasks: accepted polls; success downloads only; zero createTask', async () => {
    let queried = 0;
    await harness.run('classic', { context: { kieApiKey: key, kiePollDelayMs: 0 }, upstream(call) {
      assert.equal(call.method, 'GET');
      if (call.url.includes('recordInfo')) {
        queried++;
        assert.ok(call.url.endsWith('task-a'));
        return json({ taskId: 'task-a', state: queried === 1 ? 'generating' : 'success',
          resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/a.png'] }) });
      }
      assert.equal(call.headers.has('authorization'), false);
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    } }, async f => {
      const a = await seed(f, 'a'), b = await seed(f, 'b', 'success');
      const { startJob, purgeStaleJobs, listTerminalJobs } = await import('../lib/inflight.ts');
      startJob({ requestId: a.requestId, kind: 'node', prompt: 'Original a', meta: { sessionId: 'batch-session', clientNodeId: 'a' } });
      (await import('../lib/db.ts')).getDb().prepare('UPDATE inflight SET started_at = 1 WHERE request_id = ?').run(a.requestId);
      (await import('../lib/db.ts')).closeDb();
      purgeStaleJobs();
      await recover(f);
      const history = await rows(f);
      assert.equal(history.length, 2); assert.equal(queried, 2);
      for (const original of [a, b]) {
        const saved = history.find(row => row.requestId === original.requestId)!;
        assert.equal(saved.clientNodeId, original.recovery!.body.clientNodeId);
        assert.equal(saved.sessionId, 'batch-session');
        assert.equal(saved.actualPrompt, original.recovery!.actualPrompt);
        assert.equal(saved.kie.taskId, original.taskId);
        assert.equal((await receipt(original.requestId))?.savedFilename, saved.filename);
        assert.equal(listTerminalJobs().find(job => job.requestId === original.requestId)?.status, 'completed');
      }
      const bytes = await Promise.all(history.map(row => readFile(join(f.generatedDir, row.filename))));
      (await import('../lib/db.ts')).closeDb(); await recover(f);
      assert.equal((await rows(f)).length, 2); assert.equal(f.calls.length, 4);
      for (let i = 0; i < history.length; i++) assert.deepEqual(await readFile(join(f.generatedDir, history[i].filename)), bytes[i]);
    });
  });

  test('concurrent resume callers share one query/download/save and retain original idempotency receipt', async () => {
    await harness.run('classic', { context: { kieApiKey: key }, upstream(call) {
      assert.equal(call.method, 'GET');
      if (call.url.includes('recordInfo')) return json({ taskId: 'task-race', state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/race.png'] }) });
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    } }, async f => {
      const original = await seed(f, 'race', 'accepted', 'classic');
      await Promise.all([recover(f, original.requestId), recover(f, original.requestId)]);
      assert.equal(f.calls.length, 2); assert.equal((await rows(f)).length, 1);
      // The execution ledger is the record now: one run for the request, one attempt, succeeded with the stored file.
      const { getDb } = await import('../lib/db.ts');
      const ledger = await import('../lib/engine/ledger.ts');
      const run = ledger.getRunByRequestId(getDb(), original.requestId)!;
      assert.equal(run.status, 'succeeded');
      const attempts = ledger.listAttempts(getDb(), { runId: run.id });
      assert.equal(attempts.length, 1); assert.equal(attempts[0]!.status, 'succeeded');
      assert.equal(attempts[0]!.resultFilename, (await rows(f))[0]!.filename);
    });
  });

  test('failed download resumes from cached successful task without another query or submission', async () => {
    let downloads = 0;
    await harness.run('classic', { context: { kieApiKey: key }, upstream(call) {
      assert.equal(call.method, 'GET'); assert.equal(call.url, 'https://fixture.invalid/download.png');
      return ++downloads === 1 ? new Response('', { status: 404 }) : new Response(png, { headers: { 'content-type': 'image/png' } });
    } }, async f => {
      const original = await seed(f, 'download', 'success', 'classic');
      await recover(f, original.requestId);
      assert.equal((await receipt(original.requestId))?.status, 'success');
      assert.equal((await rows(f)).length, 0);
      (await import('../lib/db.ts')).closeDb();
      await recover(f, original.requestId);
      assert.equal(downloads, 2); assert.equal((await rows(f)).length, 1);
    });
  });

  test('a classic receipt that predates the ledger is recorded as an accepted task and finished by lookups alone: one run, one attempt, the task id kept', async () => {
    await harness.run('classic', { context: { kieApiKey: key, kiePollDelayMs: 0 }, upstream(call) {
      assert.equal(call.method, 'GET', 'a lookup, never a createTask');
      if (call.url.includes('recordInfo')) return json({ taskId: 'task-ledger', state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/ledger.png'] }) });
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    } }, async f => {
      const original = await seed(f, 'ledger', 'accepted', 'classic');
      assert.equal(original.taskId, 'task-ledger');
      await recover(f, original.requestId);
      assert.equal((await rows(f)).length, 1);
      const ledger = await import('../lib/engine/ledger.ts');
      const { getRunCore } = await import('../lib/engine/service.ts');
      const found = ledger.attemptOfJobRequest(getRunCore().db, original.requestId);
      assert.ok(found?.attempt, 'the ledger has the request');
      assert.equal(found.attempt.status, 'succeeded');
      assert.equal(found.attempt.providerTaskId, 'task-ledger', 'the provider task id is kept as evidence');
      assert.equal(ledger.listAttempts(getRunCore().db, { runId: found.run.id }).length, 1, 'recovery made no second attempt');
    });
  });

  test('image written before saved checkpoint is reconciled by request ID without any provider operation', async () => {
    await harness.run('classic', { context: { kieApiKey: key }, upstream: () => assert.fail('Saved output must not contact provider') }, async f => {
      const original = await seed(f, 'saved', 'accepted', 'classic');
      await writeFile(join(f.generatedDir, 'preserved.png'), png);
      await writeFile(join(f.generatedDir, 'preserved.png.json'), JSON.stringify({ provider: 'kie', requestId: original.requestId,
        sessionId: 'batch-session', clientNodeId: 'saved', prompt: 'Original saved', kie: { taskId: original.taskId, state: 'success' } }));
      const before = await readFile(join(f.generatedDir, 'preserved.png'));
      (await import('../lib/db.ts')).closeDb(); await recover(f);
      assert.equal((await receipt(original.requestId))?.savedFilename, 'preserved.png');
      assert.equal((await rows(f)).length, 1); assert.equal(f.calls.length, 0);
      assert.deepEqual(await readFile(join(f.generatedDir, 'preserved.png')), before);
    });
  });

  test('unknown submission, canceled job, and live owner never submit/query; missing key does not claim', async () => {
    await harness.run('classic', { context: { kieApiKey: key }, upstream: () => assert.fail('Blocked work must remain local') }, async f => {
      const unknown = await seed(f, 'unknown', 'submitting');
      const canceled = await seed(f, 'canceled');
      const live = await seed(f, 'live'); live.ownerPid = process.pid;
      await (await import('../lib/kie/dbTaskStore.ts')).createDbKieTaskStore().write(live);
      const jobs = await import('../lib/inflight.ts');
      jobs.startJob({ requestId: canceled.requestId, kind: 'node' }); jobs.finishJob(canceled.requestId, { canceled: true });
      (await import('../lib/db.ts')).closeDb(); await recover(f);
      assert.equal((await receipt(unknown.requestId))?.status, 'unknown');
      const terminal = jobs.listTerminalJobs().find(job => job.requestId === unknown.requestId)!;
      assert.equal(terminal.errorCode, 'KIE_SUBMISSION_UNKNOWN');
      assert.deepEqual(terminal.meta.kie, { taskId: null, state: 'unknown', autoResubmit: false });
      assert.equal(f.calls.length, 0); assert.equal((await rows(f)).length, 0);
      assert.equal((await receipt(canceled.requestId))?.canceled, true);
      const stale = { ...canceled, status: 'success' as const };
      await (await import('../lib/kie/dbTaskStore.ts')).createDbKieTaskStore().write(stale);
      assert.equal((await receipt(canceled.requestId))?.canceled, true, 'late query cannot erase cancellation');
      jobs._resetForTests(); await recover(f, canceled.requestId);
      assert.equal(f.calls.length, 0, 'cancellation survives terminal-cache expiry');
      f.ctx.kieApiKey = undefined;
      await recover(f, unknown.requestId);
      assert.equal(jobs.listTerminalJobs().find(job => job.requestId === unknown.requestId)?.errorCode, 'KIE_SUBMISSION_UNKNOWN');
      assert.equal(f.calls.length, 0, 'unknown explanation does not require authentication');
      await assert.rejects(recover(f, live.requestId), { code: 'KIE_NOT_CONFIGURED' });
      assert.equal((await receipt(live.requestId))?.ownerPid, process.pid);
    });
  });

  test('existing node generation creates one task and persists its own recovery snapshot; references/count reject', async () => {
    await harness.run('node', { context: { kieApiKey: key }, upstream(call) {
      if (call.url.endsWith('createTask')) return json({ taskId: 'task-node' });
      if (call.url.includes('recordInfo')) return json({ taskId: 'task-node', state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/node.png'] }) });
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    } }, async f => {
      const response = await f.post({ provider: 'kie', model: KIE_MODEL, prompt: 'Original node', sessionId: 'batch-session', clientNodeId: 'node', size: 'kie:1:1:1K' });
      assert.equal(response.status, 200, await response.clone().text()); await f.waitSettled();
      const value = await response.json(); assert.equal(value.kie.taskId, 'task-node');
      const checkpoint = await receipt(f.requestId);
      assert.equal(checkpoint?.recovery?.surface, 'node'); assert.equal(checkpoint?.recovery?.body.clientNodeId, 'node');
      assert.equal(JSON.stringify(checkpoint).includes(key), false);
      assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
      for (const invalid of [{ parentNodeId: 'not-read' }, { references: ['invalid-not-read'] }, { n: 2 }]) {
        const rejected = await f.post({ provider: 'kie', model: KIE_MODEL, prompt: 'Reject input', ...invalid });
        assert.equal(rejected.status, 400);
      }
      assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
    });
  });
  test('existing local resume HTTP route returns task state, unknown/key/missing/snapshot refusals and never creates a task', async () => {
    await harness.run('classic', { context: { kieApiKey: key }, upstream(call) {
      assert.equal(call.method, 'GET');
      if (call.url.includes('recordInfo')) return json({ taskId: 'task-http', state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/http.png'] }) });
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    } }, async f => {
      const known = await seed(f, 'http', 'accepted', 'classic'), unknown = await seed(f, 'http-unknown', 'unknown');
      const path = (id: string) => `/api/inflight/${id}/resume`;
      const missing = await f.postTo(path('missing-task')); assert.equal(missing.status, 404);
      f.ctx.kieApiKey = undefined;
      const blocked = await f.postTo(path(known.requestId)); assert.equal(blocked.status, 401);
      const uncertain = await f.postTo(path(unknown.requestId)); assert.equal(uncertain.status, 409);
      assert.equal((await uncertain.json()).code, 'KIE_SUBMISSION_UNKNOWN');
      assert.equal(f.calls.length, 0);
      f.ctx.kieApiKey = key;
      const result = await f.postTo(path(known.requestId)); assert.equal(result.status, 200);
      assert.deepEqual((await result.json()).kie, { taskId: 'task-http', state: 'success' });
      await f.waitSettled(); assert.equal((await rows(f)).length, 1); assert.equal(f.calls.length, 2);
      const legacy = await seed(f, 'no-snapshot'); delete legacy.recovery;
      await (await import('../lib/kie/dbTaskStore.ts')).createDbKieTaskStore().write(legacy);
      const unavailable = await f.postTo(path(legacy.requestId)); assert.equal(unavailable.status, 409);
      assert.equal((await unavailable.json()).code, 'KIE_RECOVERY_UNAVAILABLE');
      assert.equal(f.calls.length, 2, 'Missing snapshot cannot invent metadata or submit');
    });
  });

  test('a Seedream 5.5 task KIE accepted before the model moved to fal is settled in doubt by name, with no query, and later receipts are still resumed', async () => {
    await harness.run('classic', { context: { kieApiKey: key, kiePollDelayMs: 0 }, upstream(call) {
      assert.equal(call.method, 'GET');
      if (call.url.includes('recordInfo')) {
        assert.ok(call.url.endsWith('task-after'), 'only the later receipt is asked about');
        return json({ taskId: 'task-after', state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/after.png'] }) });
      }
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    } }, async f => {
      const store = (await import('../lib/kie/dbTaskStore.ts')).createDbKieTaskStore();
      const olds = [];
      for (const [suffix, surface] of [['old-node', 'node'], ['old-classic', 'classic']] as const) {
        const old = await seed(f, suffix, 'accepted', surface);
        old.recovery!.body.model = LEGACY_KIE_SEEDREAM_MODEL; old.recovery!.body.size = 'kie-seedream:16:9:2K';
        await store.write(old); olds.push(old);
      }
      const after = await seed(f, 'after', 'accepted', 'classic');
      (await import('../lib/db.ts')).closeDb();
      await recover(f);
      const jobs = await import('../lib/inflight.ts');
      for (const old of olds) {
        const job = jobs.listTerminalJobs().find(entry => entry.requestId === old.requestId)!;
        assert.equal(job.status, 'error', old.requestId); assert.equal(job.errorCode, 'KIE_RECOVERY_MODEL_MOVED'); assert.equal(job.httpStatus, 409);
        assert.equal((await receipt(old.requestId))?.taskId, old.taskId, 'the task id stays on the receipt, as the evidence the job exists at KIE');
      }
      assert.equal((await rows(f)).filter(row => row.requestId === after.requestId).length, 1, 'the receipt after the old ones was resumed');
      assert.equal(f.calls.length, 2, 'one query and one download, for the later receipt only; no createTask');
    });
  });


  test('a layer decomposition KIE accepted before it moved to fal is settled in doubt by name, with no query and no new request, and later receipts are still resumed', async () => {
    await harness.run('classic', { context: { kieApiKey: key, kiePollDelayMs: 0 }, upstream(call) {
      assert.equal(call.method, 'GET', 'nothing is created or uploaded');
      if (call.url.includes('recordInfo')) {
        assert.ok(call.url.endsWith('task-after'), 'only the later receipt is asked about');
        return json({ taskId: 'task-after', state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/after.png'] }) });
      }
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    } }, async f => {
      const store = (await import('../lib/kie/dbTaskStore.ts')).createDbKieTaskStore();
      const old = await seed(f, 'old-layers', 'accepted', 'layers');
      Object.assign(old.recovery!.body, { model: 'seedream/5-5-layer-decomposition', source: 'source.png', size: 'auto', maxImages: 10, textRecognition: false });
      await store.write(old);
      const after = await seed(f, 'after', 'accepted', 'classic');
      (await import('../lib/db.ts')).closeDb();
      await recover(f);
      const job = (await import('../lib/inflight.ts')).listTerminalJobs().find(entry => entry.requestId === old.requestId)!;
      assert.equal(job.status, 'error'); assert.equal(job.errorCode, 'KIE_RECOVERY_MODEL_MOVED'); assert.equal(job.httpStatus, 409);
      assert.equal((await receipt(old.requestId))?.taskId, old.taskId, 'the task id stays on the receipt, as the evidence the job exists at KIE');
      assert.equal((await rows(f)).filter(row => row.requestId === old.requestId).length, 0, 'nothing is stored for it');
      assert.equal((await rows(f)).filter(row => row.requestId === after.requestId).length, 1, 'the receipt after it was resumed');
      assert.equal(f.calls.length, 2, 'one query and one download, for the later receipt only');
    });
  });

}
