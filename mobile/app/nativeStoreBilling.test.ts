import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

type MockBilling = {
  fetchProducts: (idsJson: string) => Promise<string>;
  purchase: (productId: string) => Promise<string>;
  finishTransaction: (payloadJson: string) => Promise<void>;
  restorePurchases: () => Promise<string>;
};

const envState: { platform: 'ios' | 'android'; hasBridge: boolean; bridge: MockBilling | null } = {
  platform: 'ios',
  hasBridge: false,
  bridge: null,
};

const rnUrl = 'data:text/javascript,' + encodeURIComponent(
  'export const Platform = { get OS() { return globalThis.__billingEnv.platform; } };',
);
const nitroUrl = 'data:text/javascript,' + encodeURIComponent(
  'export const NitroModules = { hasHybridObject(n) { return n === "HeiTuzStoreBilling" && globalThis.__billingEnv.hasBridge; }, createHybridObject() { return globalThis.__billingEnv.bridge; } };',
);
const fetchUrl = 'data:text/javascript,' + encodeURIComponent('export async function fetch() { throw new Error("unexpected"); }');
const fsUrl = 'data:text/javascript,' + encodeURIComponent('export class Directory {} export class File { exists = false; } export const Paths = { document: "/tmp" };');
const engineUrl = 'data:text/javascript,' + encodeURIComponent('export async function cloudInputJpeg() { return ""; } export function writeEditMp4() { return ""; } export function writeEditPng() { return ""; }');

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react-native') return { url: rnUrl, shortCircuit: true };
    if (specifier === 'react-native-nitro-modules') return { url: nitroUrl, shortCircuit: true };
    if (specifier === 'expo/fetch') return { url: fetchUrl, shortCircuit: true };
    if (specifier === 'expo-file-system') return { url: fsUrl, shortCircuit: true };
    if (specifier.endsWith('/photoEngine') || specifier === './photoEngine') return { url: engineUrl, shortCircuit: true };
    return next(specifier, context);
  },
});

Object.defineProperty(globalThis, '__DEV__', { configurable: true, value: false });
Object.defineProperty(globalThis, '__billingEnv', { configurable: true, get: () => envState });

const {
  DEFAULT_REMOTE_STORE_CATALOG,
  formatFallbackPrice,
  loadStoreProducts,
  mergeCatalogWithNativePrices,
  parseNativePurchase,
  parseNativeRestore,
  purchaseStoreProduct,
  restoreStorePurchasesNative,
} = await import('./nativeStoreBilling');

test('기본 스토어 카탈로그 7개와 폴백 가격 포맷을 제공한다', () => {
  assert.equal(DEFAULT_REMOTE_STORE_CATALOG.length, 7);
  assert.equal(formatFallbackPrice({ priceKrw: 7500, priceUsdCents: 499 }, 'ko'), '₩7,500');
  assert.equal(formatFallbackPrice({ priceKrw: 7500, priceUsdCents: 499 }, 'en'), '$4.99');
  assert.equal(formatFallbackPrice({ priceKrw: 1500, priceUsdCents: 99 }, 'ja'), '$0.99');
});

test('mergeCatalogWithNativePrices는 네이티브 현지화 가격을 병합하고 깨진 JSON은 폴백으로 처리한다', () => {
  const merged = mergeCatalogWithNativePrices(
    DEFAULT_REMOTE_STORE_CATALOG,
    JSON.stringify([
      { id: 'heituz.sub.starter.monthly', displayPrice: '$4.99' },
      { productId: 'heituz.pack.10', formattedPrice: '¥160' },
    ]),
    'ko',
  );
  assert.equal(merged[0].displayPrice, '$4.99');
  assert.equal(merged[0].hasNativePrice, true);
  assert.equal(merged[3].displayPrice, '¥160');
  assert.equal(merged[3].hasNativePrice, true);
  assert.equal(merged[1].displayPrice, '₩15,000');
  assert.equal(merged[1].hasNativePrice, false);

  const fallback = mergeCatalogWithNativePrices(DEFAULT_REMOTE_STORE_CATALOG, 'not-json', 'en');
  assert.equal(fallback[0].displayPrice, '$4.99');
  assert.equal(fallback[0].hasNativePrice, false);
});

test('parseNativePurchase와 parseNativeRestore는 정상·취소·대기·손상 페이로드를 구분한다', () => {
  assert.deepEqual(
    parseNativePurchase(JSON.stringify({ productId: 'heituz.pack.10', orderId: 'ord-1', purchaseToken: 'ptok-1', store: 'play' })),
    { productId: 'heituz.pack.10', transactionId: 'ord-1', receiptData: 'ptok-1', store: 'play' },
  );
  assert.throws(() => parseNativePurchase(JSON.stringify({ cancelled: true })), /STORE_PURCHASE_CANCELLED/);
  assert.throws(() => parseNativePurchase(JSON.stringify({ status: 'pending' })), /STORE_PURCHASE_PENDING/);
  assert.throws(() => parseNativePurchase('bad-json'), /STORE_RECEIPT_INVALID/);
  assert.throws(() => parseNativePurchase(JSON.stringify({ productId: 'heituz.pack.10' })), /STORE_RECEIPT_INVALID/);

  assert.deepEqual(parseNativeRestore('[]'), []);
  assert.equal(parseNativeRestore(JSON.stringify({ receipts: [{ productId: 'heituz.pack.30', transactionId: 'tx-30', receiptData: 'r-30' }] })).length, 1);
  assert.throws(() => parseNativeRestore('not-json'), /STORE_RECEIPT_INVALID/);
});

test('loadStoreProducts는 서버 카탈로그 실패 시 기본 카탈로그로 폴백하고 네이티브 가격을 합친다', async () => {
  const products = await loadStoreProducts({
    locale: 'ko',
    fetchCatalog: async () => { throw new Error('CLOUD_TIMEOUT'); },
    bridge: {
      async fetchProducts(idsJson) {
        const ids = JSON.parse(idsJson) as string[];
        assert.equal(ids.length, 7);
        return JSON.stringify({ products: [{ id: 'heituz.pack.10', displayPrice: '₩1,500' }] });
      },
      async purchase() { return ''; },
      async finishTransaction() {},
      async restorePurchases() { return '[]'; },
    },
  });
  assert.equal(products.length, 7);
  assert.equal(products[3].displayPrice, '₩1,500');
  assert.equal(products[3].hasNativePrice, true);
  assert.equal(products[4].displayPrice, '₩4,400');
});

test('purchaseStoreProduct는 브리지 미지원 시 STORE_BILLING_UNAVAILABLE을 던지고 검증 성공 후에만 finishTransaction을 호출한다', async () => {
  envState.hasBridge = false;
  envState.bridge = null;
  await assert.rejects(() => purchaseStoreProduct('tok-1', 'heituz.pack.10'), /STORE_BILLING_UNAVAILABLE/);

  const events: string[] = [];
  const bridge: MockBilling = {
    async fetchProducts() { return '[]'; },
    async purchase(productId) {
      events.push(`purchase:${productId}`);
      return JSON.stringify({ productId, transactionId: 'tx-100', receiptData: 'jws-100' });
    },
    async finishTransaction(payloadJson) {
      events.push(`finish:${payloadJson}`);
    },
    async restorePurchases() { return '[]'; },
  };
  const outcome = await purchaseStoreProduct('tok-1', 'heituz.pack.10', {
    bridge,
    store: 'app_store',
    verifyPurchase: async (_token, body) => {
      events.push(`verify:${body.store}:${body.transactionId}`);
      return { replayed: false, balance: { available: 110 } };
    },
  });
  assert.deepEqual(outcome, { balance: 110, replayed: false, productId: 'heituz.pack.10', transactionId: 'tx-100' });
  assert.equal(events[0], 'purchase:heituz.pack.10');
  assert.equal(events[1], 'verify:app_store:tx-100');
  assert.deepEqual(JSON.parse(events[2].slice('finish:'.length)), { transactionId: 'tx-100', receiptData: 'jws-100', kind: 'pack' });
});

test('서버 영수증 검증이 실패하면 finishTransaction을 절대 호출하지 않는다', async () => {
  let finished = 0;
  await assert.rejects(
    () => purchaseStoreProduct('tok-1', 'heituz.sub.starter.monthly', {
      store: 'play',
      bridge: {
        async fetchProducts() { return '[]'; },
        async purchase(productId) { return JSON.stringify({ productId, transactionId: 'tx-bad', receiptData: 'tok-bad' }); },
        async finishTransaction() { finished += 1; },
        async restorePurchases() { return '[]'; },
      },
      verifyPurchase: async () => { throw new Error('STORE_RECEIPT_INVALID'); },
    }),
    /STORE_RECEIPT_INVALID/,
  );
  assert.equal(finished, 0);
});

test('검증 성공 뒤 finishTransaction 실패는 지급 완료 잔액 반환을 막지 않는다', async () => {
  const outcome = await purchaseStoreProduct('tok-1', 'heituz.pack.30', {
    store: 'app_store',
    bridge: {
      async fetchProducts() { return '[]'; },
      async purchase(productId) { return JSON.stringify({ productId, transactionId: 'tx-ok', receiptData: 'r-ok' }); },
      async finishTransaction() { throw new Error('transient storekit error'); },
      async restorePurchases() { return '[]'; },
    },
    verifyPurchase: async () => ({ replayed: true, balance: { available: 140 } }),
  });
  assert.equal(outcome.balance, 140);
  assert.equal(outcome.replayed, true);
});

test('restoreStorePurchasesNative는 빈 복원과 다건 복원·구독 상태 동기화를 처리한다', async () => {
  let restoreCalls = 0;
  const empty = await restoreStorePurchasesNative('tok-1', {
    store: 'app_store',
    bridge: {
      async fetchProducts() { return '[]'; },
      async purchase() { return ''; },
      async finishTransaction() {},
      async restorePurchases() { return '[]'; },
    },
    restorePurchases: async () => { restoreCalls += 1; return { restoredCount: 0, newlyGrantedCount: 0, balance: { available: 0 } }; },
    fetchSubscription: async () => ({ subscription: null, balance: { available: 12 } }),
  });
  assert.deepEqual(empty, { restoredCount: 0, newlyGrantedCount: 0, balance: 12, tier: null });
  assert.equal(restoreCalls, 0);

  const finishedIds: string[] = [];
  const full = await restoreStorePurchasesNative('tok-1', {
    store: 'play',
    bridge: {
      async fetchProducts() { return '[]'; },
      async purchase() { return ''; },
      async finishTransaction(json) {
        const parsed = JSON.parse(json) as { transactionId: string };
        finishedIds.push(parsed.transactionId);
        if (parsed.transactionId === 'tx-1') throw new Error('already finished');
      },
      async restorePurchases() {
        return JSON.stringify([
          { productId: 'heituz.pack.10', transactionId: 'tx-1', receiptData: 'r-1' },
          { productId: 'heituz.sub.plus.monthly', transactionId: 'tx-2', receiptData: 'r-2' },
        ]);
      },
    },
    restorePurchases: async (_token, body) => {
      assert.equal(body.store, 'play');
      assert.equal(body.receipts.length, 2);
      return { restoredCount: 1, newlyGrantedCount: 1, balance: { available: 162 } };
    },
    fetchSubscription: async () => ({
      subscription: { store: 'play', tier: 'plus', status: 'active', expiresAt: 9_999_999_999_999 },
      balance: { available: 162 },
    }),
  });
  assert.deepEqual(full, { restoredCount: 1, newlyGrantedCount: 1, balance: 162, tier: 'plus' });
  assert.deepEqual(finishedIds, ['tx-1', 'tx-2']);
});
