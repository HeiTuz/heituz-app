import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { STORE_CATALOG } from '../shared/cloud/storeCatalog.ts';
import { createCloudApp } from '../cloud/app.ts';
import { createCloudAuth } from '../cloud/auth.ts';
import { createMobileIapService } from '../cloud/billing/mobileIap.ts';
import { mountMobileIapRoutes } from '../cloud/billing/mobileIapRoutes.ts';
import type { StoreReceiptVerifier, VerifiedStoreTransaction } from '../cloud/billing/storeVerifier.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';
import { loginToCloud } from '../lib/cloud/login.ts';
import { fakeIdp, listenCloud } from './_cloudFixtures.ts';

function fakeStoreVerifier(receipts: Map<string, VerifiedStoreTransaction>): StoreReceiptVerifier {
  return {
    async verify(input) {
      const hit = receipts.get(`${input.store}:${input.transactionId}`);
      if (!hit) throw new Error('RECEIPT_NOT_FOUND');
      return hit;
    },
  };
}

test('mobile IAP catalog, idempotent grant, upgrade, cross-store duplicate guard, cross-account guard, refund, restore, and account deletion preservation', async (t) => {
  let nowMs = Date.parse('2026-12-03T10:00:00+09:00');
  const dir = mkdtempSync(join(tmpdir(), 'cloud-mobile-iap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

  const idp = await fakeIdp(() => nowMs);
  t.after(async () => idp.close());

  const db = new Database(join(dir, 'cloud.db'));
  const store = createCloudStore(db);
  const auth = createCloudAuth(store, idp.config, () => nowMs);
  const wallet = createWallet(store, { compensationTtlMs: 30 * 86_400_000, now: () => nowMs });
  const receipts = new Map<string, VerifiedStoreTransaction>();
  const mobileIap = createMobileIapService({
    store,
    wallet,
    verifier: fakeStoreVerifier(receipts),
    now: () => nowMs,
  });
  const app = createCloudApp(auth, mounted => {
    mountMobileIapRoutes(mounted, auth, wallet, mobileIap);
  }, { now: () => nowMs, ready: () => store.ready() });
  const server = await listenCloud(app);
  t.after(async () => {
    await server.close();
    db.close();
  });

  const loginAs = async (sub: string) => {
    idp.tweaks.sub = sub;
    return loginToCloud(
      server.base,
      async url => { assert.equal((await fetch(url)).status, 200); },
      AbortSignal.timeout(5000),
    );
  };

  // 1. Official catalog has 7 SKUs matching pricing doc
  const catRes = await fetch(`${server.base}/v1/store/catalog`);
  assert.equal(catRes.status, 200);
  const catBody = await catRes.json() as { products: typeof STORE_CATALOG };
  assert.equal(catBody.products.length, 7);

  const user1 = await loginAs('user-1');
  const user2 = await loginAs('user-2');

  // 2. Consumable pack verify + duplicate resend -> granted once
  receipts.set('app_store:tx-pack-10', {
    store: 'app_store', productId: 'heituz.pack.10', transactionId: 'tx-pack-10', originalTransactionId: 'tx-pack-10',
    status: 'purchased', purchasedAt: nowMs, expiresAt: null, environment: 'sandbox',
  });
  const verifyPack1 = await fetch(`${server.base}/v1/store/verify`, {
    method: 'POST',
    headers: { authorization: `Bearer ${user1.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ store: 'app_store', productId: 'heituz.pack.10', transactionId: 'tx-pack-10', receiptData: 'r1' }),
  });
  assert.equal(verifyPack1.status, 200);
  const p1 = await verifyPack1.json() as { replayed: boolean; balance: { available: number } };
  assert.equal(p1.replayed, false);
  assert.equal(p1.balance.available, 10);

  const verifyPackReplay = await fetch(`${server.base}/v1/store/verify`, {
    method: 'POST',
    headers: { authorization: `Bearer ${user1.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ store: 'app_store', productId: 'heituz.pack.10', transactionId: 'tx-pack-10', receiptData: 'r1' }),
  });
  const p1Replay = await verifyPackReplay.json() as { replayed: boolean; balance: { available: number } };
  assert.equal(p1Replay.replayed, true);
  assert.equal(p1Replay.balance.available, 10);

  // 3. Cross-account replay rejected with 409
  const crossAccountRes = await fetch(`${server.base}/v1/store/verify`, {
    method: 'POST',
    headers: { authorization: `Bearer ${user2.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ store: 'app_store', productId: 'heituz.pack.10', transactionId: 'tx-pack-10', receiptData: 'r1' }),
  });
  assert.equal(crossAccountRes.status, 409);
  assert.equal((await crossAccountRes.json() as { code: string }).code, 'STORE_TRANSACTION_OWNED_BY_OTHER');

  // 4. Subscription starter -> upgrade plus -> cross-store duplicate blocked
  const monthMs = 30 * 86_400_000;
  receipts.set('app_store:tx-sub-1', {
    store: 'app_store', productId: 'heituz.sub.starter.monthly', transactionId: 'tx-sub-1', originalTransactionId: 'orig-sub-1',
    status: 'purchased', purchasedAt: nowMs, expiresAt: nowMs + monthMs, environment: 'sandbox',
  });
  const sub1 = await fetch(`${server.base}/v1/store/verify`, {
    method: 'POST',
    headers: { authorization: `Bearer ${user1.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ store: 'app_store', productId: 'heituz.sub.starter.monthly', transactionId: 'tx-sub-1', receiptData: 'r-sub-1' }),
  });
  assert.equal(sub1.status, 200);
  assert.equal((await sub1.json() as { balance: { available: number } }).balance.available, 75); // 10 + 65

  receipts.set('play:tx-play-dup', {
    store: 'play', productId: 'heituz.sub.plus.monthly', transactionId: 'tx-play-dup', originalTransactionId: 'play-orig-1',
    status: 'purchased', purchasedAt: nowMs, expiresAt: nowMs + monthMs, environment: 'sandbox',
  });
  const dupStore = await fetch(`${server.base}/v1/store/verify`, {
    method: 'POST',
    headers: { authorization: `Bearer ${user1.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ store: 'play', productId: 'heituz.sub.plus.monthly', transactionId: 'tx-play-dup', receiptData: 'r-dup' }),
  });
  assert.equal(dupStore.status, 409);
  assert.equal((await dupStore.json() as { code: string }).code, 'STORE_DUPLICATE_SUBSCRIPTION');

  // 5. Restore picks up missed renewal + skips other user's receipt cleanly
  receipts.set('app_store:tx-sub-2', {
    store: 'app_store', productId: 'heituz.sub.plus.monthly', transactionId: 'tx-sub-2', originalTransactionId: 'orig-sub-1',
    status: 'renewed', purchasedAt: nowMs + 1000, expiresAt: nowMs + 2 * monthMs, environment: 'sandbox',
  });
  receipts.set('app_store:tx-user2-pack', {
    store: 'app_store', productId: 'heituz.pack.30', transactionId: 'tx-user2-pack', originalTransactionId: 'tx-user2-pack',
    status: 'purchased', purchasedAt: nowMs, expiresAt: null, environment: 'sandbox',
  });
  await fetch(`${server.base}/v1/store/verify`, {
    method: 'POST',
    headers: { authorization: `Bearer ${user2.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ store: 'app_store', productId: 'heituz.pack.30', transactionId: 'tx-user2-pack', receiptData: 'r-u2' }),
  });
  const restoreRes = await fetch(`${server.base}/v1/store/restore`, {
    method: 'POST',
    headers: { authorization: `Bearer ${user1.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      store: 'app_store',
      receipts: [
        { productId: 'heituz.pack.10', transactionId: 'tx-pack-10', receiptData: 'r1' },
        { productId: 'heituz.sub.plus.monthly', transactionId: 'tx-sub-2', receiptData: 'r-sub-2' },
        { productId: 'heituz.pack.30', transactionId: 'tx-user2-pack', receiptData: 'r-u2' },
      ],
    }),
  });
  assert.equal(restoreRes.status, 200);
  const restored = await restoreRes.json() as {
    restoredCount: number; newlyGrantedCount: number; skippedOtherOwner: number;
    subscription: { tier: string; status: string }; balance: { available: number };
  };
  assert.equal(restored.restoredCount, 1);
  assert.equal(restored.newlyGrantedCount, 1);
  assert.equal(restored.skippedOtherOwner, 1);
  assert.equal(restored.subscription.tier, 'plus');
  assert.equal(restored.balance.available, 215); // 75 + 140

  // 6. Refund revokes remaining credits & marks subscription revoked
  const refunded = mobileIap.processRefund('app_store', 'tx-sub-2', 'apple-refund');
  assert.equal(refunded.status, 'refunded');
  assert.equal(refunded.revokedCredits, 140);
  assert.equal(wallet.balance(user1.accountId).available, 75);
  assert.equal(mobileIap.activeSubscription(user1.accountId), null);

  // 7. Account deletion preserves mobile IAP records for audit/billing compliance
  const del = await auth.deleteAccount(user1.accountId);
  assert.ok(del.preservedPaymentRecords >= 4); // 3 purchases + 1 subscription
});
