export type PurchaseChannel = 'web' | 'app_store' | 'play';
export type Store = Exclude<PurchaseChannel, 'web'>;
export type Subscription = { channel: PurchaseChannel; tier: 'starter' | 'plus' | 'pro' };
export type TrialWallet = { credits: number; subscription?: Subscription };

const subscriptions = [
  { id: 'pro', credit: 850, label: '프로' },
  { id: 'plus', credit: 350, label: '플러스' },
  { id: 'starter', credit: 120, label: '스타터' },
] as const;

export const packs = [
  { id: 'small', credit: 100 },
  { id: 'medium', credit: 400 },
  { id: 'large', credit: 900 },
] as const;

export function purchaseOptions(subscription: Subscription | undefined, store: Store) {
  if (!subscription) return { subscriptions, external: false };
  if (subscription.channel !== store) return { subscriptions: [], external: true };
  const rank = subscriptions.findIndex((product) => product.id === subscription.tier);
  return { subscriptions: subscriptions.slice(Math.max(0, rank - 1), rank), external: false };
}

export function trialPurchase<T extends TrialWallet>(wallet: T, store: Store, id: string): Omit<T, "subscription"> & TrialWallet {
  const pack = packs.find((item) => item.id === id);
  if (pack) return { ...wallet, credits: wallet.credits + pack.credit };
  const upgrade = purchaseOptions(wallet.subscription, store).subscriptions.find((item) => item.id === id);
  if (!upgrade) return wallet;
  return { ...wallet, credits: wallet.credits + upgrade.credit, subscription: { channel: store, tier: upgrade.id } };
}
