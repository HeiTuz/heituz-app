import { Platform } from 'react-native';
import { NitroModules, type HybridObject } from 'react-native-nitro-modules';
import type { StoreCatalogProduct, StoreChannel, StoreSubscriptionTier } from '../../shared/cloud/storeCatalog';
import { formatNumber, type AppLocale } from './i18nCore';
import { fetchStoreCatalog, fetchStoreSubscription, restoreStorePurchases, verifyStorePurchase } from './localCloud';

export interface StoreBillingBridge extends HybridObject<{ android: 'c++'; ios: 'c++' }> {
  fetchProducts(productIdsJson: string): Promise<string>;
  purchase(productId: string): Promise<string>;
  finishTransaction(payloadJson: string): Promise<void>;
  restorePurchases(): Promise<string>;
}

export type StoreBillingNativeClient = Pick<
  StoreBillingBridge,
  'fetchProducts' | 'purchase' | 'finishTransaction' | 'restorePurchases'
>;

export type StoreProductDisplay = StoreCatalogProduct & {
  readonly displayPrice: string;
  readonly hasNativePrice: boolean;
};

export type NativePurchasePayload = {
  readonly productId: string;
  readonly transactionId: string;
  readonly receiptData: string;
  readonly store?: StoreChannel;
  readonly kind?: 'subscription' | 'pack';
};

export type StorePurchaseOutcome = {
  readonly balance: number;
  readonly replayed: boolean;
  readonly productId: string;
  readonly transactionId: string;
};

export type StoreRestoreOutcome = {
  readonly restoredCount: number;
  readonly newlyGrantedCount: number;
  readonly balance: number;
  readonly tier: StoreSubscriptionTier | null;
};

export type StoreBillingDeps = {
  bridge?: StoreBillingNativeClient | null;
  store?: StoreChannel;
  locale?: AppLocale;
  catalog?: ReadonlyArray<StoreCatalogProduct>;
  fetchCatalog?: typeof fetchStoreCatalog;
  verifyPurchase?: typeof verifyStorePurchase;
  restorePurchases?: typeof restoreStorePurchases;
  fetchSubscription?: typeof fetchStoreSubscription;
};

export const DEFAULT_REMOTE_STORE_CATALOG: ReadonlyArray<StoreCatalogProduct> = [
  { id: 'heituz.sub.starter.monthly', kind: 'subscription', tier: 'starter', credits: 65, priceKrw: 7500, priceUsdCents: 499 },
  { id: 'heituz.sub.plus.monthly', kind: 'subscription', tier: 'plus', credits: 140, priceKrw: 15000, priceUsdCents: 999 },
  { id: 'heituz.sub.pro.monthly', kind: 'subscription', tier: 'pro', credits: 440, priceKrw: 45000, priceUsdCents: 2999 },
  { id: 'heituz.pack.10', kind: 'pack', credits: 10, priceKrw: 1500, priceUsdCents: 99 },
  { id: 'heituz.pack.30', kind: 'pack', credits: 30, priceKrw: 4400, priceUsdCents: 299 },
  { id: 'heituz.pack.100', kind: 'pack', credits: 100, priceKrw: 13500, priceUsdCents: 899 },
  { id: 'heituz.pack.300', kind: 'pack', credits: 300, priceKrw: 37500, priceUsdCents: 2499 },
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isSubscriptionTier(value: unknown): value is StoreSubscriptionTier {
  return value === 'starter' || value === 'plus' || value === 'pro';
}

function isStoreChannel(value: unknown): value is StoreChannel {
  return value === 'app_store' || value === 'play';
}

function isProductKind(value: unknown): value is 'subscription' | 'pack' {
  return value === 'subscription' || value === 'pack';
}

export function formatFallbackPrice(
  product: Pick<StoreCatalogProduct, 'priceKrw' | 'priceUsdCents'>,
  locale: AppLocale = 'ko',
): string {
  if (locale === 'ko') return `₩${formatNumber('ko', product.priceKrw)}`;
  return `$${(product.priceUsdCents / 100).toFixed(2)}`;
}

function extractNativePriceMap(nativeProductsJson: string | null | undefined): Map<string, string> {
  const prices = new Map<string, string>();
  if (!nativeProductsJson || !nativeProductsJson.trim()) return prices;
  let parsed: unknown;
  try {
    parsed = JSON.parse(nativeProductsJson);
  } catch {
    return prices;
  }
  const list = Array.isArray(parsed) ? parsed : asRecord(parsed)?.products;
  if (!Array.isArray(list)) return prices;
  for (const item of list) {
    const obj = asRecord(item);
    if (!obj) continue;
    const id = nonEmptyString(obj.id) ?? nonEmptyString(obj.productId);
    const displayPrice = nonEmptyString(obj.displayPrice) ?? nonEmptyString(obj.formattedPrice) ?? nonEmptyString(obj.localizedPrice);
    if (id && displayPrice) prices.set(id, displayPrice);
  }
  return prices;
}

export function mergeCatalogWithNativePrices(
  catalog: ReadonlyArray<StoreCatalogProduct>,
  nativeProductsJson: string | null | undefined,
  locale: AppLocale = 'ko',
): StoreProductDisplay[] {
  const nativePrices = extractNativePriceMap(nativeProductsJson);
  return catalog.map((product) => {
    const nativePrice = nativePrices.get(product.id);
    return {
      ...product,
      displayPrice: nativePrice ?? formatFallbackPrice(product, locale),
      hasNativePrice: Boolean(nativePrice),
    };
  });
}

function parsePurchaseRecord(obj: Record<string, unknown>): NativePurchasePayload {
  if (obj.cancelled === true || obj.status === 'cancelled') throw new Error('STORE_PURCHASE_CANCELLED');
  if (obj.pending === true || obj.status === 'pending') throw new Error('STORE_PURCHASE_PENDING');
  const productId = nonEmptyString(obj.productId) ?? nonEmptyString(obj.id);
  const receiptData = nonEmptyString(obj.receiptData) ?? nonEmptyString(obj.purchaseToken) ?? nonEmptyString(obj.jwsRepresentation);
  const transactionId = nonEmptyString(obj.transactionId) ?? nonEmptyString(obj.orderId) ?? receiptData;
  if (!productId || !transactionId || !receiptData) throw new Error('STORE_RECEIPT_INVALID');
  return {
    productId,
    transactionId,
    receiptData,
    ...(isStoreChannel(obj.store) ? { store: obj.store } : {}),
    ...(isProductKind(obj.kind) ? { kind: obj.kind } : {}),
  };
}

export function parseNativePurchase(raw: string): NativePurchasePayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('STORE_RECEIPT_INVALID');
  }
  const obj = asRecord(parsed);
  if (!obj) throw new Error('STORE_RECEIPT_INVALID');
  return parsePurchaseRecord(obj);
}

export function parseNativeRestore(raw: string): NativePurchasePayload[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('STORE_RECEIPT_INVALID');
  }
  const list = Array.isArray(parsed) ? parsed : (asRecord(parsed)?.receipts ?? asRecord(parsed)?.purchases);
  if (!Array.isArray(list)) throw new Error('STORE_RECEIPT_INVALID');
  return list.map((item) => {
    const obj = asRecord(item);
    if (!obj) throw new Error('STORE_RECEIPT_INVALID');
    return parsePurchaseRecord(obj);
  });
}

function resolveBillingBridge(deps?: StoreBillingDeps): StoreBillingNativeClient | null {
  if (deps && 'bridge' in deps) return deps.bridge ?? null;
  try {
    if (typeof NitroModules?.hasHybridObject !== 'function' || !NitroModules.hasHybridObject('HeiTuzStoreBilling')) {
      return null;
    }
    return NitroModules.createHybridObject<StoreBillingBridge>('HeiTuzStoreBilling');
  } catch {
    return null;
  }
}

function resolveStoreChannel(deps?: StoreBillingDeps): StoreChannel {
  if (deps?.store) return deps.store;
  return Platform.OS === 'ios' ? 'app_store' : 'play';
}

function normalizeServerCatalog(
  rawProducts: ReadonlyArray<{ id: string; kind: 'subscription' | 'pack'; tier?: string; credits: number; priceKrw: number; priceUsdCents: number }>,
): StoreCatalogProduct[] {
  const result: StoreCatalogProduct[] = [];
  for (const item of rawProducts) {
    if (!item.id || !isProductKind(item.kind) || !Number.isFinite(item.credits)) continue;
    if (item.kind === 'subscription' && !isSubscriptionTier(item.tier)) continue;
    result.push({
      id: item.id,
      kind: item.kind,
      ...(item.kind === 'subscription' && isSubscriptionTier(item.tier) ? { tier: item.tier } : {}),
      credits: item.credits,
      priceKrw: item.priceKrw,
      priceUsdCents: item.priceUsdCents,
    });
  }
  return result.length > 0 ? result : [...DEFAULT_REMOTE_STORE_CATALOG];
}

function inferProductKind(productId: string, explicitKind?: 'subscription' | 'pack', catalog?: ReadonlyArray<StoreCatalogProduct>) {
  if (explicitKind) return explicitKind;
  const hit = (catalog ?? DEFAULT_REMOTE_STORE_CATALOG).find((item) => item.id === productId);
  if (hit) return hit.kind;
  return productId.includes('.sub.') ? 'subscription' : 'pack';
}

export async function loadStoreProducts(deps?: StoreBillingDeps): Promise<StoreProductDisplay[]> {
  const locale = deps?.locale ?? 'ko';
  const fetchCatalogFn = deps?.fetchCatalog ?? fetchStoreCatalog;
  let catalog: ReadonlyArray<StoreCatalogProduct> = deps?.catalog ?? DEFAULT_REMOTE_STORE_CATALOG;
  if (!deps?.catalog) {
    try {
      const serverCatalog = await fetchCatalogFn();
      catalog = normalizeServerCatalog(serverCatalog.products);
    } catch {
      catalog = DEFAULT_REMOTE_STORE_CATALOG;
    }
  }
  const bridge = resolveBillingBridge(deps);
  if (!bridge) return mergeCatalogWithNativePrices(catalog, null, locale);
  const nativeJson = await bridge.fetchProducts(JSON.stringify(catalog.map((item) => item.id))).catch(() => null);
  return mergeCatalogWithNativePrices(catalog, nativeJson, locale);
}

/** 스토어 결제 후 서버 검증이 성공한 경우에만 finishTransaction을 호출해 미지급 소진을 막는다. */
export async function purchaseStoreProduct(
  token: string,
  productId: string,
  deps?: StoreBillingDeps,
): Promise<StorePurchaseOutcome> {
  const bridge = resolveBillingBridge(deps);
  if (!bridge) throw new Error('STORE_BILLING_UNAVAILABLE');
  const rawPurchase = await bridge.purchase(productId);
  const purchase = parseNativePurchase(rawPurchase);
  const store = purchase.store ?? resolveStoreChannel(deps);
  const verifyFn = deps?.verifyPurchase ?? verifyStorePurchase;
  const res = await verifyFn(token, {
    store,
    productId: purchase.productId,
    transactionId: purchase.transactionId,
    receiptData: purchase.receiptData,
  });
  const kind = inferProductKind(purchase.productId, purchase.kind, deps?.catalog);
  await bridge.finishTransaction(JSON.stringify({
    transactionId: purchase.transactionId,
    receiptData: purchase.receiptData,
    kind,
  })).catch(() => undefined);
  return {
    balance: res.balance.available,
    replayed: res.replayed,
    productId: purchase.productId,
    transactionId: purchase.transactionId,
  };
}

export async function restoreStorePurchasesNative(
  token: string,
  deps?: StoreBillingDeps,
): Promise<StoreRestoreOutcome> {
  const bridge = resolveBillingBridge(deps);
  if (!bridge) throw new Error('STORE_BILLING_UNAVAILABLE');
  const rawRestore = await bridge.restorePurchases();
  const receipts = parseNativeRestore(rawRestore);
  const store = resolveStoreChannel(deps);
  let restoredCount = 0;
  let newlyGrantedCount = 0;
  if (receipts.length > 0) {
    const restoreFn = deps?.restorePurchases ?? restoreStorePurchases;
    const restoreRes = await restoreFn(token, {
      store,
      receipts: receipts.map((item) => ({
        productId: item.productId,
        transactionId: item.transactionId,
        receiptData: item.receiptData,
      })),
    });
    restoredCount = restoreRes.restoredCount;
    newlyGrantedCount = restoreRes.newlyGrantedCount;
    for (const item of receipts) {
      const kind = inferProductKind(item.productId, item.kind, deps?.catalog);
      await bridge.finishTransaction(JSON.stringify({
        transactionId: item.transactionId,
        receiptData: item.receiptData,
        kind,
      })).catch(() => undefined);
    }
  }
  const fetchSubFn = deps?.fetchSubscription ?? fetchStoreSubscription;
  const subRes = await fetchSubFn(token);
  const tier = subRes.subscription?.status === 'active' ? subRes.subscription.tier : null;
  return { restoredCount, newlyGrantedCount, balance: subRes.balance.available, tier };
}
