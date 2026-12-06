import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { createCloudStore } from '../cloud/store.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { createCloudApp } from '../cloud/app.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';

async function fixture(t: test.TestContext, issuer?: string) {
  let clock = 1_800_000_000_000;
  const db = new Database(':memory:'), idp = await fakeIdp(() => clock);
  const auth = createCloudAuth(createCloudStore(db), { ...idp.config, ...(issuer ? { issuer } : {}) }, () => clock);
  const cloud = await listenCloud(createCloudApp(auth));
  t.after(async () => { await cloud.close(); await idp.close(); db.close(); });
  return { db, idp, auth, cloud, advance(ms: number) { clock += ms; } };
}
async function flow(auth: ReturnType<typeof createCloudAuth>) {
  const verifier = 'a'.repeat(43);
  const started = auth.start({ redirectUri: 'http://127.0.0.1:4444/callback',
    codeChallenge: createHash('sha256').update(verifier).digest('base64url') });
  const response = await fetch(started.authorizationUrl, { redirect: 'manual' });
  const callback = new URL(response.headers.get('location')!);
  return { state: started.state, code: callback.searchParams.get('code')!, codeVerifier: verifier };
}
test('system browser PKCE issues separate revocable devices for one account; only hashes persist', async t => {
  const f = await fixture(t);
  const login = () => loginToCloud(f.cloud.base, async url => { assert.equal((await fetch(url)).status, 200); }, AbortSignal.timeout(5000));
  const first = await login(), second = await login();
  assert.equal(first.accountId, second.accountId);
  assert.notEqual(first.token, second.token);
  assert.equal(f.auth.account(first.token), first.accountId);
  const rows = JSON.stringify(f.db.prepare('SELECT * FROM cloud_records').all());
  assert.ok(!rows.includes(first.token) && !rows.includes('not-persisted'));
  f.auth.revoke(first.token);
  assert.throws(() => f.auth.account(first.token), /CLOUD_SESSION_REQUIRED/);
  assert.equal(f.auth.account(second.token), first.accountId);
  f.advance(3600_001);
  assert.throws(() => f.auth.account(second.token), /CLOUD_SESSION_REQUIRED/);
});
test('PKCE mismatch, unknown state and expired flows never exchange a token', async t => {
  const f = await fixture(t), input = await flow(f.auth);
  await assert.rejects(f.auth.finish({ ...input, codeVerifier: 'b'.repeat(43) }), /OIDC_FLOW_INVALID/);
  await assert.rejects(f.auth.finish({ ...input, state: 'b'.repeat(43) }), /OIDC_FLOW_INVALID/);
  f.advance(300_001);
  await assert.rejects(f.auth.finish(input), /OIDC_FLOW_INVALID/);
  assert.equal(f.idp.posts(), 0);
});
test('concurrent authorization-code replay exchanges at most once', async t => {
  const f = await fixture(t), input = await flow(f.auth);
  const results = await Promise.allSettled([f.auth.finish(input), f.auth.finish(input)]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(f.idp.posts(), 1);
});
for (const [field, value] of Object.entries({ iss: 'https://attacker.invalid', aud: 'another-client',
  nonce: 'wrong-nonce', exp: 1, iat: 1_900_000_000, azp: 'another-client' })) {
  test(`rejects signed ID token with invalid ${field}`, async t => {
    const f = await fixture(t);
    f.idp.tweaks[field] = value;
    await assert.rejects(f.auth.finish(await flow(f.auth)), /OIDC_CLAIMS_INVALID/);
    assert.deepEqual(f.db.prepare("SELECT count(*) AS n FROM cloud_records WHERE scope='device-session'").get(), { n: 0 });
  });
}
test('auth rejects non-loopback redirects and HTTP requests without device sessions', async t => {
  const f = await fixture(t);
  assert.throws(() => f.auth.start({ redirectUri: 'https://evil.invalid/callback', codeChallenge: 'a'.repeat(43) }), /OIDC_LOOPBACK_REQUIRED/);
  assert.equal((await fetch(`${f.cloud.base}/v1/session`)).status, 401);
  const response = await fetch(`${f.cloud.base}/v1/auth/start`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 400);
});
test('tampered RSA signature cannot issue a device session or replay its code', async t => {
  const f = await fixture(t), input = await flow(f.auth);
  f.idp.signing.corrupt = true;
  await assert.rejects(f.auth.finish(input), /OIDC_SIGNATURE_INVALID/);
  await assert.rejects(f.auth.finish(input), /OIDC_FLOW_INVALID/);
  assert.equal(f.idp.posts(), 1);
  assert.deepEqual(f.db.prepare("SELECT count(*) AS n FROM cloud_records WHERE scope='device-session'").get(), { n: 0 });
});
test('browser login refuses an insecure cloud origin before opening the browser', async () => {
  let opened = 0;
  await assert.rejects(loginToCloud('http://example.invalid', async () => { opened++; }, AbortSignal.timeout(1000)), /CLOUD_ORIGIN_INVALID/);
  assert.equal(opened, 0);
});
test('Google issuer spellings map to the same account while other issuers remain rejected', async t => {
  const f = await fixture(t, 'https://accounts.google.com');
  f.idp.tweaks.iss = 'https://accounts.google.com';
  const first = await f.auth.finish(await flow(f.auth));
  f.idp.tweaks.iss = 'accounts.google.com';
  const second = await f.auth.finish(await flow(f.auth));
  assert.equal(first.accountId, second.accountId);
  f.idp.tweaks.iss = 'https://accounts.google.com.attacker.invalid';
  await assert.rejects(f.auth.finish(await flow(f.auth)), /OIDC_CLAIMS_INVALID/);
});
test('JWKS cache reuses keys, refreshes a new kid and expires on the injected clock', async t => {
  const f = await fixture(t);
  await f.auth.finish(await flow(f.auth));
  await f.auth.finish(await flow(f.auth));
  assert.equal(f.idp.jwksGets(), 1);
  f.idp.signing.kid = 'rotated';
  await f.auth.finish(await flow(f.auth));
  assert.equal(f.idp.jwksGets(), 2);
  await f.auth.finish(await flow(f.auth));
  assert.equal(f.idp.jwksGets(), 2);
  f.advance(60_001);
  await f.auth.finish(await flow(f.auth));
  assert.equal(f.idp.jwksGets(), 3);
});
