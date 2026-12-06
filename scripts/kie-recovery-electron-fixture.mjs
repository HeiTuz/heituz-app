// Only imported into the runner's temporary server copy. Never mounted by the app.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createDbKieTaskStore } from '../lib/kie/dbTaskStore.js';
import { listKieReceipts } from '../lib/kie/recoveryStore.js';
import { resumeKieJobs } from '../lib/kie/recovery.js';
import { listJobs, listTerminalJobs, startJob } from '../lib/inflight.js';
const json = data => new Response(JSON.stringify({ code: 200, data }));
function registerSeedRoute(app, phase) {
  app.post('/api/fixture/kie-seed', async (req, res) => {
    assert.equal(phase, 'kie-recovery-seed');
    const { sessionId, ids } = req.body;
    assert.equal(typeof sessionId, 'string'); assert.equal(ids.length, 3);
    for (let i = 0; i < 3; i++) {
      const label = ['a', 'b', 'unknown'][i], requestId = `fixture-job-${label}`;
      const checkpoint = { requestId, fingerprint: `fixture-${label}`, ownerPid: process.pid,
        status: i === 0 ? 'accepted' : i === 1 ? 'success' : 'unknown',
        ...(i < 2 ? { taskId: `fixture-task-${label}` } : {}),
        ...(i === 1 ? { resultUrls: ['https://fixture.invalid/b.png'] } : {}),
        recovery: { surface: 'node', actualPrompt: `Captured mock prompt ${label}`, body: {
          provider: 'kie', model: 'gpt-image-2-text-to-image', prompt: `Editable ${label}`, size: 'kie:16:9:2K',
          format: 'png', mode: 'direct', n: 1, sessionId, clientNodeId: ids[i] } } };
      assert.equal(await createDbKieTaskStore().reserve(checkpoint), true);
      startJob({ requestId, kind: 'node', prompt: `Editable ${label}`, meta: { sessionId, clientNodeId: ids[i],
        kie: { taskId: checkpoint.taskId ?? null, state: checkpoint.status } } });
    }
    res.json({ ok: true });
  });
}
export async function installKieRecoveryFixture(ctx) {
  assert.match(ctx.rootDir, /^\/(?:private\/)?tmp\/imggen2-electron-restart-[^/]+\/app$/);
  assert.equal(await readFile(join(ctx.rootDir, '.restart-fixture-owned'), 'utf8'), 'temporary-offline-test\n');
  const phase = await readFile(join(ctx.rootDir, '.kie-recovery-phase'), 'utf8');
  assert.ok(['kie-recovery-seed', 'kie-recovery-reopen', 'kie-recovery-again'].includes(phase));
  const output = join(ctx.rootDir, 'output/electron-restart'); await mkdir(output, { recursive: true });
  const calls = [], downloads = [];
  ctx.kieApiKey = 'synthetic-fixture-only'; ctx.kiePollDelayMs = 0;
  ctx.kieFetch = async (input, init) => {
    const url = String(input), method = init?.method ?? 'GET'; calls.push({ url, method });
    assert.equal(method, 'GET', 'Recovery cannot submit a provider task');
    assert.equal(url, 'https://api.kie.ai/api/v1/jobs/recordInfo?taskId=fixture-task-a');
    return json({ taskId: 'fixture-task-a', state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://fixture.invalid/a.png'] }) });
  };
  ctx.kieDownloadImage = async url => {
    assert.match(url, /^https:\/\/fixture\.invalid\/[ab]\.png$/); downloads.push(url);
    return readFile(join(ctx.config.storage.generatedDir, 'restart-source.png'));
  };
  return app => {
  app.get('/api/inflight', (req, res) => {
    const filter = { kind: typeof req.query.kind === 'string' ? req.query.kind : undefined,
      sessionId: typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined };
    res.json({ jobs: listJobs(filter), terminalJobs: listTerminalJobs(filter) });
  });
  registerSeedRoute(app, phase);
  let work = Promise.resolve();
  if (phase !== 'kie-recovery-seed') work = resumeKieJobs(ctx);
  app.get('/api/fixture/kie-proof', async (_req, res) => {
    await work;
    const report = { phase, calls, downloads, receipts: listKieReceipts(), realProviderRequests: 0 };
    await writeFile(join(output, `${phase}-server.json`), JSON.stringify(report, null, 2));
    res.json(report);
  });
  };
}
