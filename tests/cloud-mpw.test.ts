import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { CloudMpw, MpwPreflightRefusal, type MpwTextPort } from '../cloud/mpw.ts';
import { PINNED_MPW } from '../lib/mpw/pinned.ts';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { mountCloudMpw } from '../cloud/mpwRoutes.ts';
import { CloudClient } from '../lib/cloud/client.ts';
import { cloudMpwPort } from '../lib/cloud/mpwPort.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';

const input = { input: 'private original request', references: [], version: PINNED_MPW.version, manifestSha256: PINNED_MPW.manifestSha256 };
const price = { version: 'fixture-text-v1', modelId: 'fixture-text', inputTokenMicros: 1, outputTokenMicros: 4,
  usdMicrosPerCredit: 100, referenceMaxTokens: 2048, maxOutputTokens: 1024 };
const output = { content: JSON.stringify({ status: 'ready', finalPrompt: 'A detailed image prompt with adjusted composition.' }), inputTokens: 100, outputTokens: 50 };
function fixture(t: test.TestContext, port: MpwTextPort, checkpoint?: (point: 'text-kept') => void) {
  const directory = mkdtempSync(join(tmpdir(), 'cloud-mpw-recovery-'));
  const db = new Database(':memory:'), store = createCloudStore(db);
  const wallet = createWallet(store, { compensationTtlMs: 1000, now: () => 100 });
  wallet.grantBeta('account', 10000, 10000, 'beta', 'op');
  const mpw = new CloudMpw(store, wallet, port, price, { directory, now: () => 100, ...(checkpoint ? { checkpoint } : {}) });
  t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true, maxRetries: 3 }); });
  return { db, store, wallet, mpw, directory };
}
async function request(mpw: CloudMpw, attempt = 'text') {
  const { quote } = await mpw.quote('account', input);
  return { clientAttemptId: attempt, quoteId: quote.quoteId, input };
}
test('same pinned MPW executes once, actual text cost settles and unused upper bound returns', async t => {
  let calls = 0, received: unknown;
  const f = fixture(t, { invoke: async value => { calls++; received = value; return output; } });
  const req = await request(f.mpw);
  await f.mpw.execute('account', req); await f.mpw.execute('account', req);
  assert.equal(calls, 1); assert.equal(f.wallet.balance('account').spent, 3);
  assert.equal(f.wallet.balance('account').held, 0);
  assert.equal(f.mpw.byAttempt('account', 'text').finalPrompt, 'A detailed image prompt with adjusted composition.');
  assert.deepEqual(Object.keys(received!).sort(), ['content', 'inputTokenLimit', 'maxOutputTokens', 'modelId', 'references', 'signal', 'systemPrompt']);
  const stored = JSON.stringify(f.db.prepare('SELECT * FROM cloud_records').all());
  assert.ok(!stored.includes('private original request'));
  assert.ok(!stored.includes('MPW asset license'));
});
test('version mismatch and unexpected credential fields stop before quote, reserve or text call', async t => {
  let calls = 0;
  const f = fixture(t, { invoke: async () => { calls++; return output; } });
  await assert.rejects(f.mpw.quote('account', { ...input, version: 'other' }), /VERSION_MISMATCH/);
  await assert.rejects(f.mpw.quote('account', { ...input, manifestSha256: 'wrong' }), /VERSION_MISMATCH/);
  const req = await request(f.mpw);
  await assert.rejects(f.mpw.execute('account', { ...req, accessToken: 'must-not-cross-boundary' }));
  assert.equal(calls, 0); assert.equal(f.wallet.balance('account').held, 0);
});
for (const content of ['not json', '{"status":"needs-input"}', JSON.stringify({ status: 'ready', finalPrompt: input.input })]) {
  test(`paid invalid text is not success and never silently falls back (${content.slice(0, 20)})`, async t => {
    let calls = 0;
    const f = fixture(t, { invoke: async () => { calls++; return { ...output, content }; } });
    const result = await f.mpw.execute('account', await request(f.mpw));
    assert.equal(result.state, 'failed'); assert.equal(result.settlement, 'committed');
    assert.equal(result.finalPrompt, null); assert.equal(f.wallet.balance('account').spent, 3); assert.equal(calls, 1);
  });
}
test('lost text response stays held across recovery and repeat execution', async t => {
  let calls = 0;
  const f = fixture(t, { invoke: async () => { calls++; throw Error('connection lost'); } });
  const req = await request(f.mpw), result = await f.mpw.execute('account', req);
  await f.mpw.recoverAll(); await f.mpw.execute('account', req);
  assert.equal(result.state, 'unknown'); assert.equal(calls, 1);
  assert.ok(f.wallet.balance('account').held > 0); assert.equal(f.wallet.balance('account').spent, 0);
});
test('proven pre-processing refusal releases instead of holding or retrying', async t => {
  let calls = 0;
  const f = fixture(t, { invoke: async () => { calls++; throw new MpwPreflightRefusal('input rejected before processing'); } });
  const req = await request(f.mpw), result = await f.mpw.execute('account', req);
  await f.mpw.execute('account', req);
  assert.equal(result.settlement, 'released'); assert.equal(f.wallet.balance('account').available, 10000); assert.equal(calls, 1);
});
test('durable text recovers without another call and pins the original cost policy', async t => {
  let calls = 0;
  const f = fixture(t, { invoke: async () => { calls++; return output; } }, () => { throw Error('crash after text'); });
  const req = await request(f.mpw);
  await assert.rejects(f.mpw.execute('account', req), /crash after text/);
  const restarted = new CloudMpw(f.store, f.wallet, { invoke: async () => { throw Error('MUST_NOT_CALL'); } },
    { ...price, inputTokenMicros: 9999 }, { directory: f.directory, now: () => 100 });
  await restarted.recoverAll();
  assert.equal(restarted.byAttempt('account', 'text').state, 'succeeded');
  assert.equal(f.wallet.balance('account').spent, 3); assert.equal(calls, 1);
});
test('late text after client recovery is preserved while simultaneous same-attempt calls do not reissue', { timeout: 5000 }, async t => {
  const events = new EventEmitter();
  let calls = 0;
  const f = fixture(t, { invoke: async () => {
    calls++; const release = once(events, 'release'); events.emit('entered'); await release; return output;
  } });
  const req = await request(f.mpw), entered = once(events, 'entered');
  const running = f.mpw.execute('account', req); await entered;
  await f.mpw.recoverAll();
  await f.mpw.execute('account', req);
  events.emit('release'); await running;
  assert.equal(calls, 1); assert.equal(f.mpw.byAttempt('account', 'text').state, 'succeeded');
});
test('HTTP MPW adapter needs explicit quote and attempt, exposes final text only', async t => {
  const f = fixture(t, { invoke: async () => output }), idp = await fakeIdp(Date.now);
  const auth = createCloudAuth(f.store, idp.config);
  const server = await listenCloud(createCloudApp(auth, app => mountCloudMpw(app, auth, f.mpw)));
  t.after(async () => { await server.close(); await idp.close(); });
  const session = await loginToCloud(server.base, async url => { await fetch(url); }, AbortSignal.timeout(5000));
  f.wallet.grantBeta(session.accountId, 10000, 10000, 'beta', 'op');
  const client = new CloudClient(server.base, () => session.token), port = cloudMpwPort(client);
  const { quote } = await port.quote('private original request');
  const result = await port.execute('approved-attempt', quote.quoteId, 'private original request');
  assert.equal(result.state, 'succeeded'); assert.equal(result.chargedCredits, 3);
  assert.deepEqual(await port.byAttempt('approved-attempt'), result);
  assert.ok(!JSON.stringify(result).includes('systemPrompt'));
});
test('receipt DB failure preserves paid text in recovery and restart never invokes again', async t => {
  let calls = 0;
  const f = fixture(t, { invoke: async () => { calls++; return output; } });
  const req = await request(f.mpw);
  f.db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON cloud_records WHEN NEW.scope='mpw-receipt' BEGIN SELECT RAISE(ABORT,'receipt failure'); END");
  await assert.rejects(f.mpw.execute('account', req), /receipt failure/);
  assert.ok(f.wallet.balance('account').held > 0);
  f.db.exec('DROP TRIGGER fail_receipt');
  const restarted = new CloudMpw(f.store, f.wallet, { invoke: async () => { throw Error('MUST_NOT_CALL'); } },
    price, { directory: f.directory, now: () => 100 });
  await restarted.recoverAll();
  assert.equal(restarted.byAttempt('account', req.clientAttemptId).state, 'succeeded');
  assert.equal(f.wallet.balance('account').spent, 3);
  assert.equal(calls, 1);
});
