import assert from 'node:assert/strict';
import type test from 'node:test';
import Database from 'better-sqlite3';
import { FakeBilling } from '../cloud/fakeBilling.ts';
import { CloudPlans } from '../cloud/plans.ts';
import { addMonths, type PlanPolicy } from '../cloud/planSchema.ts';
import { createCloudStore } from '../cloud/store.ts';
import { createWallet } from '../cloud/wallet.ts';

export const DAY = 86_400_000;
export const T0 = Date.UTC(2026, 9, 14, 3, 0, 0);
/** 시험용 자리표시 정책이다. 제품 가격이 아니다(제품 값은 D7 실측 뒤 운영 설정으로 들어온다). */
export const testPolicy: PlanPolicy = {
  plans: [{ planId: 'plan-s', priceKrw: 10_000, grantCredits: 100 }, { planId: 'plan-l', priceKrw: 30_000, grantCredits: 400 }],
  addons: [{ addonId: 'pack', priceKrw: 5_000, credits: 40 }],
  retryDelaysMs: [1 * DAY, 3 * DAY, 5 * DAY], addonTtlMs: 60 * DAY, pendingTtlMs: 60 * 60_000, unconfirmedGraceMs: 10 * 60_000,
  checkoutOrigin: 'https://pay.example.test',
};
export const cycleStart = (anchor: number, index: number) => addMonths(anchor, index);

export function planFixture(t: test.TestContext, policy: PlanPolicy = testPolicy, db = new Database(':memory:')) {
  let time = T0;
  const store = createCloudStore(db), now = () => time;
  const wallet = createWallet(store, { compensationTtlMs: 30 * DAY, now });
  const billing = new FakeBilling({ now, webhookSecret: 'fixture-webhook-secret', checkoutOrigin: policy.checkoutOrigin });
  const plans = new CloudPlans({ store, wallet, provider: billing, policy, now });
  t.after(() => { if (db.open) db.close(); });
  /** 가입부터 첫 결제까지: 결제 페이지 URL → 카드 등록 → 앱이 상태를 읽을 때 PG에 물어 이어 감. */
  async function signup(account = 'acct', planId = 'plan-s', card?: string, declines = false) {
    const { checkoutUrl } = await plans.startCheckout(account, planId);
    const registrationId = plans.enrollmentOf(account)!.registrationId!;
    assert.ok(checkoutUrl.endsWith(registrationId));
    billing.completeRegistration(registrationId, card, declines);
    await plans.refresh(account);
    return plans.enrollmentOf(account)!;
  }
  async function deliver(delivery: { headers: Record<string, string>; body: Buffer }) {
    return plans.handleWebhook(delivery.headers, delivery.body);
  }
  return { db, store, wallet, billing, plans, signup, deliver, now, at(value: number) { time = value; } };
}
export type PlanFixture = ReturnType<typeof planFixture>;

/** 지급 = 사용 가능 + 예약 + 확정 사용 + 만료. 원장 항목 합으로도 독립 대사한다. */
export function invariant(wallet: ReturnType<typeof createWallet>, account = 'acct') {
  const b = wallet.balance(account), entries = wallet.ledger(account);
  assert.equal(b.granted, b.available + b.held + b.spent + b.expired);
  const sum = (kind: string) => entries.filter(e => e.kind === kind).reduce((n, e) => n + e.amount, 0);
  assert.equal(b.granted, sum('grant'));
  assert.equal(b.spent, sum('commit') - sum('refund'));
  assert.equal(b.held, sum('reserve') - sum('commit') - sum('release'));
  assert.equal(b.expired, sum('expire'));
  return b;
}
export const grants = (wallet: ReturnType<typeof createWallet>, account = 'acct') => wallet.ledger(account).filter(e => e.kind === 'grant').length;
