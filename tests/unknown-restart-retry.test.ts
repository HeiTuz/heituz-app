import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { withJobTrackingUi, loadJobTrackingUiRuntime } from './_jobTrackingUiFixture.ts';

const root = await mkdtemp('/tmp/imggen2-unknown-retry-');
process.env.IMGGEN2_OFFLINE_PREVIEW = '1';
process.env.IMGGEN2_CONFIG_DIR = join(process.cwd(), '.offline-preview-data');
process.env.IMGGEN2_DB_PATH = join(root, 'sessions.sqlite');
process.env.DOTENV_CONFIG_PATH = join(root, 'empty.env');
await writeFile(process.env.DOTENV_CONFIG_PATH, '');
const { config } = await import('../config.js');
config.storage.dbPath = process.env.IMGGEN2_DB_PATH;
const db = await import('../lib/db.js');
const jobs = await import('../lib/inflight.js');
const sessions = await import('../lib/sessionStore.js');
const { saveNode, loadNodeMeta } = await import('../lib/nodeStore.js');
let incarnation = 0;
const freshJobs = () => import(`../lib/inflight.js?unknown-fixture=${++incarnation}`);
test.beforeEach(() => { jobs._resetForTests(); });
test.after(async () => { db.closeDb(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

test('fresh service and both TTL expiries observe an interrupted request without resubmitting it', async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () => assert.fail('service observation must not call a provider'));
  assert.deepEqual(jobs.startJob({ requestId: 'unknown-original', kind: 'classic', prompt: 'fixture input' }), { ok: true });
  jobs.setJobPhase('unknown-original', 'streaming');
  db.closeDb();
  const restarted = await freshJobs();
  assert.equal(restarted.listJobs()[0].requestId, 'unknown-original');
  assert.deepEqual(restarted.startJob({ requestId: 'unknown-original', kind: 'classic' }), { ok: false, code: 'REQUEST_ID_IN_USE' });
  now += config.inflight.ttlMs + 1;
  restarted.purgeStaleJobs();
  const unknown = restarted.listTerminalJobs()[0];
  assert.equal(unknown.requestId, 'unknown-original');
  assert.equal(unknown.status, 'error');
  assert.equal(unknown.errorCode, 'JOB_TRACKING_TIMEOUT');
  assert.equal(restarted.listJobs().length, 0);
  restarted.purgeStaleJobs();
  assert.deepEqual(restarted.listTerminalJobs()[0], unknown, 'repeat observation cannot create a new attempt');
  now += config.inflight.terminalTtlMs + 1;
  restarted.reapTerminalJobs();
  db.closeDb();
  const expiredService = await freshJobs();
  assert.deepEqual(expiredService.listJobs(), []);
  assert.deepEqual(expiredService.listTerminalJobs(), []);
  const count = db.getDb().prepare('SELECT count(*) AS n FROM inflight').get() as { n: number };
  assert.equal(count.n, 0);
  // Expiry of the tracking only forgets the view; it never submits anything.
  assert.deepEqual(expiredService.listJobs(), [], 'expiry is not provider execution');
});

test('a restarted ledger still names a request by its key; an explicit new key is a new request and leaves the old run as it was', async () => {
  const ledger = await import('../lib/engine/ledger.js');
  const plan = { schema: 'imggen2.run-plan/2', source: 'direct', surface: 'generate', sessionId: null, graphVersion: null, mode: 'node', targets: ['gi-x'], spendCap: null,
    upstreamReuse: null, unchanged: [], summary: { run: 0, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } }, steps: [] };
  ledger.createRun(db.getDb(), { runId: 'run_restart_key', requestId: 'completed-original', plan: plan as never, fingerprint: 'same input', steps: [], attempts: [],
    idempotencyKey: 'completed-key' });
  const original = db.getDb().prepare('SELECT * FROM runs WHERE id = ?').get('run_restart_key');
  db.closeDb();
  const replay = ledger.getRunByIdempotencyKey(db.getDb(), 'completed-key');
  assert.equal(replay?.requestId, 'completed-original');
  assert.equal(ledger.getRunByIdempotencyKey(db.getDb(), 'intentional-new-key'), null, 'a different key names nothing yet');
  assert.deepEqual(db.getDb().prepare('SELECT * FROM runs WHERE id = ?').get('run_restart_key'), original);
});

async function seedUnknownNode(f: any) {
  const originalTime = 1_800_200_000_000;
  f.setNow(originalTime);
  const session = sessions.createSession({ title: 'Unknown retry fixture' });
  const generatedDir = join(root, 'generated');
  const b64 = (await sharp({ create: { width: 2, height: 2, channels: 3, background: '#2168b0' } }).png().toBuffer()).toString('base64');
  await saveNode(root, { nodeId: 'prior-output', b64, generatedDir, meta: {
    prompt: 'prior final', requestId: 'prior-completed', sessionId: session.id, clientNodeId: 'image' } });
  const imagePath = join(generatedDir, 'prior-output.png');
  const originalBytes = await readFile(imagePath), originalSidecar = await readFile(`${imagePath}.json`);
  const priorMeta = await loadNodeMeta(root, 'prior-output', 'png', generatedDir);
  const prior = { ...priorMeta, nodeId: 'prior-output', url: '/generated/prior-output.png', createdAt: originalTime };
  jobs.startJob({ requestId: 'interrupted-current', kind: 'node', prompt: 'new input',
    meta: { sessionId: session.id, clientNodeId: 'image' } });
  sessions.saveGraph(session.id, { expectedVersion: 0, nodes: [{ id: 'image', x: 0, y: 0, data: {
    prompt: 'new input', imageUrl: prior.url, serverNodeId: 'prior-output', parentServerNodeId: null,
    status: 'error', recoveryRequestId: 'interrupted-current', referenceImages: [] } }], edges: [] });
  f.setNow(originalTime + config.inflight.ttlMs + 1);
  db.closeDb();
  const service = await freshJobs();
  service.purgeStaleJobs();
  const unknownRow = db.getDb().prepare('SELECT * FROM terminal_jobs WHERE request_id = ?').get('interrupted-current');
  return { session, service, unknownRow, prior, imagePath, originalBytes, originalSidecar, originalTime };
}

test('fresh UI after tracking TTL only queries; explicit node retry uses a new ID and retains original bytes and unknown receipt', async () => {
  await withJobTrackingUi(async (f: any) => {
    const { session, service, unknownRow, prior, imagePath, originalBytes, originalSidecar, originalTime } = await seedUnknownNode(f);
    const restartedUi = await loadJobTrackingUiRuntime();
    const store = restartedUi.useAppStore;
    restartedUi.useMpwStore.setState({ enabled: false });
    store.setState({ ...restartedUi.mapSessionToGraph(sessions.getSession(session.id)), uiMode: 'node',
      activeSessionId: session.id, activeSessionGraphVersion: 1, sessionLoading: false,
      provider: 'oauth', imageModel: 'gpt-6-luna', inFlight: [{ id: 'interrupted-current', kind: 'node',
        prompt: 'new input', startedAt: originalTime, sessionId: session.id, clientNodeId: 'image' }], activeGenerations: 1 });
    restartedUi.saveInFlight(store.getState().inFlight);
    f.route('GET', '/api/inflight', () => Response.json({ jobs: service.listJobs(), terminalJobs: service.listTerminalJobs() }));
    f.route('GET', '/api/history', () => Response.json({ items: [prior] }));
    // This node predates the ledger, so the ledger has no run for it; the history match applies.
    f.route('GET', '/api/runs', () => Response.json({ runs: [] }));
    await store.getState().reconcileInflight();
    await restartedUi.recoverGraphNodesFromHistory(store.getState, store.setState);
    assert.equal(store.getState().activeGenerations, 0);
    assert.equal(store.getState().graphNodes[0].data.recoveryRequestId, 'interrupted-current');
    assert.equal(store.getState().graphNodes[0].data.imageUrl, prior.url);
    assert.equal(store.getState().graphNodes[0].data.status, 'error', 'prior receipt cannot complete current unknown');
    assert.ok(store.getState().toastLog.some(entry => entry.message.includes('완료 여부') || entry.message.includes('unknown')));
    store.getState().startInFlightPolling();
    const poll = [...f.timers].find(([, timer]) => timer.kind === 'interval' && timer.delay === 1500);
    assert.ok(poll);
    await f.runTimer(poll[0]);
    await f.runTimer(poll[0]);
    assert.ok(f.requests.every(r => r.method === 'GET'), 'restart, expiry, and polling are observation only');
    restartedUi.stopInFlightPollingImpl();
    restartedUi.ensureConnected(); f.openStream();
    store.setState({ startInFlightPolling() {}, scheduleGraphSave() {} });
    f.route('POST', '/api/runs', () => Response.json({ error: 'Fixture explicit retry stopped', code: 'FAKE_STOP' }, { status: 400 }));
    await store.getState().runGenerateNodeInPlace('image');
    const attempts = f.requests.filter(r => r.method === 'POST');
    assert.equal(attempts.length, 1);
    const newId = attempts[0].body.requestId;
    assert.notEqual(newId, 'interrupted-current');
    assert.notEqual(newId, 'prior-completed');
    assert.equal(store.getState().graphNodes[0].data.recoveryRequestId, newId);
    assert.equal(store.getState().graphNodes[0].data.imageUrl, prior.url);
    assert.equal(store.getState().graphNodes[0].data.serverNodeId, 'prior-output');
    f.route('GET', '/api/history', () => Response.json({ items: [prior, { ...prior, requestId: 'interrupted-current',
      nodeId: 'late-old-request', url: '/generated/late-old-request.png' }] }));
    await restartedUi.recoverGraphNodesFromHistory(store.getState, store.setState);
    assert.equal(store.getState().graphNodes[0].data.recoveryRequestId, newId);
    assert.equal(store.getState().graphNodes[0].data.imageUrl, prior.url, 'late unknown receipt cannot finish the explicit new attempt');
    assert.deepEqual(await readFile(imagePath), originalBytes);
    assert.deepEqual(await readFile(`${imagePath}.json`), originalSidecar);
    assert.deepEqual(db.getDb().prepare('SELECT * FROM terminal_jobs WHERE request_id = ?').get('interrupted-current'), unknownRow);
    assert.ok(f.ledger.violations.length === 0);
    restartedUi.disconnect();
  });
});

test('fresh UI beyond tracking and terminal retention never restarts an absent unknown job', async () => {
  await withJobTrackingUi(async (f: any) => {
    const startedAt = 1_800_300_000_000;
    f.setNow(startedAt);
    jobs.startJob({ requestId: 'long-expired-unknown', kind: 'classic', prompt: 'original input' });
    f.setNow(startedAt + config.inflight.ttlMs + 1);
    jobs.purgeStaleJobs();
    f.setNow(startedAt + config.inflight.ttlMs + config.inflight.terminalTtlMs + 2);
    jobs.reapTerminalJobs(); db.closeDb();
    const service = await freshJobs();
    const store = f.runtime.useAppStore;
    store.setState({ uiMode: 'classic', activeSessionId: null, activeGenerations: 1, inFlight: [{
      id: 'long-expired-unknown', kind: 'classic', prompt: 'original input', startedAt }],
      graphNodes: [{ id: 'unresolved', type: 'imageNode', position: { x: 0, y: 0 }, data: {
        prompt: 'editable original', status: 'error', recoveryRequestId: 'long-expired-unknown', imageUrl: null, serverNodeId: null } }] });
    f.runtime.saveInFlight(store.getState().inFlight);
    f.route('GET', '/api/inflight', () => Response.json({ jobs: service.listJobs(), terminalJobs: service.listTerminalJobs() }));
    f.route('GET', '/api/history', () => Response.json({ items: [] }));
    await store.getState().reconcileInflight();
    store.getState().startInFlightPolling();
    const poll = [...f.timers].find(([, timer]) => timer.kind === 'interval');
    await f.runTimer(poll[0]); await f.runTimer(poll[0]);
    assert.equal(store.getState().activeGenerations, 0);
    assert.equal(store.getState().inFlight.length, 0);
    assert.equal(store.getState().graphNodes[0].data.recoveryRequestId, 'long-expired-unknown');
    assert.equal(store.getState().graphNodes[0].data.prompt, 'editable original');
    assert.equal(store.getState().graphNodes[0].data.status, 'error');
    assert.equal(store.getState().history.length, 0);
    assert.ok(f.requests.length > 0 && f.requests.every(r => r.method === 'GET'));
    assert.deepEqual(service.listJobs(), []);
  });
});
