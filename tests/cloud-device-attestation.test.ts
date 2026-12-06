import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createSign, generateKeyPairSync, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { deleteAccount } from '../cloud/accountDeletion.ts';
import { createAppleAppAttestVerifier } from '../cloud/attestation/appleAppAttest.ts';
import { createPlayIntegrityVerifier } from '../cloud/attestation/playIntegrity.ts';
import { createCompositeDeviceVerifier, createUnconfiguredDeviceVerifier, toDeviceCheckBits } from '../cloud/attestation/types.ts';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { STORE_PURCHASE_SCOPE } from '../cloud/billing/mobileIap.ts';
import { grantDailyFree } from '../cloud/dailyFree.ts';
import {
  createDeviceAttestationService,
  hashDeviceId,
  mountDeviceAttestationRoutes,
  recordDeviceEnrollmentUse,
} from '../cloud/deviceAttestation.ts';
import { CloudError } from '../cloud/errors.ts';
import { CloudJobs } from '../cloud/jobs.ts';
import { assembleCloud } from '../cloud/main.ts';
import { CloudQuotes, type CloudPricing } from '../cloud/quotes.ts';
import { mountCloudJobs } from '../cloud/routes.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { CloudWorker } from '../cloud/worker.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest();
const PROD_AAGUID_HEX = '61707061747465737400000000000000';
const SANDBOX_AAGUID_HEX = '617070617474657374646576656c6f70';

function cborHead(major: number, len: number): Buffer {
  if (len < 24) return Buffer.from([(major << 5) | len]);
  if (len < 256) return Buffer.from([(major << 5) | 24, len]);
  const buf = Buffer.alloc(3);
  buf[0] = (major << 5) | 25;
  buf.writeUInt16BE(len, 1);
  return buf;
}

function encodeCbor(value: unknown): Buffer {
  if (typeof value === 'number') return cborHead(0, value);
  if (Buffer.isBuffer(value)) return Buffer.concat([cborHead(2, value.length), value]);
  if (typeof value === 'string') {
    const b = Buffer.from(value, 'utf8');
    return Buffer.concat([cborHead(3, b.length), b]);
  }
  if (Array.isArray(value)) return Buffer.concat([cborHead(4, value.length), ...value.map(encodeCbor)]);
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    return Buffer.concat([
      cborHead(5, entries.length),
      ...entries.flatMap(([k, v]) => [encodeCbor(k), encodeCbor(v)]),
    ]);
  }
  throw new Error('Unsupported CBOR test value');
}

function buildAttestAuthData(rpId: string, signCount: number, aaguidHex: string, credId: Buffer): Buffer {
  const rpIdHash = sha256(rpId);
  const flags = Buffer.from([0x40]);
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(signCount, 0);
  const aaguid = Buffer.from(aaguidHex, 'hex');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(credId.length, 0);
  return Buffer.concat([rpIdHash, flags, counter, aaguid, len, credId]);
}

function buildAssertionAuthData(rpId: string, signCount: number): Buffer {
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(signCount, 0);
  return Buffer.concat([sha256(rpId), Buffer.from([0x01]), counter]);
}

function generateAppleAttestCerts(dir: string, nonce: Buffer) {
  execFileSync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', join(dir, 'root.key')]);
  execFileSync('openssl', ['req', '-new', '-x509', '-key', join(dir, 'root.key'), '-out', join(dir, 'root.pem'), '-days', '30', '-subj', '/CN=AppleAttestRoot']);
  execFileSync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', join(dir, 'leaf.key')]);
  execFileSync('openssl', ['req', '-new', '-key', join(dir, 'leaf.key'), '-out', join(dir, 'leaf.csr'), '-subj', '/CN=AppleAttestLeaf']);
  const extPath = join(dir, 'attest.ext');
  writeFileSync(extPath, `1.2.840.113635.100.8.2 = DER:3024a1220420${nonce.toString('hex')}\n`);
  execFileSync('openssl', [
    'x509', '-req', '-in', join(dir, 'leaf.csr'), '-CA', join(dir, 'root.pem'),
    '-CAkey', join(dir, 'root.key'), '-CAcreateserial', '-out', join(dir, 'leaf.pem'), '-days', '15', '-extfile', extPath,
  ]);
  const rootPem = readFileSync(join(dir, 'root.pem'), 'utf8');
  const leafPem = readFileSync(join(dir, 'leaf.pem'), 'utf8');
  const leafKeyPem = readFileSync(join(dir, 'leaf.key'), 'utf8');
  const leafCert = new X509Certificate(leafPem);
  const spki = leafCert.publicKey.export({ type: 'spki', format: 'der' });
  const keyId = sha256(spki.subarray(spki.length - 65));
  return { rootPem, leafDer: leafCert.raw, leafKeyPem, keyId };
}

function makeAppleEnv(
  dir: string,
  rpId: string,
  challenge: string,
  aaguidHex = PROD_AAGUID_HEX,
  reuseRoot = false,
  overrideCredId?: Buffer,
) {
  const prelim = reuseRoot
    ? (() => {
        const rootPem = readFileSync(join(dir, 'root.pem'), 'utf8');
        const leafKeyPem = readFileSync(join(dir, 'leaf.key'), 'utf8');
        const leafCert = new X509Certificate(readFileSync(join(dir, 'leaf.pem'), 'utf8'));
        const spki = leafCert.publicKey.export({ type: 'spki', format: 'der' });
        return { rootPem, leafDer: leafCert.raw, leafKeyPem, keyId: sha256(spki.subarray(spki.length - 65)) };
      })()
    : generateAppleAttestCerts(dir, Buffer.alloc(32, 1));
  const authData = buildAttestAuthData(rpId, 0, aaguidHex, overrideCredId ?? prelim.keyId);
  const nonce = sha256(Buffer.concat([authData, sha256(challenge)]));
  const extPath = join(dir, 'attest-final.ext');
  writeFileSync(extPath, `1.2.840.113635.100.8.2 = DER:3024a1220420${nonce.toString('hex')}\n`);
  execFileSync('openssl', [
    'x509', '-req', '-in', join(dir, 'leaf.csr'), '-CA', join(dir, 'root.pem'),
    '-CAkey', join(dir, 'root.key'), '-CAcreateserial', '-out', join(dir, 'leaf2.pem'), '-days', '15', '-extfile', extPath,
  ]);
  const leafDer = new X509Certificate(readFileSync(join(dir, 'leaf2.pem'), 'utf8')).raw;
  const attestationObject = encodeCbor({
    fmt: 'apple-appattest',
    attStmt: { x5c: [leafDer, new X509Certificate(prelim.rootPem).raw] },
    authData,
  }).toString('base64');
  return { ...prelim, attestationObject };
}

function buildAssertionPayload(rpId: string, signCount: number, challenge: string, leafKeyPem: string): string {
  const assertAuth = buildAssertionAuthData(rpId, signCount);
  const assertNonce = sha256(Buffer.concat([assertAuth, sha256(challenge)]));
  const sig = createSign('SHA256').update(assertNonce).sign(leafKeyPem);
  return encodeCbor({ signature: sig, authenticatorData: assertAuth }).toString('base64');
}

test('Apple App Attest verifies attestation, assertions, and DeviceCheck Q68 bits', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-app-attest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const rpId = 'TEAM12345.com.heituz.app';
  const built = makeAppleEnv(dir, rpId, 'challenge-nonce-1');
  const nowMs = Date.now() + 5_000;
  const dcKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const dcCalls: string[] = [];
  const fetchMock: typeof fetch = async (url, init) => {
    dcCalls.push(String(url));
    if (String(url).endsWith('/v1/query_two_bits')) {
      return new Response(JSON.stringify(toDeviceCheckBits({ dailyFreeUsed: true, enrollmentExhausted: false })), { status: 200 });
    }
    assert.ok(String(init?.body).includes('"bit1":true'));
    return new Response('{}', { status: 200 });
  };
  const verifier = createAppleAppAttestVerifier({
    teamId: 'TEAM12345', bundleId: 'com.heituz.app', trustedRootCaPems: [built.rootPem], now: () => nowMs,
    deviceCheck: { keyId: 'DCKEY1', privateKeyPem: dcKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), fetchImpl: fetchMock },
  });
  const unpaddedKeyId = built.keyId.toString('base64').replace(/=+$/, '');
  const attested = await verifier.verify({
    platform: 'ios', challenge: 'challenge-nonce-1', accountId: 'acc-1',
    keyId: unpaddedKeyId, attestationObject: built.attestationObject, deviceCheckToken: 'dc-token-1',
  });
  assert.equal(attested.deviceKey, built.keyId.toString('base64'));
  assert.equal(attested.environment, 'production');
  assert.deepEqual(attested.bits, { dailyFreeUsed: true, enrollmentExhausted: false });
  await verifier.updateBits?.({ platform: 'ios', deviceCheckToken: 'dc-token-1', bits: { dailyFreeUsed: true, enrollmentExhausted: true } });
  assert.equal(dcCalls.length, 2);

  const assertion1 = buildAssertionPayload(rpId, 1, 'challenge-assert-1', built.leafKeyPem);
  const verifiedAssert = await verifier.verify({
    platform: 'ios', challenge: 'challenge-assert-1', accountId: 'acc-1',
    keyId: built.keyId.toString('base64'), assertion: assertion1, existingPublicKeyPem: attested.publicKeyPem, previousSignCount: 0,
  });
  assert.equal(verifiedAssert.signCount, 1);
  await assert.rejects(() => verifier.verify({
    platform: 'ios', challenge: 'challenge-assert-1', accountId: 'acc-1',
    keyId: built.keyId.toString('base64'), assertion: assertion1, existingPublicKeyPem: attested.publicKeyPem, previousSignCount: 1,
  }), (err: unknown) => err instanceof CloudError && err.code === 'DEVICE_ATTEST_REPLAY_DETECTED');
});

test('Apple App Attest rejects wrong nonce and sandbox AAGUID when allowSandbox=false', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-app-attest-neg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const rpId = 'TEAM12345.com.heituz.app';
  const built = makeAppleEnv(dir, rpId, 'challenge-nonce-1');
  const verifier = createAppleAppAttestVerifier({
    teamId: 'TEAM12345', bundleId: 'com.heituz.app', trustedRootCaPems: [built.rootPem],
  });
  await assert.rejects(() => verifier.verify({
    platform: 'ios', challenge: 'wrong-challenge', accountId: 'acc-1',
    keyId: built.keyId.toString('base64'), attestationObject: built.attestationObject,
  }), (err: unknown) => err instanceof CloudError && err.code === 'DEVICE_ATTEST_NONCE_MISMATCH');

  const sandboxBuilt = makeAppleEnv(dir, rpId, 'challenge-sandbox', SANDBOX_AAGUID_HEX, true);
  await assert.rejects(() => verifier.verify({
    platform: 'ios', challenge: 'challenge-sandbox', accountId: 'acc-1',
    keyId: sandboxBuilt.keyId.toString('base64'), attestationObject: sandboxBuilt.attestationObject,
  }), (err: unknown) => err instanceof CloudError && err.code === 'DEVICE_ATTEST_SANDBOX_REJECTED');

  const shortCredId = Buffer.alloc(16, 7);
  const shortBuilt = makeAppleEnv(dir, rpId, 'challenge-short-cred', PROD_AAGUID_HEX, true, shortCredId);
  await assert.rejects(() => verifier.verify({
    platform: 'ios', challenge: 'challenge-short-cred', accountId: 'acc-1',
    keyId: shortCredId.toString('base64'), attestationObject: shortBuilt.attestationObject,
  }), (err: unknown) => err instanceof CloudError && err.code === 'DEVICE_ATTEST_KEY_ID_MISMATCH');
});

test('Play Integrity verifier validates token verdicts, nonce binding, and rejects untrusted devices', async () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const nowMs = Date.UTC(2026, 11, 3, 12, 0, 0);
  let verdict = {
    requestDetails: { requestPackageName: 'com.heituz.app', timestampMillis: String(nowMs), nonce: 'nonce-ok' },
    appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED' },
    deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
    deviceRecall: { values: { bitFirst: false, bitSecond: true } },
  };
  const fetchMock: typeof fetch = async (url) => {
    if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'tok-1', expires_in: 3600 }), { status: 200 });
    return new Response(JSON.stringify({ tokenPayloadExternal: verdict }), { status: 200 });
  };
  const verifier = createPlayIntegrityVerifier({
    packageName: 'com.heituz.app',
    serviceAccount: {
      client_email: 'attest@heituz.iam.gserviceaccount.com',
      private_key: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      token_uri: 'https://oauth2.googleapis.com/token',
    },
    now: () => nowMs,
    fetchImpl: fetchMock,
  });
  const ok = await verifier.verify({ platform: 'android', challenge: 'nonce-ok', accountId: 'acc-1', keyId: 'android-device-1', integrityToken: 'tok-abc' });
  assert.equal(ok.platform, 'android');
  assert.deepEqual(ok.bits, { dailyFreeUsed: false, enrollmentExhausted: true });

  verdict = { ...verdict, deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'] } };
  await assert.rejects(() => verifier.verify({
    platform: 'android', challenge: 'nonce-ok', accountId: 'acc-1', keyId: 'android-device-1', integrityToken: 'tok-abc',
  }), (err: unknown) => err instanceof CloudError && err.code === 'DEVICE_ATTEST_DEVICE_UNTRUSTED');

  verdict = { ...verdict, deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] }, requestDetails: { ...verdict.requestDetails, nonce: 'wrong' } };
  await assert.rejects(() => verifier.verify({
    platform: 'android', challenge: 'nonce-ok', accountId: 'acc-1', keyId: 'android-device-1', integrityToken: 'tok-abc',
  }), (err: unknown) => err instanceof CloudError && err.code === 'DEVICE_ATTEST_NONCE_MISMATCH');
});

test('Device attestation challenge lifecycle rejects replay, expiry, and cross-account use; unconfigured fails closed', async () => {
  const db = new Database(':memory:');
  const store = createCloudStore(db);
  let nowMs = 1_700_000_000_000;
  const service = createDeviceAttestationService({
    store,
    verifier: createCompositeDeviceVerifier({
      android: {
        async verify(input) {
          return { platform: 'android', deviceKey: input.keyId ?? 'dev-1', environment: 'production' };
        },
      },
    }),
    pepper: 'test-pepper',
    now: () => nowMs,
  });

  const c1 = service.issueChallenge('acc-1', { platform: 'android' });
  await assert.rejects(() => service.verifyAttestation('acc-2', {
    platform: 'android', challengeId: c1.challengeId, keyId: 'device-key-1234', integrityToken: 'tok',
  }), (err: unknown) => err instanceof CloudError && err.code === 'DEVICE_ATTEST_CHALLENGE_MISMATCH');

  const verified = await service.verifyAttestation('acc-1', {
    platform: 'android', challengeId: c1.challengeId, keyId: 'device-key-1234', integrityToken: 'tok',
  });
  assert.equal(service.status(verified.deviceIdHash).attested, true);

  await assert.rejects(() => service.verifyAttestation('acc-1', {
    platform: 'android', challengeId: c1.challengeId, keyId: 'device-key-1234', integrityToken: 'tok',
  }), (err: unknown) => err instanceof CloudError && err.code === 'DEVICE_ATTEST_CHALLENGE_USED');

  const c2 = service.issueChallenge('acc-1', { platform: 'android' });
  nowMs += 6 * 60_000;
  await assert.rejects(() => service.verifyAttestation('acc-1', {
    platform: 'android', challengeId: c2.challengeId, keyId: 'device-key-1234', integrityToken: 'tok',
  }), (err: unknown) => err instanceof CloudError && err.code === 'DEVICE_ATTEST_CHALLENGE_EXPIRED');

  const bits = recordDeviceEnrollmentUse(store, verified.deviceIdHash, { sheets: 10, attempts: 6 }, nowMs);
  assert.equal(bits.enrollmentExhausted, true);

  const unconfigured = createUnconfiguredDeviceVerifier();
  await assert.rejects(() => unconfigured.verify({ platform: 'ios', challenge: 'x', accountId: 'a' }),
    (err: unknown) => err instanceof CloudError && err.code === 'DEVICE_ATTESTATION_NOT_CONFIGURED');
  db.close();
});

async function attestAndroidViaHttp(base: string, token: string, keyId: string): Promise<string> {
  const chRes = await fetch(`${base}/v1/device/attest/challenge`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ platform: 'android' }),
  });
  const ch = await chRes.json() as { challengeId: string };
  const verRes = await fetch(`${base}/v1/device/attest/verify`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ platform: 'android', challengeId: ch.challengeId, keyId, integrityToken: 'valid:tok' }),
  });
  assert.equal(verRes.status, 200);
  return (await verRes.json() as { deviceIdHash: string }).deviceIdHash;
}

test('SV-17 HTTP integration: D-기기1장, D-구독자1장, D-반복환불, and account deletion persistence', async (t) => {
  let nowMs = Date.UTC(2026, 11, 3, 2, 0, 0);
  const idp = await fakeIdp(() => nowMs);
  t.after(() => idp.close());
  const subscribers = new Set<string>();
  const db = new Database(':memory:');
  const store = createCloudStore(db);
  const auth = createCloudAuth(store, { ...idp.config, sessionTtlMs: 30 * 86400_000 }, () => nowMs);
  const wallet = createWallet(store, { compensationTtlMs: 86400_000, now: () => nowMs });
  const pricing: CloudPricing = { version: 'test', price: () => { throw new Error('unused'); } };
  const quotes = new CloudQuotes(store, wallet, pricing, () => nowMs, 60_000);
  const port = { submit: async () => { throw new Error('unused'); }, status: async () => { throw new Error('unused'); }, result: async () => { throw new Error('unused'); }, cancel: async () => { throw new Error('unused'); }, download: async () => { throw new Error('unused'); } };
  const jobs = new CloudJobs(store, wallet, quotes, port, () => nowMs, 86400);
  const worker = new CloudWorker(jobs, undefined, { isActiveSubscriber: id => subscribers.has(id) });
  const deviceAttest = createDeviceAttestationService({
    store,
    pepper: 'unit-pepper',
    now: () => nowMs,
    verifier: {
      async verify(input) {
        if (!input.integrityToken?.startsWith('valid:')) throw new CloudError('DEVICE_ATTEST_DEVICE_UNTRUSTED', 403);
        return { platform: input.platform, deviceKey: input.keyId ?? 'shared-hw', environment: 'production' };
      },
    },
  });
  const app = createCloudApp(auth, inner => {
    mountCloudJobs(inner, auth, jobs, worker, false, { dailyCredits: 10, globalDailyLimit: 5, requireDeviceAttestation: true, now: () => nowMs }, id => subscribers.has(id));
    mountDeviceAttestationRoutes(inner, auth, deviceAttest);
  }, { now: () => nowMs });
  const server = await listenCloud(app);
  t.after(async () => { await server.close(); db.close(); });

  const loginAs = async (sub: string) => {
    idp.tweaks.sub = sub;
    return loginToCloud(server.base, async url => { assert.equal((await fetch(url)).status, 200); }, AbortSignal.timeout(5000));
  };
  const s1 = await loginAs('sub-a');
  const s2 = await loginAs('sub-b');

  const unattested = await fetch(`${server.base}/v1/wallet/daily-free`, { method: 'POST', headers: { authorization: `Bearer ${s1.token}` } });
  assert.equal(unattested.status, 403);
  assert.equal((await unattested.json() as { code: string }).code, 'DEVICE_ATTESTATION_REQUIRED');

  const deviceIdHash = await attestAndroidViaHttp(server.base, s1.token, 'hw-shared-1');
  const statusOwn = await (await fetch(`${server.base}/v1/device/attest/status`, {
    headers: { authorization: `Bearer ${s1.token}`, 'x-device-id-hash': deviceIdHash },
  })).json() as { attested: boolean };
  assert.equal(statusOwn.attested, true);

  const statusOther = await (await fetch(`${server.base}/v1/device/attest/status`, {
    headers: { authorization: `Bearer ${s2.token}`, 'x-device-id-hash': deviceIdHash },
  })).json() as { attested: boolean; platform?: unknown };
  assert.deepEqual(statusOther, { attested: false, deviceIdHash });

  assert.equal((await fetch(`${server.base}/v1/wallet/daily-free`, {
    method: 'POST', headers: { authorization: `Bearer ${s1.token}`, 'x-device-id-hash': deviceIdHash },
  })).status, 200);

  const crossAcctFree = await fetch(`${server.base}/v1/wallet/daily-free`, {
    method: 'POST', headers: { authorization: `Bearer ${s2.token}`, 'x-device-id-hash': deviceIdHash },
  });
  assert.equal(crossAcctFree.status, 403);
  assert.equal((await crossAcctFree.json() as { code: string }).code, 'DEVICE_ATTESTATION_REQUIRED');

  const deviceIdHashB = await attestAndroidViaHttp(server.base, s2.token, 'hw-shared-1');
  assert.equal(deviceIdHashB, deviceIdHash);
  const grantB = await fetch(`${server.base}/v1/wallet/daily-free`, {
    method: 'POST', headers: { authorization: `Bearer ${s2.token}`, 'x-device-id-hash': deviceIdHash },
  });
  assert.equal(grantB.status, 429);
  assert.equal((await grantB.json() as { code: string }).code, 'DEVICE_DAILY_LIMIT');

  deleteAccount(store, s1.accountId, { now: () => nowMs });
  assert.equal((await fetch(`${server.base}/v1/wallet/daily-free`, {
    method: 'POST', headers: { authorization: `Bearer ${s2.token}`, 'x-device-id-hash': deviceIdHash },
  })).status, 429);

  const s3 = await loginAs('sub-subscriber');
  subscribers.add(s3.accountId);
  assert.equal((await fetch(`${server.base}/v1/wallet/daily-free`, { method: 'POST', headers: { authorization: `Bearer ${s3.token}` } })).status, 200);

  nowMs += 24 * 60 * 60_000;
  store.put(STORE_PURCHASE_SCOPE, 'apple:tx-r1', { accountId: s3.accountId, status: 'refunded' });
  assert.equal(grantDailyFree(store, wallet, s3.accountId, { isSubscriber: true, now: () => nowMs }).granted, true);
  nowMs += 24 * 60 * 60_000;
  store.put('plan-payment', 'pay-r2', { accountId: s3.accountId, status: 'refunded' });
  const twoRefunds = await fetch(`${server.base}/v1/wallet/daily-free`, { method: 'POST', headers: { authorization: `Bearer ${s3.token}` } });
  assert.equal(twoRefunds.status, 403);
  assert.equal((await twoRefunds.json() as { code: string }).code, 'REPEAT_REFUND_BLOCKED');

  const assembled = assembleCloud({
    IMGGEN2_CLOUD_DB_PATH: ':memory:',
    IMGGEN2_CLOUD_GOOGLE_CLIENT_ID: 'fake-client',
    IMGGEN2_CLOUD_REQUIRE_DEVICE_ATTESTATION: '1',
  });
  assert.equal(assembled.config.IMGGEN2_CLOUD_REQUIRE_DEVICE_ATTESTATION, '1');
  assembled.db.close();
});

test('mountDeviceAttestationRoutes works on standalone app and global cap bypass for subscriber', () => {
  const db = new Database(':memory:');
  const store = createCloudStore(db);
  const wallet = createWallet(store, { compensationTtlMs: 86400_000 });
  const auth = createCloudAuth(store, {
    clientId: 'c', issuer: 'i', authorizationUrl: 'http://127.0.0.1/a', tokenUrl: 'http://127.0.0.1/t', jwksUrl: 'http://127.0.0.1/j', sessionTtlMs: 60_000,
  });
  const app = createCloudApp(auth, inner => {
    mountDeviceAttestationRoutes(inner, auth, createDeviceAttestationService({ store, verifier: createUnconfiguredDeviceVerifier() }));
  });
  assert.ok(app);
  const res = grantDailyFree(store, wallet, 'sub-bypass', { globalDailyLimit: 0, isSubscriber: true });
  assert.equal(res.granted, true);
  assert.equal(hashDeviceId('ios', 'k1', 'p').length, 64);
  db.close();
});
