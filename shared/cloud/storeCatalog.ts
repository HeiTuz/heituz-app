import { z } from 'zod';

export const storeChannelSchema = z.enum(['app_store', 'play']);
export type StoreChannel = z.infer<typeof storeChannelSchema>;

export const storeSubscriptionTierSchema = z.enum(['starter', 'plus', 'pro']);
export type StoreSubscriptionTier = z.infer<typeof storeSubscriptionTierSchema>;

export interface StoreCatalogProduct {
  readonly id: string;
  readonly kind: 'subscription' | 'pack';
  readonly tier?: StoreSubscriptionTier;
  readonly credits: number;
  readonly priceKrw: number;
  readonly priceUsdCents: number;
}

/**
 * 공식 모바일 스토어(App Store / Google Play) SKU 카탈로그.
 * 기준: 1크레딧 = Seedream 1회, 중소개발사 수수료 15% 기준.
 */
export const STORE_CATALOG: readonly StoreCatalogProduct[] = [
  { id: 'heituz.sub.starter.monthly', kind: 'subscription', tier: 'starter', credits: 65, priceKrw: 7500, priceUsdCents: 499 },
  { id: 'heituz.sub.plus.monthly', kind: 'subscription', tier: 'plus', credits: 140, priceKrw: 15000, priceUsdCents: 999 },
  { id: 'heituz.sub.pro.monthly', kind: 'subscription', tier: 'pro', credits: 440, priceKrw: 45000, priceUsdCents: 2999 },
  { id: 'heituz.pack.10', kind: 'pack', credits: 10, priceKrw: 1500, priceUsdCents: 99 },
  { id: 'heituz.pack.30', kind: 'pack', credits: 30, priceKrw: 4400, priceUsdCents: 299 },
  { id: 'heituz.pack.100', kind: 'pack', credits: 100, priceKrw: 13500, priceUsdCents: 899 },
  { id: 'heituz.pack.300', kind: 'pack', credits: 300, priceKrw: 37500, priceUsdCents: 2499 },
];

export function findStoreProduct(productId: string): StoreCatalogProduct | undefined {
  return STORE_CATALOG.find(item => item.id === productId);
}

export const storeVerifyRequestSchema = z.object({
  store: storeChannelSchema,
  productId: z.string().trim().min(1).max(120),
  transactionId: z.string().trim().min(1).max(200),
  receiptData: z.string().trim().min(1).max(65536),
}).strict();
export type StoreVerifyRequest = z.infer<typeof storeVerifyRequestSchema>;

export const storeRestoreRequestSchema = z.object({
  store: storeChannelSchema,
  receipts: z.array(z.object({
    productId: z.string().trim().min(1).max(120),
    transactionId: z.string().trim().min(1).max(200),
    receiptData: z.string().trim().min(1).max(65536),
  }).strict()).max(100),
}).strict();
export type StoreRestoreRequest = z.infer<typeof storeRestoreRequestSchema>;
