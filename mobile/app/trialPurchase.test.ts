import assert from 'node:assert/strict';
import { test } from 'node:test';
import { packs, purchaseOptions, trialPurchase, type Store } from './trialPurchase';

for (const store of ['app_store', 'play'] as const) {
  test(`${store} 미구독자는 최고 단계부터 보고 이 스토어에서 시험 구독한다`, () => {
    const wallet = { credits: 10, subscription: undefined };
    assert.deepEqual(purchaseOptions(undefined, store).subscriptions.map((p) => p.id), ['pro', 'plus', 'starter']);
    const paid = trialPurchase(wallet, store, 'pro');
    assert.deepEqual(paid, { credits: 860, subscription: { channel: store, tier: 'pro' } });
    assert.equal(trialPurchase(paid, store, 'starter'), paid);
  });

  test(`${store}에서 다른 경로 구독은 중복 구매를 막고 단품만 지급한다`, () => {
    const other: Store = store === 'play' ? 'app_store' : 'play';
    for (const channel of ['web', other] as const) {
      const wallet = { credits: 12, subscription: { channel, tier: 'starter' as const } };
      assert.deepEqual(purchaseOptions(wallet.subscription, store), { external: true, subscriptions: [] });
      for (const tier of ['starter', 'plus', 'pro']) assert.equal(trialPurchase(wallet, store, tier), wallet);
      for (const pack of packs) {
        const paid = trialPurchase(wallet, store, pack.id);
        assert.equal(paid.credits, 12 + pack.credit);
        assert.equal(paid.subscription, wallet.subscription);
      }
    }
  });
}
