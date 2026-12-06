// Explicit, approved developer verification through unchanged product routes.
// No dotenv, CLI generation, API keys, special retry flags, or original data writes.
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const [approval, requestId] = process.argv.slice(2);
if (approval !== '--execute-approved' || !/^blue-mug-native-http-[a-z0-9-]+$/.test(requestId ?? '')) {
  throw new Error('Requires --execute-approved and a fresh blue-mug-native-http request ID');
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = join(root, 'output', 'native-http-live', requestId);
const allowedEnv = new Set(['HOME', 'PATH', 'TMPDIR', 'LANG', 'TZ']);
for (const key of Object.keys(process.env)) if (!allowedEnv.has(key)) delete process.env[key];
process.env.IMGGEN2_CONFIG_DIR = join(dataRoot, 'profile');
await mkdir(dataRoot, { recursive: true });
const receiptPath = join(dataRoot, 'receipt.json');
const receipt = { requestId, status: 'unknown', phase: 'preflight', mpwRouteCalls: 0,
  imageRouteCalls: 0, upstream: [], automaticAppResubmissions: 0 };
await writeFile(receiptPath, JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 });
let writes = Promise.resolve();
function persist() {
  const snapshot = JSON.stringify(receipt, null, 2);
  writes = writes.then(() => writeFile(receiptPath, snapshot, { mode: 0o600 }));
  return writes;
}
const { configureLogger } = await import('../lib/logger.js');
configureLogger({ level: 'silent' });
const { createCodexSessionStore } = await import('../lib/codexBackend/session.js');
const { setCodexSessionStoreForTests } = await import('../lib/codexBackend/client.js');
const store = createCodexSessionStore({ configDir: (process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "HeiTuz") : join(homedir(), ".heituz")) });
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return realFetch(input, init);
  const event = { phase: receipt.phase, host: url.hostname, path: url.pathname,
    method: init?.method ?? 'GET', status: null };
  receipt.upstream.push(event);
  await persist();
  try {
    const response = await realFetch(input, init);
    event.status = response.status;
    await persist();
    return response;
  } catch (error) {
    event.networkError = error.cause?.code ?? error.code ?? 'FETCH_FAILED';
    await persist();
    throw error;
  }
};
let server;
let base;
let closeDb;
async function json(path, body) {
  const response = await realFetch(`${base}${path}`, body ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  } : undefined);
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error('Product route failed'), {
    code: typeof result.error === 'object' ? result.error.code : result.code,
    status: response.status,
  });
  return result;
}
async function startRoutes() {
  const { default: express } = await import('express');
  const { requireRuntimeContext } = await import('../lib/runtimeContext.js');
  ({ closeDb } = await import('../lib/db.js'));
  const ctx = requireRuntimeContext({ rootDir: root, oauthTransport: 'native', oauthReadyState: 'ready' });
  const app = express();
  app.use(express.json());
  const { registerMpwRoutes } = await import('../routes/mpw.js');
  const { registerNodeRoutes } = await import('../routes/nodes.js');
  const { registerHistoryRoutes } = await import('../routes/history.js');
  const { registerHealthRoutes } = await import('../routes/health.js');
  registerMpwRoutes(app, ctx);
  registerNodeRoutes(app, ctx);
  registerHistoryRoutes(app, ctx);
  registerHealthRoutes(app, ctx);
  await new Promise((resolveReady, reject) => {
    server = app.listen(0, '127.0.0.1', resolveReady);
    server.on('error', reject);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  return ctx;
}
async function verifySaved(ctx, image, finalPrompt) {
  const meta = (await json(`/api/node/${image.nodeId}`)).meta;
  assert.equal(meta.prompt, finalPrompt);
  assert.equal(meta.userPrompt, finalPrompt);
  assert.equal(meta.requestId, requestId);
  const filename = join(ctx.config.storage.generatedDir, image.filename);
  const pixels = await readFile(filename);
  const { default: sharp } = await import('sharp');
  const dimensions = await sharp(pixels).metadata();
  const history = await json(`/api/history?requestId=${requestId}`);
  assert.equal(history.items.length, 1);
  assert.equal(history.items[0].prompt, finalPrompt);
  closeDb();
  const second = await json(`/api/history?requestId=${requestId}`);
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].prompt, finalPrompt);
  receipt.saved = { filename, nodeId: image.nodeId, width: dimensions.width,
    height: dimensions.height, bytes: pixels.length, sha256: createHash('sha256').update(pixels).digest('hex'),
    finalPromptMetadataMatches: true, historyCount: second.items.length, databaseReopened: true };
}
try {
  await store.get({ allowRefresh: false });
  receipt.authPreflight = 'existing-session-usable-without-refresh';
  setCodexSessionStoreForTests(store);
  const ctx = await startRoutes();
  const before = await json('/api/inflight?includeTerminal=1');
  assert.equal(before.jobs.length, 0);
  receipt.activeJobsBefore = 0;
  receipt.phase = 'mpw';
  receipt.mpwRouteCalls++;
  await persist();
  const { finalPrompt } = await json('/api/mpw/prepare', {
    input: '흰 배경 위의 파란 세라믹 머그컵을 사실적인 제품 사진으로 생성해 주세요. 이미지 한 장.',
    engine: 'codex', model: 'gpt-6-luna',
  });
  assert.equal(typeof finalPrompt, 'string');
  receipt.finalPromptProduced = true;
  await writeFile(join(dataRoot, 'final-prompt.txt'), finalPrompt, { flag: 'wx' });
  receipt.phase = 'image';
  receipt.imageRouteCalls++;
  await persist();
  const image = await json('/api/node/generate', { requestId, prompt: finalPrompt,
    provider: 'oauth', model: 'gpt-6-luna', mode: 'direct', quality: 'medium',
    size: '1024x1024', format: 'png', moderation: 'low', searchMode: 'off',
    webSearchEnabled: false, references: [], parentNodeId: null, async: false });
  receipt.phase = 'persistence-verification';
  await verifySaved(ctx, image, finalPrompt);
  receipt.status = 'succeeded';
  receipt.phase = 'complete';
} catch (error) {
  receipt.status = receipt.upstream.some(event => event.method === 'POST') ? 'unknown' : 'stopped';
  receipt.error = { code: error.code ?? 'VERIFICATION_FAILED', status: error.status ?? null };
  if (base) {
    const state = await json('/api/inflight?includeTerminal=1').catch(() => null);
    const history = await json(`/api/history?requestId=${requestId}`).catch(() => null);
    receipt.reconciliation = { active: state?.jobs?.filter(job => job.requestId === requestId).length ?? null,
      terminal: state?.terminalJobs?.filter(job => job.requestId === requestId).map(job => ({ status: job.status, errorCode: job.errorCode })) ?? [],
      historyCount: history?.items?.length ?? null };
  }
  process.exitCode = 2;
} finally {
  await persist();
  closeDb?.();
  if (server) await new Promise(done => server.close(done));
  console.log(JSON.stringify(receipt, null, 2));
}
