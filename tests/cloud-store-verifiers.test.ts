import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createSign, generateKeyPairSync, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { createAppleStoreVerifier } from '../cloud/billing/appleVerifier.ts';
import { createCompositeStoreVerifier } from '../cloud/billing/compositeVerifier.ts';
import { createMobileIapService } from '../cloud/billing/mobileIap.ts';
import { mountMobileIapRoutes } from '../cloud/billing/mobileIapRoutes.ts';
import { createPlayStoreVerifier } from '../cloud/billing/playVerifier.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';

function generateAppleCertChain(dir: string) {
  const extPath = join(dir, 'ca.ext');
  writeFileSync(extPath, 'basicConstraints=CA:TRUE\nkeyUsage=keyCertSign,cRLSign\n');
  execFileSync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', join(dir, 'root.key')]);
  execFileSync('openssl', ['req', '-new', '-x509', '-key', join(dir, 'root.key'), '-out', join(dir, 'root.pem'), '-days', '30', '-subj', '/CN=TestAppleRoot']);
  execFileSync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', join(dir, 'leaf.key')]);
  execFileSync('openssl', ['req', '-new', '-key', join(dir, 'leaf.key'), '-out', join(dir, 'leaf.csr'), '-subj', '/CN=TestAppleLeaf']);
  execFileSync('openssl', ['x509', '-req', '-in', join(dir, 'leaf.csr'), '-CA', join(dir, 'root.pem'), '-CAkey', join(dir, 'root.key'), '-CAcreateserial', '-out', join(dir, 'leaf.pem'), '-days', '15']);
  execFileSync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', join(dir, 'rogue.key')]);
  execFileSync('openssl', ['req', '-new', '-x509', '-key', join(dir, 'rogue.key'), '-out', join(dir, 'rogue.pem'), '-days', '30', '-subj', '/CN=RogueRoot']);

  const rootPem = readFileSync(join(dir, 'root.pem'), 'utf8');
  const leafPem = readFileSync(join(dir, 'leaf.pem'), 'utf8');
  const roguePem = readFileSync(join(dir, 'rogue.pem'), 'utf8');
  const leafKey = readFileSync(join(dir, 'leaf.key'), 'utf8');
  const derB64 = (pem: string) => new X509Certificate(pem).raw.toString('base64');
  return { rootPem, roguePem, leafKey, x5c: [derB64(leafPem), derB64(rootPem)] };
}

function signEs256Jws(payload: unknown, leafKey: string, x5c: string[]): string {
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', x5c })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = createSign('SHA256');
  signer.update(`${header}.${body}`);
  const sig = signer.sign({ key: leafKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${header}.${body}.${sig}`;
}

test('Apple JWS x5c verifier validates chain, rejects tampering/untrusted root/wrong bundle, and handles V2 notifications', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-apple-iap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const chain = generateAppleCertChain(dir);
  const nowMs = Date.now();

  const apple = createAppleStoreVerifier({
    bundleId: 'com.heituz.app',
    trustedRootCaPems: [chain.rootPem],
    now: () => nowMs,
  });

  const validJws = signEs256Jws({
    bundleId: 'com.heituz.app',
    transactionId: 'apple-tx-1',
    originalTransactionId: 'apple-orig-1',
    productId: 'heituz.sub.starter.monthly',
    purchaseDate: nowMs - 1000,
    expiresDate: nowMs + 30 * 86_400_000,
    environment: 'Sandbox',
  }, chain.leafKey, chain.x5c);

  const verified = await apple.verify({
    store: 'app_store',
    productId: 'heituz.sub.starter.monthly',
    transactionId: 'apple-tx-1',
    receiptData: validJws,
  });
  assert.equal(verified.status, 'purchased');
  assert.equal(verified.environment, 'sandbox');

  // Tampered payload rejected
  const parts = validJws.split('.');
  const tamperedPayload = Buffer.from(JSON.stringify({
    bundleId: 'com.heituz.app', transactionId: 'apple-tx-1', originalTransactionId: 'apple-orig-1',
    productId: 'heituz.sub.pro.monthly', purchaseDate: nowMs, environment: 'Production',
  })).toString('base64url');
  await assert.rejects(
    () => apple.verify({ store: 'app_store', productId: 'heituz.sub.pro.monthly', transactionId: 'apple-tx-1', receiptData: `${parts[0]}.${tamperedPayload}.${parts[2]}` }),
    (err: unknown) => err instanceof Error && err.message === 'STORE_RECEIPT_INVALID',
  );

  // Untrusted root rejected
  const untrustedApple = createAppleStoreVerifier({ bundleId: 'com.heituz.app', trustedRootCaPems: [chain.roguePem], now: () => nowMs });
  await assert.rejects(
    () => untrustedApple.verify({ store: 'app_store', productId: 'heituz.sub.starter.monthly', transactionId: 'apple-tx-1', receiptData: validJws }),
    (err: unknown) => err instanceof Error && err.message === 'STORE_RECEIPT_UNTRUSTED_CHAIN',
  );

  // Wrong bundleId rejected
  const wrongBundle = signEs256Jws({
    bundleId: 'com.other.app', transactionId: 'tx-x', originalTransactionId: 'tx-x',
    productId: 'heituz.pack.10', purchaseDate: nowMs, environment: 'Production',
  }, chain.leafKey, chain.x5c);
  await assert.rejects(
    () => apple.verify({ store: 'app_store', productId: 'heituz.pack.10', transactionId: 'tx-x', receiptData: wrongBundle }),
    (err: unknown) => err instanceof Error && err.message === 'STORE_BUNDLE_MISMATCH',
  );

  // Wire into MobileIapRoutes + test DID_RENEW & REFUND notifications
  const idp = await fakeIdp(() => nowMs);
  t.after(async () => idp.close());
  const db = new Database(join(dir, 'cloud.db'));
  const store = createCloudStore(db);
  const auth = createCloudAuth(store, idp.config, () => nowMs);
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86_400_000, now: () => nowMs });
  const iap = createMobileIapService({ store, wallet, verifier: createCompositeStoreVerifier({ apple }), now: () => nowMs });
  const app = createCloudApp(auth, mounted => mountMobileIapRoutes(mounted, auth, wallet, iap, { apple }), { now: () => nowMs, ready: () => store.ready() });
  const server = await listenCloud(app);
  t.after(async () => { await server.close(); db.close(); });

  const login = await loginToCloud(server.base, async url => { assert.equal((await fetch(url)).status, 200); }, AbortSignal.timeout(5000));
  const grantRes = await fetch(`${server.base}/v1/store/verify`, {
    method: 'POST',
    headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ store: 'app_store', productId: 'heituz.sub.starter.monthly', transactionId: 'apple-tx-1', receiptData: validJws }),
  });
  assert.equal(grantRes.status, 200);
  assert.equal(wallet.balance(login.accountId).available, 65);

  const renewTx = signEs256Jws({
    bundleId: 'com.heituz.app', transactionId: 'apple-tx-2', originalTransactionId: 'apple-orig-1',
    productId: 'heituz.sub.plus.monthly', purchaseDate: nowMs, expiresDate: nowMs + 60 * 86_400_000, environment: 'Sandbox',
  }, chain.leafKey, chain.x5c);
  const renewNotif = signEs256Jws({ notificationType: 'DID_RENEW', data: { bundleId: 'com.heituz.app', signedTransactionInfo: renewTx } }, chain.leafKey, chain.x5c);
  const notif1 = await fetch(`${server.base}/v1/store/notifications/apple`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ signedPayload: renewNotif }),
  });
  assert.equal(notif1.status, 200);
  assert.equal((await notif1.json() as { applied: string }).applied, 'granted');
  assert.equal(wallet.balance(login.accountId).available, 205); // 65 + 140

  const refundNotif = signEs256Jws({ notificationType: 'REFUND', data: { bundleId: 'com.heituz.app', signedTransactionInfo: renewTx } }, chain.leafKey, chain.x5c);
  const notif2 = await fetch(`${server.base}/v1/store/notifications/apple`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ signedPayload: refundNotif }),
  });
  assert.equal(notif2.status, 200);
  assert.equal((await notif2.json() as { applied: string }).applied, 'refunded');
  assert.equal(wallet.balance(login.accountId).available, 65);
  assert.equal(iap.activeSubscription(login.accountId), null);
});

test('Google Play verifier caches OAuth2 token, verifies packs/subscriptions, and handles RTDN webhooks', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-play-iap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const nowMs = Date.now();
  let tokenCalls = 0;
  let subState = 'SUBSCRIPTION_STATE_ACTIVE';

  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://oauth2.googleapis.com/token') {
      tokenCalls++;
      return new Response(JSON.stringify({ access_token: 'play-tok-1', expires_in: 3600 }), { status: 200 });
    }
    if (url.includes('/purchases/products/')) {
      return new Response(JSON.stringify({ orderId: 'GPA.pack-1', purchaseState: 0, purchaseTimeMillis: String(nowMs), purchaseType: 0 }), { status: 200 });
    }
    if (url.includes('/purchases/subscriptionsv2/')) {
      return new Response(JSON.stringify({
        latestOrderId: 'GPA.sub-1',
        subscriptionState: subState,
        startTime: new Date(nowMs).toISOString(),
        testPurchase: {},
        lineItems: [{ productId: 'heituz.sub.starter.monthly', expiryTime: new Date(nowMs + 30 * 86_400_000).toISOString() }],
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const play = createPlayStoreVerifier({
    packageName: 'com.heituz.app',
    serviceAccount: { client_email: 'iap@test.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), token_uri: 'https://oauth2.googleapis.com/token' },
    now: () => nowMs,
    fetchImpl: mockFetch,
  });

  const packTx = await play.verify({ store: 'play', productId: 'heituz.pack.10', transactionId: 'GPA.pack-1', receiptData: 'tok-pack-1' });
  assert.equal(packTx.status, 'purchased');
  assert.equal(packTx.environment, 'sandbox');
  assert.equal(tokenCalls, 1);

  const subTx = await play.verify({ store: 'play', productId: 'heituz.sub.starter.monthly', transactionId: 'GPA.sub-1', receiptData: 'tok-sub-1' });
  assert.equal(subTx.status, 'purchased');
  assert.equal(tokenCalls, 1); // cached!

  // Wire RTDN webhook
  const idp = await fakeIdp(() => nowMs);
  t.after(async () => idp.close());
  const db = new Database(join(dir, 'cloud.db'));
  const store = createCloudStore(db);
  const auth = createCloudAuth(store, idp.config, () => nowMs);
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86_400_000, now: () => nowMs });
  const iap = createMobileIapService({ store, wallet, verifier: createCompositeStoreVerifier({ play }), now: () => nowMs });
  const app = createCloudApp(auth, mounted => mountMobileIapRoutes(mounted, auth, wallet, iap, { play, playRtdnToken: 'rtdn-secret-1' }), { now: () => nowMs, ready: () => store.ready() });
  const server = await listenCloud(app);
  t.after(async () => { await server.close(); db.close(); });

  const login = await loginToCloud(server.base, async url => { assert.equal((await fetch(url)).status, 200); }, AbortSignal.timeout(5000));
  const subVerify = await fetch(`${server.base}/v1/store/verify`, {
    method: 'POST',
    headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ store: 'play', productId: 'heituz.sub.starter.monthly', transactionId: 'GPA.sub-1', receiptData: 'tok-sub-1' }),
  });
  assert.equal(subVerify.status, 200);
  assert.equal(wallet.balance(login.accountId).available, 65);

  const rtdnBody = {
    message: {
      data: Buffer.from(JSON.stringify({
        packageName: 'com.heituz.app',
        subscriptionNotification: { subscriptionId: 'heituz.sub.starter.monthly', purchaseToken: 'tok-sub-1', notificationType: 12 },
      })).toString('base64'),
    },
  };

  // Unauthorized RTDN rejected
  const badRtdn = await fetch(`${server.base}/v1/store/notifications/play`, {
    method: 'POST', headers: { authorization: 'Bearer wrong', 'content-type': 'application/json' }, body: JSON.stringify(rtdnBody),
  });
  assert.equal(badRtdn.status, 401);

  // Revoked RTDN revokes credits & subscription
  subState = 'SUBSCRIPTION_STATE_REVOKED';
  const okRtdn = await fetch(`${server.base}/v1/store/notifications/play?token=rtdn-secret-1`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(rtdnBody),
  });
  assert.equal(okRtdn.status, 200);
  assert.equal((await okRtdn.json() as { applied: string }).applied, 'refunded');
  assert.equal(wallet.balance(login.accountId).available, 0);
  assert.equal(iap.activeSubscription(login.accountId), null);
});
