import { z } from 'zod';
import {
  findStoreProduct,
  storeChannelSchema,
  storeRestoreRequestSchema,
  storeSubscriptionTierSchema,
  storeVerifyRequestSchema,
  type StoreCatalogProduct,
  type StoreChannel,
} from '../../shared/cloud/storeCatalog.js';
import { CloudError } from '../errors.js';
import type { CloudStore } from '../store.js';
import type { CloudWallet } from '../wallet.js';
import type { StoreReceiptVerifier, VerifiedStoreTransaction } from './storeVerifier.js';

export const STORE_PURCHASE_SCOPE = 'store-purchase';
export const STORE_SUBSCRIPTION_SCOPE = 'store-subscription';
export const STORE_SUB_OWNER_SCOPE = 'store-sub-owner';
export const PACK_EXPIRY_MS = 10 * 365 * 86400_000;

export const storePurchaseSchema = z.object({
  key: z.string(),
  store: storeChannelSchema,
  accountId: z.string(),
  productId: z.string(),
  kind: z.enum(['subscription', 'pack']),
  transactionId: z.string(),
  originalTransactionId: z.string(),
  credits: z.number().int().positive(),
  priceKrw: z.number().int().nonnegative(),
  status: z.enum(['granted', 'refunded']),
  grantIdempotencyKey: z.string(),
  environment: z.enum(['sandbox', 'production']),
  purchasedAt: z.number(),
  grantedAt: z.number(),
  expiresAt: z.number(),
  refundedAt: z.number().nullable(),
  refundReason: z.string().nullable(),
  revokedCredits: z.number().int().nonnegative(),
  unrecoveredCredits: z.number().int().nonnegative(),
});
export type StorePurchaseRecord = z.infer<typeof storePurchaseSchema>;

export const storeSubscriptionSchema = z.object({
  accountId: z.string(),
  store: storeChannelSchema,
  tier: storeSubscriptionTierSchema,
  productId: z.string(),
  originalTransactionId: z.string(),
  latestTransactionId: z.string(),
  status: z.enum(['active', 'expired', 'revoked']),
  expiresAt: z.number(),
  updatedAt: z.number(),
});
export type StoreSubscriptionRecord = z.infer<typeof storeSubscriptionSchema>;

export const storePurchaseKey = (store: StoreChannel, transactionId: string) => `${store}:${transactionId}`;
export const storeSubOwnerKey = (store: StoreChannel, originalTransactionId: string) => `${store}:${originalTransactionId}`;
const grantKeyFor = (store: StoreChannel, transactionId: string) => `store-iap:${store}:${transactionId}`;

export interface MobileIapDeps {
  readonly store: CloudStore;
  readonly wallet: CloudWallet;
  readonly verifier: StoreReceiptVerifier;
  readonly now?: () => number;
  readonly isActiveWebSubscriber?: (accountId: string) => boolean;
}

function assertVerifiedMatchesInput(
  input: z.infer<typeof storeVerifyRequestSchema>,
  verified: VerifiedStoreTransaction,
): StoreCatalogProduct {
  if (verified.store !== input.store || verified.productId !== input.productId || verified.transactionId !== input.transactionId) {
    throw new CloudError('STORE_RECEIPT_MISMATCH', 400);
  }
  const product = findStoreProduct(verified.productId);
  if (!product) throw new CloudError('STORE_PRODUCT_UNKNOWN', 400);
  return product;
}

function assertSubscriptionEligible(
  deps: { store: CloudStore; now: () => number; isActiveWebSubscriber?: ((accountId: string) => boolean) | undefined },
  accountId: string,
  verified: VerifiedStoreTransaction,
) {
  if (verified.expiresAt === null || verified.expiresAt <= deps.now()) {
    throw new CloudError('STORE_SUBSCRIPTION_EXPIRED', 409);
  }
  const ownerKey = storeSubOwnerKey(verified.store, verified.originalTransactionId);
  const owner = deps.store.get(STORE_SUB_OWNER_SCOPE, ownerKey, z.string());
  if (owner && owner !== accountId) throw new CloudError('STORE_SUBSCRIPTION_OWNED_BY_OTHER', 409);
  const existing = deps.store.get(STORE_SUBSCRIPTION_SCOPE, accountId, storeSubscriptionSchema);
  if (existing && existing.status === 'active' && existing.expiresAt > deps.now() && existing.store !== verified.store) {
    throw new CloudError('STORE_DUPLICATE_SUBSCRIPTION', 409);
  }
  if (deps.isActiveWebSubscriber?.(accountId)) {
    throw new CloudError('STORE_DUPLICATE_SUBSCRIPTION', 409);
  }
}

function grantNewPurchase(
  deps: { store: CloudStore; wallet: CloudWallet; now: () => number; isActiveWebSubscriber?: ((accountId: string) => boolean) | undefined },
  accountId: string,
  product: StoreCatalogProduct,
  verified: VerifiedStoreTransaction,
) {
  if (verified.status === 'refunded' || verified.status === 'revoked' || verified.status === 'expired') {
    throw new CloudError('STORE_TRANSACTION_NOT_GRANTABLE', 409);
  }
  if (product.kind === 'subscription') assertSubscriptionEligible(deps, accountId, verified);
  const at = deps.now();
  const expiresAt = product.kind === 'subscription' ? verified.expiresAt! : at + PACK_EXPIRY_MS;
  const grantIdempotencyKey = grantKeyFor(verified.store, verified.transactionId);
  deps.wallet.grant({
    accountId,
    source: product.kind === 'subscription' ? 'plan_cycle' : 'addon',
    reason: `store-iap:${verified.store}:${product.id}`,
    operatorId: null,
    amount: product.credits,
    expiresAt,
    idempotencyKey: grantIdempotencyKey,
  });
  const record: StorePurchaseRecord = {
    key: storePurchaseKey(verified.store, verified.transactionId),
    store: verified.store,
    accountId,
    productId: product.id,
    kind: product.kind,
    transactionId: verified.transactionId,
    originalTransactionId: verified.originalTransactionId,
    credits: product.credits,
    priceKrw: product.priceKrw,
    status: 'granted',
    grantIdempotencyKey,
    environment: verified.environment,
    purchasedAt: verified.purchasedAt,
    grantedAt: at,
    expiresAt,
    refundedAt: null,
    refundReason: null,
    revokedCredits: 0,
    unrecoveredCredits: 0,
  };
  deps.store.insert(STORE_PURCHASE_SCOPE, record.key, record);
  if (product.kind === 'subscription' && product.tier) {
    const sub: StoreSubscriptionRecord = {
      accountId,
      store: verified.store,
      tier: product.tier,
      productId: product.id,
      originalTransactionId: verified.originalTransactionId,
      latestTransactionId: verified.transactionId,
      status: 'active',
      expiresAt,
      updatedAt: at,
    };
    deps.store.put(STORE_SUBSCRIPTION_SCOPE, accountId, sub);
    deps.store.put(STORE_SUB_OWNER_SCOPE, storeSubOwnerKey(verified.store, verified.originalTransactionId), accountId);
  }
  return record;
}

function revokePurchaseInternal(
  store: CloudStore,
  wallet: CloudWallet,
  now: () => number,
  purchase: StorePurchaseRecord,
  reason: string,
): StorePurchaseRecord {
  if (purchase.status === 'refunded') return purchase;
  const at = now();
  const { revoked, unrecovered } = wallet.revoke(
    purchase.accountId,
    purchase.grantIdempotencyKey,
    `store-refund:${purchase.transactionId}`,
  );
  const updated: StorePurchaseRecord = {
    ...purchase,
    status: 'refunded',
    refundedAt: at,
    refundReason: reason,
    revokedCredits: revoked,
    unrecoveredCredits: unrecovered,
  };
  store.put(STORE_PURCHASE_SCOPE, purchase.key, updated);
  if (purchase.kind === 'subscription') {
    const sub = store.get(STORE_SUBSCRIPTION_SCOPE, purchase.accountId, storeSubscriptionSchema);
    if (sub && sub.latestTransactionId === purchase.transactionId) {
      store.put(STORE_SUBSCRIPTION_SCOPE, purchase.accountId, { ...sub, status: 'revoked', updatedAt: at });
    }
  }
  return updated;
}

function readActiveSubscription(store: CloudStore, accountId: string, now: () => number): StoreSubscriptionRecord | null {
  const sub = store.get(STORE_SUBSCRIPTION_SCOPE, accountId, storeSubscriptionSchema);
  if (!sub || sub.status !== 'active') return null;
  if (sub.expiresAt <= now()) {
    store.put(STORE_SUBSCRIPTION_SCOPE, accountId, { ...sub, status: 'expired', updatedAt: now() });
    return null;
  }
  return sub;
}

function applyTransactionInTx(
  deps: { store: CloudStore; wallet: CloudWallet; now: () => number; isActiveWebSubscriber?: ((accountId: string) => boolean) | undefined },
  accountId: string,
  product: StoreCatalogProduct,
  verified: VerifiedStoreTransaction,
) {
  const key = storePurchaseKey(verified.store, verified.transactionId);
  const existing = deps.store.get(STORE_PURCHASE_SCOPE, key, storePurchaseSchema);
  if (existing) {
    if (existing.accountId !== accountId) throw new CloudError('STORE_TRANSACTION_OWNED_BY_OTHER', 409);
    if ((verified.status === 'refunded' || verified.status === 'revoked') && existing.status !== 'refunded') {
      return { replayed: false, purchase: revokePurchaseInternal(deps.store, deps.wallet, deps.now, existing, verified.status) };
    }
    return { replayed: true, purchase: existing };
  }
  return { replayed: false, purchase: grantNewPurchase(deps, accountId, product, verified) };
}

export function createMobileIapService(rawDeps: MobileIapDeps) {
  const now = rawDeps.now ?? Date.now;
  const deps = { store: rawDeps.store, wallet: rawDeps.wallet, now, isActiveWebSubscriber: rawDeps.isActiveWebSubscriber };

  const activeSubscription = (accountId: string) =>
    deps.store.transaction(() => readActiveSubscription(deps.store, accountId, now));

  const listPurchases = (accountId: string) =>
    deps.store.listWhere(STORE_PURCHASE_SCOPE, 'accountId', [accountId], storePurchaseSchema)
      .sort((a, b) => b.grantedAt - a.grantedAt || a.key.localeCompare(b.key));

  const verifyAndGrant = async (accountId: string, rawBody: unknown) => {
    const input = storeVerifyRequestSchema.parse(rawBody);
    const verified = await rawDeps.verifier.verify(input);
    const product = assertVerifiedMatchesInput(input, verified);
    return deps.store.transaction(() => {
      const outcome = applyTransactionInTx(deps, accountId, product, verified);
      return {
        ...outcome,
        subscription: readActiveSubscription(deps.store, accountId, now),
        balance: deps.wallet.balance(accountId),
      };
    });
  };

  const restorePurchases = async (accountId: string, rawBody: unknown) => {
    const input = storeRestoreRequestSchema.parse(rawBody);
    const verifiedList: Array<{ product: StoreCatalogProduct; verified: VerifiedStoreTransaction }> = [];
    for (const item of input.receipts) {
      const fullInput = { store: input.store, ...item };
      const verified = await rawDeps.verifier.verify(fullInput);
      const product = assertVerifiedMatchesInput(fullInput, verified);
      verifiedList.push({ product, verified });
    }
    return deps.store.transaction(() => {
      let restoredCount = 0, newlyGrantedCount = 0, refundedCount = 0, skippedOtherOwner = 0;
      for (const { product, verified } of verifiedList) {
        try {
          const outcome = applyTransactionInTx(deps, accountId, product, verified);
          if (outcome.purchase.status === 'refunded') refundedCount++;
          else if (outcome.replayed) restoredCount++;
          else newlyGrantedCount++;
        } catch (error) {
          if (error instanceof CloudError && (error.code === 'STORE_TRANSACTION_OWNED_BY_OTHER' || error.code === 'STORE_SUBSCRIPTION_OWNED_BY_OTHER')) {
            skippedOtherOwner++;
            continue;
          }
          if (error instanceof CloudError && (error.code === 'STORE_TRANSACTION_NOT_GRANTABLE' || error.code === 'STORE_SUBSCRIPTION_EXPIRED')) {
            continue;
          }
          throw error;
        }
      }
      return {
        restoredCount,
        newlyGrantedCount,
        refundedCount,
        skippedOtherOwner,
        subscription: readActiveSubscription(deps.store, accountId, now),
        balance: deps.wallet.balance(accountId),
      };
    });
  };

  const processRefund = (store: StoreChannel, transactionId: string, reason = 'store-refund') =>
    deps.store.transaction(() => {
      const purchase = deps.store.get(STORE_PURCHASE_SCOPE, storePurchaseKey(store, transactionId), storePurchaseSchema);
      if (!purchase) throw new CloudError('STORE_PURCHASE_NOT_FOUND', 404);
      return revokePurchaseInternal(deps.store, deps.wallet, now, purchase, reason);
    });

  const applyVerifiedNotification = (verified: VerifiedStoreTransaction) =>
    deps.store.transaction((): { readonly applied: 'granted' | 'replayed' | 'refunded' | 'expired' | 'ignored'; readonly accountId: string | null } => {
      if (verified.status === 'refunded' || verified.status === 'revoked') {
        const direct = deps.store.get(STORE_PURCHASE_SCOPE, storePurchaseKey(verified.store, verified.transactionId), storePurchaseSchema);
        if (direct) {
          revokePurchaseInternal(deps.store, deps.wallet, now, direct, verified.status);
          return { applied: 'refunded', accountId: direct.accountId };
        }
        const owner = deps.store.get(STORE_SUB_OWNER_SCOPE, storeSubOwnerKey(verified.store, verified.originalTransactionId), z.string());
        if (!owner) return { applied: 'ignored', accountId: null };
        const sub = deps.store.get(STORE_SUBSCRIPTION_SCOPE, owner, storeSubscriptionSchema);
        if (sub) {
          const latest = deps.store.get(STORE_PURCHASE_SCOPE, storePurchaseKey(verified.store, sub.latestTransactionId), storePurchaseSchema);
          if (latest) revokePurchaseInternal(deps.store, deps.wallet, now, latest, verified.status);
          deps.store.put(STORE_SUBSCRIPTION_SCOPE, owner, { ...sub, status: 'revoked', updatedAt: now() });
        }
        return { applied: 'refunded', accountId: owner };
      }
      const owner = deps.store.get(STORE_SUB_OWNER_SCOPE, storeSubOwnerKey(verified.store, verified.originalTransactionId), z.string());
      if (!owner) return { applied: 'ignored', accountId: null };
      if (verified.status === 'expired') {
        const sub = deps.store.get(STORE_SUBSCRIPTION_SCOPE, owner, storeSubscriptionSchema);
        if (sub && sub.originalTransactionId === verified.originalTransactionId) {
          deps.store.put(STORE_SUBSCRIPTION_SCOPE, owner, { ...sub, status: 'expired', updatedAt: now() });
          return { applied: 'expired', accountId: owner };
        }
        return { applied: 'ignored', accountId: null };
      }
      const product = findStoreProduct(verified.productId);
      if (!product) return { applied: 'ignored', accountId: null };
      const outcome = applyTransactionInTx(deps, owner, product, verified);
      return { applied: outcome.replayed ? 'replayed' : 'granted', accountId: owner };
    });

  return { activeSubscription, listPurchases, verifyAndGrant, restorePurchases, processRefund, applyVerifiedNotification };
}
export type MobileIapService = ReturnType<typeof createMobileIapService>;
