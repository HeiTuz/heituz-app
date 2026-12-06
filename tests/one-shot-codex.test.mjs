import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';

test('isolated one-shot uses fake MPW/native transport, persists final-only image and queries history; failures never replay', async () => {
  process.env.IMGGEN2_OFFLINE_PREVIEW = '1';
  process.env.IMGGEN2_CONFIG_DIR = resolve('.offline-preview-data');
  const dataRoot = await fsp.mkdtemp(join(tmpdir(), 'imggen2-one-shot-fake-'));
  const savedRead = fs.readFileSync, savedAsyncRead = fs.promises.readFile, savedFetch = globalThis.fetch;
  let blockedReads = 0, refreshes = 0, gets = 0, calls = [], mpwCalls = 0;
  fs.readFileSync = function(path, ...args) {
    if (/(?:\.codex|\.imggen2|\.progrok|auth\.json|credentials\.json|config\.json)/.test(String(path).replace(process.cwd(), ""))) {
      blockedReads++; throw new Error('Credential/config read prohibited');
    }
    return savedRead.call(this, path, ...args);
  };
  fs.promises.readFile = async function(path, ...args) {
    if (/(?:\.codex|\.imggen2|\.progrok|auth\.json|credentials\.json|config\.json)/.test(String(path).replace(process.cwd(), "")) && !String(path).startsWith(dataRoot + '/')) {
      blockedReads++; throw new Error('Credential/config read prohibited');
    }
    return savedAsyncRead.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  let closeDb, setStore;
  try {
    const { config } = await import('../config.js');
    config.storage.dbPath = join(dataRoot, 'state.sqlite');
    const db = await import('../lib/db.js'); closeDb = db.closeDb;
    const client = await import('../lib/codexBackend/client.js'); setStore = client.setCodexSessionStoreForTests;
    setStore({ async get(options) { gets++; assert.equal(options.allowRefresh, false); return { accessToken: 'synthetic', accountId: 'fixture', isFedRamp: false }; },
      async refresh() { refreshes++; throw new Error('No refresh'); } });
    const { configureLogger } = await import('../lib/logger.js'); configureLogger({ level: 'silent' });
    const { MpwService } = await import('../lib/mpw/service.js');
    const { runOneShotCodex } = await import('../lib/mpw/dev/one-shot.js');
    const png = (await sharp({ create: { width: 8, height: 8, channels: 3, background: '#2168b0' } }).png().toBuffer()).toString('base64');
    let response = () => new Response(JSON.stringify({ data: [{ b64_json: png }] }), { headers: { 'content-type': 'application/json' } });
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), 'https://chatgpt.com/backend-api/codex/images/generations');
      assert.equal(init.method, 'POST'); calls.push({ ...JSON.parse(init.body), redirect: init.redirect }); return response();
    };
    const mpwService = new MpwService({ codex: { async enhance({ input }) { mpwCalls++; assert.equal(input, 'Synthetic blue mug request'); return { finalPrompt: 'Synthetic final blue mug', internalInstructions: 'DO NOT PERSIST' }; } } });
    const options = { dataRoot, requestId: 'success', input: 'Synthetic blue mug request', mpwModel: 'fake-mpw-model', imageModel: 'gpt-6-luna', mpwService,
      imageTransport: init => globalThis.fetch('https://chatgpt.com/backend-api/codex/images/generations', init) };
    const freshState = name => { closeDb(); config.storage.dbPath = join(dataRoot, `state-${name}.sqlite`); };
    const fixture = { dataRoot, options, freshState, runOneShotCodex, MpwService, client, setStore, calls,
      metrics: () => ({ mpwCalls, refreshes, gets, blockedReads }), setResponse: next => { response = next; }, noteRefresh: () => { refreshes++; } };
    await verifySuccess(fixture); await verifyFailures(fixture); await verifySessions(fixture);
  } finally {
    closeDb?.(); setStore?.(null); globalThis.fetch = savedFetch; fs.readFileSync = savedRead; fs.promises.readFile = savedAsyncRead; syncBuiltinESMExports();
    await fsp.rm(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

async function verifySuccess({ dataRoot, options, runOneShotCodex, calls, metrics }) {
    const result = await runOneShotCodex(options);
    assert.equal(metrics().mpwCalls, 1); assert.equal(calls.length, 1); assert.equal(calls[0].n, 1); assert.equal(calls[0].prompt, 'Synthetic final blue mug');
    const meta = JSON.parse(await fsp.readFile(join(dataRoot, 'generated', result.filename + '.json'), 'utf8'));
    assert.equal(meta.prompt, 'Synthetic final blue mug'); assert.ok(!JSON.stringify(meta).includes('DO NOT PERSIST'));
    const { registerHistoryRoutes } = await import('../routes/history.js');
    const { requireRuntimeContext } = await import('../lib/runtimeContext.js');
    let historyHandler, history;
    registerHistoryRoutes({ get(_path, handler) { historyHandler = handler; }, post() {}, delete() {} }, requireRuntimeContext({ config: { storage: { generatedDir: join(dataRoot, 'generated') } } }));
    await historyHandler({ query: { requestId: 'success' }, headers: {} }, { json(value) { history = value; }, status() { throw new Error('History failed'); } });
    assert.equal(history.items.length, 1); assert.equal(history.items[0].filename, result.filename);
    await assert.rejects(runOneShotCodex(options), { code: 'EEXIST' });
    assert.equal(metrics().mpwCalls, 1); assert.equal(calls.length, 1);
}

async function verifyFailures({ dataRoot, options, runOneShotCodex, MpwService, calls, metrics, setResponse, freshState }) {
    const { resetLaneCooldownForTests } = await import('../lib/laneCooldown.js');
    for (const status of [401, 429, 500, 200]) {
      // Each failure case starts from a clean engine state: a 429 holds the account's lane (lib/laneCooldown.ts) and an
      // unknown outcome (500, empty 200) stops any further call for the same node until the user decides (RUN_STEP_UNCERTAIN).
      resetLaneCooldownForTests(); freshState(`failure-${status}`);
      setResponse( () => new Response(JSON.stringify(status === 200 ? { data: [] } : { error: { message: 'Synthetic failure' } }), { status, headers: { 'content-type': 'application/json' } }));
      const before = calls.length;
      await assert.rejects(runOneShotCodex({ ...options, requestId: `failure-${status}` }));
      assert.equal(calls.length, before + 1); assert.equal(metrics().refreshes, 0);
      assert.equal(JSON.parse(await fsp.readFile(join(dataRoot, `failure-${status}.json`), 'utf8')).status, 'unknown');
      await assert.rejects(runOneShotCodex({ ...options, requestId: `failure-${status}` }), { code: 'EEXIST' });
      assert.equal(calls.length, before + 1);
    }
    const before = calls.length;
    const failedMpw = new MpwService({ codex: { async enhance() { throw new Error('Synthetic MPW failure'); } } });
    await assert.rejects(runOneShotCodex({ ...options, requestId: 'mpw-failed', mpwService: failedMpw }));
    assert.equal(calls.length, before); assert.equal(metrics().gets, 0);
}

async function verifySessions({ dataRoot, client, setStore, calls, metrics, setResponse, noteRefresh }) {
    const before = calls.length;
    const { oauthFetch } = await import('../lib/codexBackend/index.js');
    const exhausted = { oauthTransport: 'native', singleCodexAttempt: { remaining: 0 } };
    assert.throws(() => oauthFetch(exhausted, '/v1/images/generations', { method: 'POST' }));
    assert.throws(() => oauthFetch({ oauthTransport: 'proxy', singleCodexAttempt: { remaining: 1 } }, '/v1/images/generations', { method: 'POST' }));
    const { createCodexSessionStore } = await import('../lib/codexBackend/session.js');
    const expiredRoot = join(dataRoot, 'synthetic-expired'); await fsp.mkdir(expiredRoot);
    const token = `e30.${Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url')}.synthetic`;
    const authPath = join(expiredRoot, 'chatgpt-auth.json');
    const original = JSON.stringify({ tokens: { access_token: token, account_id: 'fixture', refresh_token: 'synthetic-refresh' } });
    await fsp.writeFile(authPath, original);
    setStore(createCodexSessionStore({ configDir: expiredRoot, refresher: async () => { noteRefresh(); throw new Error('No refresh'); } }));
    await assert.rejects(client.codexUpstream('/images/generations', { method: 'POST', body: '{}' }, true));
    assert.equal(calls.length, before); assert.equal(metrics().refreshes, 0); assert.equal(await fsp.readFile(authPath, 'utf8'), original);
    // The opt-in restriction must not remove the ordinary application's recovery.
    setStore({ async get(options) { assert.equal(options, undefined); return { accessToken: 'synthetic-old', accountId: 'fixture', isFedRamp: false }; },
      async refresh() { noteRefresh(); return { accessToken: 'synthetic-new', accountId: 'fixture', isFedRamp: false }; } });
    let normalAttempts = 0;
    setResponse(() => new Response('{}', { status: ++normalAttempts === 1 ? 401 : 200 }));
    await client.codexUpstream('/images/generations', { method: 'POST', body: '{}' });
    assert.equal(normalAttempts, 2); assert.equal(metrics().refreshes, 1);
    assert.equal(metrics().blockedReads, 0);
}
