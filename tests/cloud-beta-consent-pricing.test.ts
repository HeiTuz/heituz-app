import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startCloud } from '../cloud/main.ts';
import { falCloudPricing } from '../cloud/quotes.ts';
import { CloudError } from '../cloud/errors.ts';
import { googleOidcConfig } from '../cloud/oidc.ts';
import { buildDevelopmentPolicy } from '../lib/credits/developmentPolicy.ts';
import { BETA_CONSENT_VERSION } from '../shared/cloud/consent.ts';
import { ACCEPTED_CONSENT_VERSIONS } from '../shared/cloud/consentVersion.ts';
import { bucketSchema } from '../cloud/walletSchema.ts';

const input = (size = '1024x1024') => ({ kind: 'image' as const, modelId: 'seedream-5-5' as const, prompt: 'a harbour', size, quality: 'medium' as const, format: 'png' as const, images: [] });

test('the shipped beta policy prices the fixed model and refuses a size the table does not have', () => {
  const pricing = falCloudPricing(buildDevelopmentPolicy(JSON.parse(readFileSync('cloud/config/beta-pricing.json', 'utf8'))));
  const price = pricing.price(input());
  assert.equal(price.basis, 'exact');
  assert.ok(Number.isInteger(price.chargeCredits) && price.chargeCredits > 0);
  assert.throws(() => pricing.price(input('4096x4096')), /CREDIT_ESTIMATE_UNAVAILABLE/);
});

test('with consent required a quote waits for this account to accept this version, and the first acceptance stays', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-consent-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  let time = 1_000;
  const cloud = await startCloud({ IMGGEN2_CLOUD_DB_PATH: join(dir, 'cloud.sqlite'), IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'client', IMGGEN2_CLOUD_PORT: '0', IMGGEN2_CLOUD_REQUIRE_CONSENT: '1', IMGGEN2_CLOUD_PRICING_POLICY_PATH: 'cloud/config/beta-pricing.json' }, { now: () => time });
  t.after(() => cloud.close());
  const account = 'acct-1', token = 'token-1';
  cloud.auth.account = ((value: string) => { if (value !== token) throw new CloudError('CLOUD_SESSION_REQUIRED', 401); return account; }) as typeof cloud.auth.account;
  const address = cloud.server.address();
  assert.ok(address && typeof address !== 'string');
  const call = (path: string, body: unknown) => fetch(`http://127.0.0.1:${address.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const refused = await call('/v1/quotes', input());
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { code: 'CLOUD_CONSENT_REQUIRED' });
  assert.equal((await call('/v1/consents', { version: 'old' })).status, 400);
  assert.deepEqual(await (await call('/v1/consents', { version: BETA_CONSENT_VERSION })).json(), { accountId: account, version: BETA_CONSENT_VERSION, acceptedAt: 1_000 });
  time = 2_000;
  assert.equal((await (await call('/v1/consents', { version: BETA_CONSENT_VERSION })).json() as { acceptedAt: number }).acceptedAt, 1_000);
  assert.equal((await call('/v1/quotes', input())).status, 200);
});

test('behind the one proxy the host runs, the sign-in limit counts each client, not the proxy', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-proxy-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const cloud = await startCloud({ IMGGEN2_CLOUD_DB_PATH: join(dir, 'cloud.sqlite'), IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'client', IMGGEN2_CLOUD_PORT: '0', IMGGEN2_CLOUD_TRUST_PROXY: '1', IMGGEN2_CLOUD_AUTH_RATE_LIMIT: '1' });
  t.after(() => cloud.close());
  const address = cloud.server.address();
  assert.ok(address && typeof address !== 'string');
  const start = (client: string) => fetch(`http://127.0.0.1:${address.port}/v1/auth/start`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': client }, body: '{}' });
  assert.notEqual((await start('203.0.113.1')).status, 429);
  assert.notEqual((await start('203.0.113.2')).status, 429);
  assert.equal((await start('203.0.113.1')).status, 429);
});

test('the Google client secret stays optional and travels only in the server config', () => {
  assert.equal('clientSecret' in googleOidcConfig('id', 1000), false);
  assert.equal(googleOidcConfig('id', 1000, 'server-only').clientSecret, 'server-only');
});

async function consentFixture(t: test.TestContext, extra: Record<string, string>, time = { now: 1_000 }) {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-first-grant-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const cloud = await startCloud({ IMGGEN2_CLOUD_DB_PATH: join(dir, 'cloud.sqlite'), IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'client', IMGGEN2_CLOUD_PORT: '0', IMGGEN2_CLOUD_PRICING_POLICY_PATH: 'cloud/config/beta-pricing.json', ...extra }, { now: () => time.now });
  t.after(() => cloud.close());
  cloud.auth.account = (() => 'acct-1') as typeof cloud.auth.account;
  const address = cloud.server.address();
  assert.ok(address && typeof address !== 'string');
  const consent = (version: string = BETA_CONSENT_VERSION) => fetch(`http://127.0.0.1:${address.port}/v1/consents`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer x' }, body: JSON.stringify({ version }) });
  return { cloud, consent };
}

test('the first consent grants the configured beta credits once, expiring after the configured days', async t => {
  const { cloud, consent } = await consentFixture(t, { IMGGEN2_CLOUD_FIRST_GRANT_CREDITS: '100', IMGGEN2_CLOUD_FIRST_GRANT_DAYS: '30' });
  assert.equal((await consent()).status, 200);
  const balance = cloud.wallet.balance('acct-1');
  assert.equal(balance.available, 100);
  assert.equal(balance.nextExpiry, 1_000 + 30 * 86400_000);
  const [bucket] = cloud.store.list('bucket', bucketSchema);
  assert.equal(bucket?.operatorId, 'first-consent');
});

test('a repeated consent call grants nothing more', async t => {
  const { cloud, consent } = await consentFixture(t, { IMGGEN2_CLOUD_FIRST_GRANT_CREDITS: '100' });
  await consent();
  await consent();
  assert.equal(cloud.wallet.balance('acct-1').granted, 100);
});

test('the first grant is off unless credits are configured', async t => {
  const { cloud, consent } = await consentFixture(t, {});
  assert.equal((await consent()).status, 200);
  assert.equal(cloud.wallet.balance('acct-1').granted, 0);
});

test('an account that already had a consent record is not granted', async t => {
  const { cloud, consent } = await consentFixture(t, { IMGGEN2_CLOUD_FIRST_GRANT_CREDITS: '100' });
  cloud.store.put('consent', 'acct-1:earlier', { accountId: 'acct-1', version: 'earlier', acceptedAt: 1 });
  assert.equal((await consent()).status, 200);
  assert.equal(cloud.wallet.balance('acct-1').granted, 0);
});

const [OLD_VERSION] = ACCEPTED_CONSENT_VERSIONS;

test('an older app can still sign in with the old version, but credits and segments wait for the current version', async t => {
  assert.notEqual(OLD_VERSION, BETA_CONSENT_VERSION);
  const { cloud, consent } = await consentFixture(t, { IMGGEN2_CLOUD_REQUIRE_CONSENT: '1' });
  const address = cloud.server.address();
  assert.ok(address && typeof address !== 'string');
  const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${address.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer x' }, body: JSON.stringify(body) });
  assert.equal((await consent(OLD_VERSION)).status, 200);
  assert.equal((await consent('beta-20261119')).status, 200, 'the previous version stays accepted');
  for (const path of ['/v1/quotes', '/v1/jobs', '/v1/segments']) {
    const refused = await post(path, input());
    assert.equal(refused.status, 403, path);
    assert.deepEqual(await refused.json(), { code: 'CLOUD_CONSENT_REQUIRED' }, path);
  }
  assert.equal((await consent('beta-20000101')).status, 400, 'a version the server never offered');
  assert.equal((await consent()).status, 200);
  assert.equal((await post('/v1/quotes', input())).status, 200);
});

test('accepting the current version after the old one grants nothing a second time', async t => {
  const { cloud, consent } = await consentFixture(t, { IMGGEN2_CLOUD_FIRST_GRANT_CREDITS: '100' });
  await consent(OLD_VERSION);
  await consent();
  assert.equal(cloud.wallet.balance('acct-1').granted, 100);
  assert.equal(cloud.store.list('bucket', bucketSchema).length, 1);
});
