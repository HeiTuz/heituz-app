import { randomUUID } from 'node:crypto';
import { planViewSchema, type PlanView } from '../shared/cloud/plans.js';
import type { BillingProvider } from './billingProvider.js';
import { CloudError } from './errors.js';
import { PlanBook } from './planBook.js';
import { PlanPayments, type PaymentSpec } from './planPayments.js';
import { addonPaymentId, cyclePaymentId, periodOf, upgradePaymentId, planCycleKey, planOf, planPolicySchema, type Enrollment, type Payment, type PlanPolicy } from './planSchema.js';
import type { CloudStore } from './store.js';
import type { CloudWallet } from './wallet.js';

export interface PlansDeps {
  readonly store: CloudStore; readonly wallet: CloudWallet; readonly provider: BillingProvider;
  readonly policy: PlanPolicy; readonly now: () => number;
}
export interface TickResult { renewed: number; retried: number; expired: number; reconciled: number; errors: string[] }
type ChangeOutcome = 'applied' | 'scheduled' | 'unchanged';

/** 결제 결과를 호출자에게 알려 주는 오류. 상태는 다시 읽어 확인하게 한다. */
function paymentError(payment: Payment): CloudError | null {
  if (payment.status === 'failed') return new CloudError('PLAN_PAYMENT_FAILED', 402);
  if (payment.status === 'refunded') return new CloudError('PLAN_PAYMENT_REFUNDED');
  if (payment.status !== 'paid') return new CloudError('PLAN_PAYMENT_PENDING');
  return payment.refundDue ? new CloudError('PLAN_PAYMENT_STALE') : null;
}

/**
 * 크레딧 플랜 상태기계: pending → active → past_due → canceled(주기 끝에 종료 예약) → expired.
 * 시간은 주입한 now()만 읽고, 주기 갱신·재시도·해지 종료는 tick()이 돌릴 때 일어난다(스케줄러는 밖에 둔다).
 * 청구·지급은 PlanPayments의 한 길을 지나므로 PG를 바꿔도 지급의 근거는 "결제 이벤트 → 멱등 지급" 하나다.
 */
export class CloudPlans {
  readonly policy: PlanPolicy;
  private readonly book: PlanBook;
  private readonly payments: PlanPayments;
  constructor(private readonly deps: PlansDeps) {
    this.policy = planPolicySchema.parse(deps.policy);
    this.book = new PlanBook(deps.store);
    this.payments = new PlanPayments({ ...deps, policy: this.policy, book: this.book });
  }

  view(account: string): PlanView {
    const { wallet } = this.deps, enrollment = this.book.current(account);
    return planViewSchema.parse({
      enrollment: enrollment ? this.enrollmentView(enrollment) : null,
      plans: this.policy.plans, addons: this.policy.addons, balance: wallet.balance(account), nextExpiring: wallet.nextExpiring(account),
      everGranted: enrollment?.everGranted ?? false, paymentPageUrl: new URL('/account/plan', this.policy.checkoutOrigin).href,
    });
  }

  private enrollmentView(e: Enrollment) {
    const period = periodOf(e), delay = this.policy.retryDelaysMs[e.chargeFailures - 1];
    const nextChargeAt = e.status === 'active' ? period?.end ?? null : e.status === 'past_due' && e.dueAt !== null && delay !== undefined ? e.dueAt + delay : null;
    return { planId: e.planId, status: e.status, cycleIndex: e.cycleIndex, periodStart: period?.start ?? null, periodEnd: period?.end ?? null,
      pendingPlanId: e.pendingPlanId, nextChargeAt, cardLabel: e.cardLabel, failureCode: e.failureCode };
  }

  /** 카드 등록 페이지를 만든다. 가입은 카드가 등록되고 첫 결제가 확인된 뒤에 active가 된다. */
  async startCheckout(account: string, planId: string) {
    const { store, provider, now } = this.deps, { book } = this;
    planOf(this.policy, planId);
    const enrollment = store.transaction(() => {
      const current = book.current(account);
      // 결제가 밀린 가입은 같은 플랜의 카드 교체만 받는다. 새 카드가 등록되면 밀린 주기를 바로 청구한다.
      const replacing = current?.status === 'past_due' && current.planId === planId;
      if (current && (current.status === 'active' || current.status === 'canceled' || (current.status === 'past_due' && !replacing))) throw new CloudError('PLAN_ALREADY_ENROLLED');
      const e = current?.status === 'pending' || replacing ? current! : this.newEnrollment(account, planId, current?.everGranted ?? false);
      if (replacing) e.pendingSince = now(); else Object.assign(e, { planId, pendingSince: now(), failureCode: null });
      book.putEnrollment(e); book.setCurrent(account, e.enrollmentId);
      return e;
    });
    const registration = await provider.createRegistration({ accountId: account, enrollmentId: enrollment.enrollmentId });
    store.transaction(() => {
      const latest = book.enrollment(enrollment.enrollmentId)!;
      latest.registrationId = registration.registrationId;
      book.putEnrollment(latest); book.setRegistration(registration.registrationId, latest.enrollmentId);
    });
    return { checkoutUrl: registration.checkoutUrl };
  }

  private newEnrollment(accountId: string, planId: string, everGranted: boolean): Enrollment {
    const at = this.deps.now();
    return { enrollmentId: randomUUID(), accountId, planId, pendingPlanId: null, status: 'pending', cycleIndex: -1, anchorAt: null,
      registrationId: null, billingKeyRef: null, cardLabel: null, chargeFailures: 0, dueAt: null, failureCode: null,
      createdAt: at, pendingSince: at, everGranted, canceledAt: null, endedAt: null, endReason: null, keyPurgeError: null };
  }

  /** 앱이 상태를 읽을 때 등록 대기 중인 카드를 PG에 물어 이어 간다. */
  async refresh(account: string) {
    const enrollment = this.book.current(account);
    if ((enrollment?.status === 'pending' || enrollment?.status === 'past_due') && enrollment.registrationId) await this.syncRegistration(enrollment.registrationId);
  }

  private async syncRegistration(registrationId: string) {
    const { store, provider } = this.deps, { book } = this;
    const target = book.byRegistration(registrationId);
    if (!target || (target.status !== 'pending' && target.status !== 'past_due') || target.registrationId !== registrationId) return;
    const result = await provider.resolveRegistration(registrationId);
    if (result.status === 'pending') return;
    const fresh = store.transaction(() => {
      const e = book.enrollment(target.enrollmentId)!;
      if ((e.status !== 'pending' && e.status !== 'past_due') || e.registrationId !== registrationId) return false;
      if (result.status === 'failed') { if (e.status === 'pending') { e.failureCode = result.code; book.putEnrollment(e); } return false; }
      const changed = e.billingKeyRef !== result.billingKeyRef;
      if (changed) Object.assign(e, { billingKeyRef: result.billingKeyRef, cardLabel: result.cardLabel, ...(e.status === 'pending' ? { failureCode: null } : {}) });
      book.putEnrollment(e);
      return changed || (e.status === 'pending' && e.chargeFailures === 0 && !book.payment(cyclePaymentId(e.enrollmentId, 0, 0)));
    });
    // 같은 카드로는 거절된 뒤 다시 청구하지 않는다. 새 카드가 등록돼야 다음 시도를 한다.
    if (fresh) await this.chargeCycle(target.enrollmentId);
  }

  /** 다음 주기의 결제를 청구한다. 첫 결제·갱신·재시도가 모두 여기를 지나고, 같은 결제 ID는 한 번만 청구된다. */
  private async chargeCycle(enrollmentId: string): Promise<Payment | undefined> {
    const { store } = this.deps, { book } = this;
    const spec = store.transaction((): PaymentSpec | undefined => {
      const e = book.enrollment(enrollmentId);
      if (!e?.billingKeyRef || (e.status !== 'pending' && e.status !== 'active' && e.status !== 'past_due')) return undefined;
      if (e.status === 'active' && e.pendingPlanId) { e.planId = e.pendingPlanId; e.pendingPlanId = null; book.putEnrollment(e); } // 예약된 하향은 갱신 때 적용한다.
      const plan = planOf(this.policy, e.planId), index = e.cycleIndex + 1;
      return { paymentId: cyclePaymentId(e.enrollmentId, index, e.chargeFailures), accountId: e.accountId, enrollmentId: e.enrollmentId,
        kind: 'cycle', cycleIndex: index, amountKrw: plan.priceKrw, billingKeyRef: e.billingKeyRef, orderName: `plan:${plan.planId}`,
        grant: { credits: plan.grantCredits, source: 'plan_cycle', reason: `plan:${plan.planId}`, key: planCycleKey(e.enrollmentId, index), expiresAt: null },
        targetPlanId: plan.planId, fromPlanId: null };
    });
    return spec ? this.payments.request(spec) : undefined;
  }

  /** 해지: 활성 가입은 주기 끝까지 쓰고 그때 종료한다. 결제 전·결제 지연 상태는 바로 닫는다. */
  async cancel(account: string): Promise<'canceled' | 'unchanged'> {
    const { store, now } = this.deps, { book } = this;
    const result = store.transaction(() => {
      const e = book.current(account);
      if (!e) throw new CloudError('PLAN_NOT_FOUND', 404);
      if (e.status === 'canceled' || e.status === 'expired') return { id: e.enrollmentId, outcome: 'unchanged' as const };
      if (e.status === 'active') Object.assign(e, { status: 'canceled', canceledAt: now(), pendingPlanId: null });
      else { book.end(e, e.status === 'pending' ? 'canceled_before_payment' : 'canceled_past_due', now()); return { id: e.enrollmentId, outcome: 'canceled' as const }; }
      book.putEnrollment(e);
      return { id: e.enrollmentId, outcome: 'canceled' as const };
    });
    await this.payments.purgeKey(result.id);
    return result.outcome;
  }

  /**
   * 해지 철회: 주기 끝 전의 해지 예약(canceled)을 되돌려 다음 주기에도 갱신되게 한다. 이미 활성이면 변화 없이 답한다.
   * 주기가 끝났거나(종료·종료 대기) 결제 전·지연 상태면 거절한다. 해지 때 거둔 하향 예약은 되살리지 않는다.
   */
  async resume(account: string): Promise<'resumed' | 'unchanged'> {
    const { store, now } = this.deps, { book } = this;
    return store.transaction(() => {
      const e = book.current(account);
      if (!e) throw new CloudError('PLAN_NOT_FOUND', 404);
      if (e.status === 'active') return 'unchanged' as const;
      const period = periodOf(e);
      if (e.status !== 'canceled' || !period || now() >= period.end) throw new CloudError('PLAN_RESUME_NOT_ALLOWED');
      Object.assign(e, { status: 'active', canceledAt: null });
      book.putEnrollment(e);
      return 'resumed' as const;
    });
  }

  /** 상향은 즉시·일할 결제, 하향은 다음 주기부터. 같은 requestId는 한 번만 처리한다. */
  async changePlan(account: string, planId: string, requestId: string): Promise<ChangeOutcome> {
    const target = planOf(this.policy, planId);
    const step = this.deps.store.transaction(() => this.planChange(account, target, requestId));
    if (typeof step === 'string') return step;
    const payment = await this.payments.request(step);
    const error = paymentError(payment);
    if (error) throw error;
    return 'applied';
  }

  private planChange(account: string, target: PlanPolicy['plans'][number], requestId: string): ChangeOutcome | PaymentSpec {
    const { book } = this, e = book.current(account);
    if (!e || e.status !== 'active' || !e.billingKeyRef) throw new CloudError('PLAN_CHANGE_NOT_ALLOWED');
    const paymentId = upgradePaymentId(e.enrollmentId, e.cycleIndex, requestId), previous = book.payment(paymentId);
    if (previous) return previous;
    const current = planOf(this.policy, e.planId);
    if (target.planId === e.planId) {
      if (e.pendingPlanId) { e.pendingPlanId = null; book.putEnrollment(e); } // 예약된 하향을 거둔다.
      return 'unchanged';
    }
    if (target.priceKrw <= current.priceKrw) { e.pendingPlanId = target.planId; book.putEnrollment(e); return 'scheduled'; }
    const fraction = this.remainingFraction(e);
    const amountKrw = Math.round((target.priceKrw - current.priceKrw) * fraction);
    if (amountKrw === 0) { Object.assign(e, { planId: target.planId, pendingPlanId: null }); book.putEnrollment(e); return 'applied'; }
    const credits = Math.floor((target.grantCredits - current.grantCredits) * fraction);
    return { paymentId, accountId: account, enrollmentId: e.enrollmentId, kind: 'upgrade', cycleIndex: e.cycleIndex, amountKrw,
      billingKeyRef: e.billingKeyRef, orderName: `upgrade:${current.planId}>${target.planId}`,
      grant: { credits, source: 'plan_cycle', reason: `upgrade:${target.planId}`, key: paymentId, expiresAt: null },
      targetPlanId: target.planId, fromPlanId: current.planId };
  }

  /** 현재 주기에서 남은 비율. 상향 차액과 차액 크레딧을 이 비율로 일할한다. */
  private remainingFraction(e: Enrollment) {
    const period = periodOf(e)!, length = period.end - period.start;
    return Math.min(Math.max(period.end - this.deps.now(), 0), length) / length;
  }

  /** 추가 크레딧(애드온): 등록된 카드로 한 번 결제하고 지급한다. 같은 requestId는 한 번만 처리한다. */
  async buyAddon(account: string, addonId: string, requestId: string): Promise<'granted'> {
    const { store, now } = this.deps, addon = this.policy.addons.find(a => a.addonId === addonId);
    if (!addon) throw new CloudError('ADDON_UNKNOWN', 404);
    const spec = store.transaction((): PaymentSpec => {
      const e = this.book.current(account);
      if (!e?.billingKeyRef || (e.status !== 'active' && e.status !== 'canceled')) throw new CloudError('PLAN_PAYMENT_METHOD_REQUIRED', 402);
      const paymentId = addonPaymentId(account, requestId);
      return { paymentId, accountId: account, enrollmentId: e.enrollmentId, kind: 'addon', cycleIndex: e.cycleIndex, amountKrw: addon.priceKrw,
        billingKeyRef: e.billingKeyRef, orderName: `addon:${addonId}`,
        grant: { credits: addon.credits, source: 'addon', reason: `addon:${addonId}`, key: paymentId, expiresAt: now() + this.policy.addonTtlMs },
        targetPlanId: null, fromPlanId: null };
    });
    const error = paymentError(await this.payments.request(spec));
    if (error) throw error;
    return 'granted';
  }

  /**
   * 시간이 흐른 만큼 일을 처리한다: 열린 결제 확인, 주기 갱신, 결제 실패 재시도, 해지 종료, 등록 대기 마감.
   * 한 가입의 오류가 다른 가입을 막지 않도록 오류는 결과에 모아 돌려준다. 몇 번을 돌려도 같은 상태가 된다.
   */
  async tick(): Promise<TickResult> {
    const result: TickResult = { renewed: 0, retried: 0, expired: 0, reconciled: 0, errors: [] };
    const guard = async (label: string, run: () => Promise<void>) => {
      try { await run(); } catch (error) { result.errors.push(`${label}:${error instanceof Error ? error.message : String(error)}`); }
    };
    for (const payment of this.book.payments()) {
      if (payment.status === 'requested' || payment.status === 'unknown' || (payment.status === 'paid' && payment.refundDue)) {
        await guard(payment.paymentId, async () => { await this.reconcile(payment); result.reconciled += 1; });
      }
    }
    for (const enrollment of this.book.enrollments()) {
      await guard(enrollment.enrollmentId, () => this.tickEnrollment(enrollment.enrollmentId, result));
    }
    return result;
  }

  private async reconcile(payment: Payment) {
    if (payment.status === 'paid') { await this.payments.refund(payment.paymentId, payment.refundDue!); return; }
    const remote = await this.deps.provider.getPayment(payment.paymentId);
    if (remote) { await this.payments.sync(payment.paymentId, remote); return; }
    if (payment.kind === 'cycle') { await this.payments.request(payment); return; }
    // 업그레이드·애드온: PG가 아직 모른다고 바로 실패로 닫지 않는다(요청이 처리 중일 수 있다). 유예가 지난 뒤에만 닫고,
    // 닫은 뒤 PG에서 paid가 뒤늦게 오면 apply가 지급하거나 환불 대상으로 넘긴다.
    if (this.deps.now() < payment.createdAt + this.policy.unconfirmedGraceMs) return;
    await this.payments.sync(payment.paymentId, { paymentId: payment.paymentId, status: 'failed', amountKrw: payment.amountKrw,
      billingKeyRef: payment.billingKeyRef, paidAt: null, failureCode: 'NOT_CHARGED' });
  }

  private async tickEnrollment(id: string, result: TickResult) {
    const { now, store, wallet } = this.deps, { book } = this, at = now();
    const e = book.enrollment(id)!, period = periodOf(e);
    if (e.status === 'pending') {
      if (e.registrationId) await this.syncRegistration(e.registrationId);
      const latest = book.enrollment(id)!, inFlight = book.payments().some(p => p.enrollmentId === id && (p.status === 'requested' || p.status === 'unknown'));
      if (latest.status === 'pending' && !inFlight && at >= latest.pendingSince + this.policy.pendingTtlMs) {
        store.transaction(() => book.end(book.enrollment(id)!, 'checkout_abandoned', at)); result.expired += 1;
      }
    } else if (e.status === 'active' && period && at >= period.end) {
      await this.chargeCycle(id); result.renewed += 1;
    } else if (e.status === 'past_due') {
      const delay = this.policy.retryDelaysMs[e.chargeFailures - 1];
      if (delay !== undefined && e.dueAt !== null && at >= e.dueAt + delay) { await this.chargeCycle(id); result.retried += 1; }
    } else if (e.status === 'canceled' && period && at >= period.end) {
      store.transaction(() => { wallet.forfeit(e.accountId, 'plan_cycle', 0, `end:${id}`); book.end(book.enrollment(id)!, 'canceled', at); });
      result.expired += 1;
    }
    await this.payments.purgeKey(id);
  }

  /** PG webhook. 서명을 검증하고 대상 결제·등록을 다시 조회해 반영한다. 같은 이벤트와 뒤바뀐 순서는 결과를 바꾸지 않는다. */
  async handleWebhook(headers: Readonly<Record<string, string | undefined>>, rawBody: Buffer) {
    const { provider, store, now } = this.deps, event = provider.verifyWebhook(headers, rawBody);
    if (this.book.eventSeen(event.eventId)) return { duplicate: true };
    if (event.type === 'payment') await this.payments.sync(event.paymentId);
    else await this.syncRegistration(event.registrationId);
    store.transaction(() => this.book.markEvent(event.eventId, now()));
    return { duplicate: false };
  }

  /** 운영·시험 전용. 환불 경로는 제품에 열지 않는다(법 검토 전). 지급분 회수는 PlanPayments가 한다. */
  refundPayment(paymentId: string, reason: string) { return this.payments.refund(paymentId, reason); }
  payment(paymentId: string) { return this.book.payment(paymentId); }
  enrollmentOf(account: string) { return this.book.current(account); }
}
