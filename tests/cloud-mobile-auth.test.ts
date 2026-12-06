import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { assembleCloud } from '../cloud/main.ts';
import {
  APPLE_ISSUER,
  APPLE_JWKS_URL,
  appleOidcConfig,
  createAppleIdTokenVerifier,
  createIdTokenVerifier,
  googleOidcConfig,
  verifyNativeIdToken,
} from '../cloud/oidc.ts';
import { createCloudStore } from '../cloud/store.ts';
import { BETA_CONSENT_VERSION, consentRecordSchema } from '../shared/cloud/consent.ts';
import { listenCloud } from './_cloudFixtures.ts';
import { cloudJobsFixture } from './_cloudJobsFixture.ts';
import Database from 'better-sqlite3';

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const DAY_MS = 86_400_000;
const kstMs = (iso: string) => Date.parse(iso);

function makeJwtSigner(kid: string) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  const signToken = (claims: Record<string, unknown>, corrupt = false) => {
    const content = [{ alg: 'RS256', kid }, claims]
      .map(v => Buffer.from(JSON.stringify(v)).toString('base64url'))
      .join('.');
    const sig = sign('RSA-SHA256', Buffer.from(content), privateKey);
    if (corrupt) sig[0] = (sig[0] ?? 0) ^ 1;
    return `${content}.${sig.toString('base64url')}`;
  };
  return { jwk, signToken };
}

function makeJwksFetch(routes: Record<string, readonly Record<string, unknown>[]>) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    const keys = routes[url];
    if (!keys) return new Response(JSON.stringify({ error: 'unexpected url' }), { status: 404 });
    return new Response(JSON.stringify({ keys }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

async function mobileCloudFixture(t: test.TestContext, extraEnv: Record<string, string> = {}) {
  let clock = kstMs('2026-11-29T10:00:00+09:00');
  const googleSigner = makeJwtSigner('g-kid-1');
  const appleSigner = makeJwtSigner('a-kid-1');
  const { fetchImpl, calls } = makeJwksFetch({
    [GOOGLE_JWKS_URL]: [googleSigner.jwk],
    [APPLE_JWKS_URL]: [appleSigner.jwk],
  });
  const jobsFx = await cloudJobsFixture(t);
  const cloud = assembleCloud({
    IMGGEN2_CLOUD_DB_PATH: ':memory:',
    IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'desktop-google-id',
    IMGGEN2_CLOUD_GOOGLE_CLIENT_IDS: 'ios-google-id, android-google-id',
    IMGGEN2_CLOUD_APPLE_CLIENT_IDS: 'com.heituz.app, com.heituz.web',
    IMGGEN2_CLOUD_REDIRECT_ALLOWLIST: 'heituz://auth/callback',
    IMGGEN2_CLOUD_AUTH_RATE_LIMIT: '20',
    ...extraEnv,
  }, { falPort: jobsFx.port, pricing: jobsFx.pricing, now: () => clock, oidcFetch: fetchImpl });
  const server = await listenCloud(cloud.app);
  t.after(async () => { await server.close(); cloud.db.close(); });
  const call = (path: string, method = 'GET', body?: unknown, token?: string) => fetch(`${server.base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    cloud, server, googleSigner, appleSigner, jwksCalls: calls, call,
    async login(provider: 'apple' | 'google', platform: 'ios' | 'android', claims: Record<string, unknown>) {
      const start = await call('/v1/auth/native/challenge', 'POST', { provider, platform });
      assert.equal(start.status, 200);
      const { nonce, providerNonce } = await start.json();
      assert.equal(providerNonce, provider === 'apple' ? createHash('sha256').update(nonce).digest('hex') : nonce);
      const idToken = (provider === 'apple' ? appleSigner : googleSigner).signToken({ ...claims, nonce: providerNonce });
      return call('/v1/auth/native', 'POST', { provider, platform, idToken, nonce });
    },
    now: () => clock,
    advance(ms: number) { clock += ms; },
  };
}

test('Google multi-aud RS256 JWKS verification accepts desktop, iOS, and Android client IDs and rejects unknown aud/azp', async () => {
  const nowMs = 1_800_000_000_000;
  const signer = makeJwtSigner('g-multi-1');
  const { fetchImpl, calls } = makeJwksFetch({ [GOOGLE_JWKS_URL]: [signer.jwk] });
  const config = googleOidcConfig('desktop-id', DAY_MS, undefined, {
    allowedAudiences: ['ios-id', 'android-id'],
    fetchImpl,
  });
  const verify = createIdTokenVerifier(config, () => nowMs);
  for (const [aud, azp] of [
    ['desktop-id', undefined],
    ['ios-id', 'ios-id'],
    ['android-id', 'android-id'],
    ['desktop-id', 'android-id'],
  ] as const) {
    const token = signer.signToken({
      iss: 'https://accounts.google.com', sub: 'g-sub-1', aud,
      ...(azp ? { azp } : {}), iat: nowMs / 1000, exp: nowMs / 1000 + 300, nonce: 'n1',
    });
    assert.equal(await verify(token, 'n1'), 'g-sub-1');
  }
  const unknownAud = signer.signToken({
    iss: 'https://accounts.google.com', sub: 'g-sub-1', aud: 'unknown-client',
    iat: nowMs / 1000, exp: nowMs / 1000 + 300, nonce: 'n1',
  });
  await assert.rejects(verify(unknownAud, 'n1'), /OIDC_CLAIMS_INVALID/);
  const unknownAzp = signer.signToken({
    iss: 'https://accounts.google.com', sub: 'g-sub-1', aud: 'desktop-id', azp: 'attacker-azp',
    iat: nowMs / 1000, exp: nowMs / 1000 + 300, nonce: 'n1',
  });
  await assert.rejects(verify(unknownAzp, 'n1'), /OIDC_CLAIMS_INVALID/);
  assert.deepEqual(calls, [GOOGLE_JWKS_URL]);
});

test('Apple Sign-In RS256 JWKS verification enforces iss, aud, exp, nonce, and signature offline', async () => {
  let nowMs = 1_800_000_000_000;
  const signer = makeJwtSigner('apple-k1');
  const { fetchImpl, calls } = makeJwksFetch({ [APPLE_JWKS_URL]: [signer.jwk] });
  const config = appleOidcConfig(['com.heituz.app', 'com.heituz.service'], 30 * DAY_MS, { fetchImpl });
  const verifyApple = createAppleIdTokenVerifier(config, () => nowMs);
  const validToken = signer.signToken({
    iss: APPLE_ISSUER, sub: '001234.apple.sub', aud: 'com.heituz.app',
    email: 'user@privaterelay.appleid.com', iat: nowMs / 1000, exp: nowMs / 1000 + 300, nonce: 'apple-nonce',
  });
  const verified = await verifyApple(validToken, 'apple-nonce');
  assert.equal(verified.sub, '001234.apple.sub');
  assert.equal(verified.email, 'user@privaterelay.appleid.com');
  const serviceToken = signer.signToken({
    iss: APPLE_ISSUER, sub: '001234.apple.sub', aud: 'com.heituz.service',
    iat: nowMs / 1000, exp: nowMs / 1000 + 300,
  });
  const nativeVerified = await verifyNativeIdToken({ provider: 'apple', idToken: serviceToken }, config, () => nowMs);
  assert.equal(nativeVerified.sub, '001234.apple.sub');
  for (const override of [
    { iss: 'https://accounts.google.com' },
    { aud: 'com.attacker.app' },
    { exp: nowMs / 1000 - 1 },
    { nonce: 'wrong-nonce' },
  ]) {
    const bad = signer.signToken({
      iss: APPLE_ISSUER, sub: '001234.apple.sub', aud: 'com.heituz.app',
      iat: nowMs / 1000 - 10, exp: nowMs / 1000 + 300, nonce: 'apple-nonce', ...override,
    });
    await assert.rejects(verifyApple(bad, 'apple-nonce'), /OIDC_CLAIMS_INVALID/);
  }
  const missingNonce = signer.signToken({
    iss: APPLE_ISSUER, sub: '001234.apple.sub', aud: 'com.heituz.app',
    iat: nowMs / 1000, exp: nowMs / 1000 + 300,
  });
  await assert.rejects(verifyApple(missingNonce, 'expected-nonce'), /OIDC_CLAIMS_INVALID/);
  const tampered = signer.signToken({
    iss: APPLE_ISSUER, sub: '001234.apple.sub', aud: 'com.heituz.app',
    iat: nowMs / 1000, exp: nowMs / 1000 + 300, nonce: 'apple-nonce',
  }, true);
  await assert.rejects(verifyApple(tampered, 'apple-nonce'), /OIDC_SIGNATURE_INVALID/);
  assert.equal(calls.every(url => url === APPLE_JWKS_URL), true);
  nowMs += 1000;
});

test('POST /v1/auth/native signs in Google & Apple mobile users with 30d TTL, platform, and tombstone protection', async t => {
  const f = await mobileCloudFixture(t);
  const expSec = f.now() / 1000 + 300;
  const gRes = await f.login('google', 'android', { iss: 'https://accounts.google.com', sub: 'g-mobile-1', aud: 'android-google-id',
    email: 'android@example.com', iat: f.now() / 1000, exp: expSec });
  assert.equal(gRes.status, 200);
  const gBody = await gRes.json();
  assert.equal(typeof gBody.token, 'string');
  assert.equal(gBody.expiresAt, f.now() + 30 * DAY_MS);
  assert.deepEqual(gBody.session, { accountId: gBody.session.accountId, email: 'android@example.com', platform: 'android' });
  assert.deepEqual(await (await f.call('/v1/session', 'GET', undefined, gBody.token)).json(), {
    accountId: gBody.session.accountId, platform: 'android',
  });

  const appleClaims = { iss: APPLE_ISSUER, sub: 'apple-mobile-1', aud: 'com.heituz.app',
    email: 'ios@example.com', iat: f.now() / 1000, exp: expSec };
  const aRes = await f.login('apple', 'ios', appleClaims);
  assert.equal(aRes.status, 200);
  const aBody = await aRes.json();
  assert.notEqual(aBody.session.accountId, gBody.session.accountId);
  assert.equal(aBody.expiresAt, f.now() + 30 * DAY_MS);
  assert.deepEqual(aBody.session, { accountId: aBody.session.accountId, email: 'ios@example.com', platform: 'ios' });

  // Claim daily free, delete account, and rejoin via Apple native -> tombstone blocks same-day re-grant.
  assert.equal(f.cloud.dailyFree.grantDailyFree(aBody.session.accountId).granted, true);
  assert.equal((await f.call('/v1/account', 'DELETE', undefined, aBody.token)).status, 200);
  const rejoinRes = await f.login('apple', 'ios', appleClaims);
  assert.equal(rejoinRes.status, 200);
  const rejoinBody = await rejoinRes.json();
  assert.notEqual(rejoinBody.session.accountId, aBody.session.accountId);
  const dailyBlocked = f.cloud.dailyFree.grantDailyFree(rejoinBody.session.accountId);
  assert.equal(dailyBlocked.granted, false);
  assert.equal(dailyBlocked.reason, 'ALREADY_GRANTED_TODAY');
});

test('POST /v1/auth/native enforces /v1/auth rate limiter and rejects unconfigured Apple or invalid JWT', async t => {
  const f = await mobileCloudFixture(t, { IMGGEN2_CLOUD_AUTH_RATE_LIMIT: '2' });
  const badRes = await f.call('/v1/auth/native', 'POST', { provider: 'google', idToken: 'not-a-jwt', platform: 'ios' });
  assert.equal(badRes.status, 401);
  assert.deepEqual(await badRes.json(), { code: 'OIDC_FLOW_INVALID' });
  const badRes2 = await f.call('/v1/auth/native', 'POST', { provider: 'google', idToken: 'bad.token', platform: 'ios' });
  assert.equal(badRes2.status, 401);
  const limited = await f.call('/v1/auth/native', 'POST', { provider: 'google', idToken: 'bad.token', platform: 'ios' });
  assert.equal(limited.status, 429);
  assert.deepEqual(await limited.json(), { code: 'CLOUD_AUTH_RATE_LIMITED' });

  const db = new Database(':memory:');
  t.after(() => db.close());
  const noAppleAuth = createCloudAuth(createCloudStore(db), googleOidcConfig('desktop-id', DAY_MS), () => 1_800_000_000_000);
  const noAppleApp = await listenCloud(createCloudApp(noAppleAuth));
  t.after(() => noAppleApp.close());
  const unconfigured = await fetch(`${noAppleApp.base}/v1/auth/native`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'apple', idToken: 'a.b.c', platform: 'ios' }),
  });
  assert.equal(unconfigured.status, 503);
  assert.deepEqual(await unconfigured.json(), { code: 'CLOUD_CONFIG_REQUIRED' });
});

test('POST /v1/auth/start accepts loopback and allowlisted deep-link prefixes, rejecting arbitrary redirects', async t => {
  const f = await mobileCloudFixture(t);
  const challenge = 'a'.repeat(43);
  for (const redirectUri of [
    'http://127.0.0.1:4444/callback',
    'heituz://auth/callback',
    'heituz://auth/callback?source=ios',
  ]) {
    const res = await f.call('/v1/auth/start', 'POST', { redirectUri, codeChallenge: challenge });
    assert.equal(res.status, 200, redirectUri);
  }
  for (const redirectUri of [
    'https://evil.example/',
    'http://evil.example/callback',
    'heituz://auth/callback.evil',
    'heituz://auth/callback#frag',
    'otherapp://auth/callback',
  ]) {
    const res = await f.call('/v1/auth/start', 'POST', { redirectUri, codeChallenge: challenge });
    assert.equal(res.status, 400, redirectUri);
    assert.deepEqual(await res.json(), { code: 'OIDC_LOOPBACK_REQUIRED' });
  }
});

test('POST /v1/session/refresh rotates tokens single-use, preserves platform, extends TTL, and rejects expired/invalid', async t => {
  const f = await mobileCloudFixture(t, { IMGGEN2_CLOUD_MOBILE_SESSION_TTL_MS: String(30 * DAY_MS) });
  const login = await (await f.login('apple', 'ios', { iss: APPLE_ISSUER, sub: 'refresh-user', aud: 'com.heituz.app',
    iat: f.now() / 1000, exp: f.now() / 1000 + 300 })).json();
  const desktopToken = 'desktop-tok';
  f.cloud.store.put('device-session', createHash('sha256').update(desktopToken).digest('base64url'), {
    accountId: 'desktop-acct', expiresAt: f.now() + DAY_MS, platform: 'desktop',
  });

  f.advance(5 * DAY_MS);
  const mobileRefreshedRes = await f.call('/v1/session/refresh', 'POST', undefined, login.token);
  assert.equal(mobileRefreshedRes.status, 200);
  const mobileRefreshed = await mobileRefreshedRes.json();
  assert.notEqual(mobileRefreshed.token, login.token);
  assert.equal(mobileRefreshed.expiresAt, f.now() + 30 * DAY_MS);
  assert.deepEqual(mobileRefreshed.session, { accountId: login.session.accountId, platform: 'ios' });
  assert.equal((await f.call('/v1/session', 'GET', undefined, login.token)).status, 401);
  assert.equal((await f.call('/v1/session/refresh', 'POST', undefined, login.token)).status, 401);
  assert.equal((await f.call('/v1/session', 'GET', undefined, mobileRefreshed.token)).status, 200);

  // Concurrent refresh of the same token succeeds at most once.
  const [r1, r2] = await Promise.all([
    f.call('/v1/session/refresh', 'POST', undefined, mobileRefreshed.token),
    f.call('/v1/session/refresh', 'POST', undefined, mobileRefreshed.token),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 401]);

  // Desktop expired vs invalid token checks.
  assert.equal((await f.call('/v1/session/refresh', 'POST', undefined, desktopToken)).status, 401);
  assert.equal((await f.call('/v1/session/refresh', 'POST', undefined, 'bogus')).status, 401);
  assert.equal((await f.call('/v1/session/refresh', 'POST')).status, 401);

  const liveDesktop = 'live-desktop-tok';
  f.cloud.store.put('device-session', createHash('sha256').update(liveDesktop).digest('base64url'), {
    accountId: 'desktop-acct', expiresAt: f.now() + DAY_MS, platform: 'desktop',
  });
  f.advance(1_000);
  const desktopRefreshed = await (await f.call('/v1/session/refresh', 'POST', undefined, liveDesktop)).json();
  assert.equal(desktopRefreshed.expiresAt, f.now() + DAY_MS);
  assert.deepEqual(desktopRefreshed.session, { accountId: 'desktop-acct', platform: 'desktop' });
});

test('POST /v1/consents records ageConfirmed and platform, defaulting platform from session when omitted', async t => {
  const f = await mobileCloudFixture(t);
  const expSec = f.now() / 1000 + 300;
  const iosLogin = await (await f.login('apple', 'ios', { iss: APPLE_ISSUER, sub: 'c-ios', aud: 'com.heituz.app', iat: f.now() / 1000, exp: expSec })).json();
  const androidLogin = await (await f.login('google', 'android', { iss: 'https://accounts.google.com', sub: 'c-android', aud: 'android-google-id', iat: f.now() / 1000, exp: expSec })).json();

  const c1 = await f.call('/v1/consents', 'POST', { version: BETA_CONSENT_VERSION, ageConfirmed: true, platform: 'ios' }, iosLogin.token);
  assert.equal(c1.status, 200);
  assert.deepEqual(await c1.json(), {
    accountId: iosLogin.session.accountId, version: BETA_CONSENT_VERSION, acceptedAt: f.now(), ageConfirmed: true, platform: 'ios',
  });

  const c2 = await f.call('/v1/consents', 'POST', { version: BETA_CONSENT_VERSION, ageConfirmed: true }, androidLogin.token);
  assert.equal(c2.status, 200);
  assert.deepEqual(await c2.json(), {
    accountId: androidLogin.session.accountId, version: BETA_CONSENT_VERSION, acceptedAt: f.now(), ageConfirmed: true, platform: 'android',
  });

  const desktopToken = 'consent-desktop-tok';
  f.cloud.store.put('device-session', createHash('sha256').update(desktopToken).digest('base64url'), {
    accountId: 'consent-desktop-acct', expiresAt: f.now() + DAY_MS, platform: 'desktop',
  });
  const c3 = await f.call('/v1/consents', 'POST', { version: BETA_CONSENT_VERSION }, desktopToken);
  assert.equal(c3.status, 200);
  assert.deepEqual(await c3.json(), {
    accountId: 'consent-desktop-acct', version: BETA_CONSENT_VERSION, acceptedAt: f.now(), platform: 'desktop',
  });

  const stored = f.cloud.store.list('consent', consentRecordSchema);
  assert.equal(stored.length, 3);
  assert.equal(stored.find(r => r.accountId === androidLogin.session.accountId)?.platform, 'android');

  // Re-submitting consent keeps initial ageConfirmed/platform/acceptedAt immutable.
  f.advance(5_000);
  const c1Repeat = await f.call('/v1/consents', 'POST', { version: BETA_CONSENT_VERSION, ageConfirmed: false, platform: 'desktop' }, iosLogin.token);
  assert.equal(c1Repeat.status, 200);
  assert.deepEqual(await c1Repeat.json(), {
    accountId: iosLogin.session.accountId, version: BETA_CONSENT_VERSION, acceptedAt: f.now() - 5_000, ageConfirmed: true, platform: 'ios',
  });
});

test('Apple OIDC code flow with mobile deep-link redirect issues ios session with 30d TTL', async t => {
  const f = await mobileCloudFixture(t);
  const verifier = 'v'.repeat(43);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  let signedJwt = '';
  const auth = createCloudAuth(f.cloud.store, googleOidcConfig('desktop-google-id', DAY_MS), f.now, undefined, {
    appleConfig: appleOidcConfig(['com.heituz.app'], DAY_MS, {clientSecret: 'offline-test'}),
    allowedRedirectPrefixes: ['heituz://auth/callback'],
    fetchImpl: (async (url: string | URL | Request) => {
      const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      if (href === 'https://appleid.apple.com/auth/token') {
        return new Response(JSON.stringify({ id_token: signedJwt }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ keys: [f.appleSigner.jwk] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
  });
  const started = auth.start({ redirectUri: 'heituz://auth/callback', codeChallenge: challenge, provider: 'apple', platform: 'ios' });
  const authUrl = new URL(started.authorizationUrl);
  assert.equal(`${authUrl.origin}${authUrl.pathname}`, 'https://appleid.apple.com/auth/authorize');
  assert.equal(authUrl.searchParams.get('client_id'), 'com.heituz.app');
  signedJwt = f.appleSigner.signToken({
    iss: APPLE_ISSUER, sub: 'apple-code-sub', aud: 'com.heituz.app',
    iat: f.now() / 1000, exp: f.now() / 1000 + 300, nonce: authUrl.searchParams.get('nonce')!,
  });
  const finished = await auth.finish({ state: started.state, code: 'apple-code', codeVerifier: verifier });
  assert.equal(finished.expiresAt, f.now() + 30 * DAY_MS);
  assert.equal(auth.sessionPlatform(finished.token, false), 'ios');
});

test('시험 계정의 일회용 로그인과 첫 동의 지급을 삭제·재가입까지 확인한다', async t => {
  const f = await mobileCloudFixture(t, { IMGGEN2_CLOUD_FIRST_GRANT_CREDITS: '100', IMGGEN2_CLOUD_REQUIRE_CONSENT: '1' });
  const claims = { iss: 'https://accounts.google.com', sub: 'local', aud: 'ios-google-id', iat: f.now()/1000, exp: f.now()/1000 + 300 };
  const { nonce } = await (await f.call('/v1/auth/native/challenge', 'POST', {provider: 'google', platform: 'ios'})).json();
  const body = {provider: 'google', platform: 'ios', nonce, idToken: f.googleSigner.signToken({...claims, nonce})};
  const responses = await Promise.all([f.call('/v1/auth/native','POST',body), f.call('/v1/auth/native','POST',body)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200,401]);
  const { token } = await responses.find(r => r.status === 200)!.json();
  const consent = { version: BETA_CONSENT_VERSION, ageConfirmed: true };
  assert.equal((await f.call('/v1/consents','POST',{...consent, ageConfirmed: false},token)).status, 400);
  assert.equal((await (await f.call('/v1/wallet','GET',undefined,token)).json()).available, 0);
  assert.equal((await f.call('/v1/consents','POST',consent,token)).status, 200);
  assert.equal((await (await f.call('/v1/wallet','GET',undefined,token)).json()).available, 100);
  assert.equal((await f.call('/v1/account','DELETE',undefined,token)).status, 200);
  const next = await (await f.login('google','ios',claims)).json();
  await f.call('/v1/consents','POST',consent,next.token);
  assert.equal((await (await f.call('/v1/wallet','GET',undefined,next.token)).json().then(b => b.available)), 0);
});
