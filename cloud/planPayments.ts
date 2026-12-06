import type { BillingProvider, ProviderPayment } from './billingProvider.js';
import { CloudError } from './errors.js';
import type { PlanBook } from './planBook.js';
import { cycleGrantExpiry, addMonths, type Enrollment, type Payment, type PlanPolicy } from './planSchema.js';
import type { CloudStore } from './store.js';
import type { CloudWallet } from './wallet.js';

export type PaymentSpec = Pick<Payment, 'paymentId' | 'accountId' | 'enrollmentId' | 'kind' | 'cycleIndex' | 'amountKrw'
  | 'billingKeyRef' | 'orderName' | 'grant' | 'targetPlanId' | 'fromPlanId'>;
interface Deps {
  readonly store: CloudStore; readonly book: PlanBook; readonly wallet: CloudWallet;
  readonly provider: BillingProvider; readonly policy: PlanPolicy; readonly now: () => number;
}
const isOpen = (payment: Payment) => payment.status === 'requested' || payment.status === 'unknown';

/**
 * 결제 단건의 청구와 반영. 지급·상태 전이의 근거는 PG의 결제 단건 조회 결과 하나뿐이다.
 * 같은 결과를 몇 번, 어떤 순서로 반영해도 지급은 한 번이고 잔액 불변식은 그대로다(결제 상태는 한 방향으로만 간다).
 */
export class PlanPayments {
  constructor(private readonly deps: Deps) {}

  /** 청구 프로토콜: 기록을 먼저 남기고, 이미 시도한 적이 있으면 PG에 먼저 물은 뒤에만 청구한다. */
  async request(spec: PaymentSpec): Promise<Payment> {
    const { store, book, provider, now } = this.deps;
    const { record, created } = store.transaction(() => {
      const previous = book.payment(spec.paymentId);
      if (previous) {
        if (previous.amountKrw !== spec.amountKrw || previous.kind !== spec.kind || previous.targetPlanId !== spec.targetPlanId) {
          throw new CloudError('PAYMENT_REQUEST_CONFLICT');
        }
        return { record: previous, created: false };
      }
      const fresh: Payment = { ...spec, status: 'requested', failureCode: null, createdAt: now(), paidAt: null,
        granted: false, refundDue: null, revoke: null };
      book.insertPayment(fresh);
      return { record: fresh, created: true };
    });
    if (!isOpen(record)) return record;
    let remote: ProviderPayment | null;
    try { remote = created ? null : await provider.getPayment(record.paymentId); }
    catch (error) { return this.markUnknown(record.paymentId, error); }
    if (remote === null) {
      try { remote = await provider.charge({ paymentId: record.paymentId, billingKeyRef: record.billingKeyRef,
        amountKrw: record.amountKrw, orderName: record.orderName }); }
      catch (error) { return this.markUnknown(record.paymentId, error); }
    }
    return (await this.sync(record.paymentId, remote)) ?? record;
  }

  /** 결제 상태를 PG에서 다시 읽어 반영한다. webhook·갱신 tick·응답 유실 복구가 모두 이 길로 온다. */
  async sync(paymentId: string, known?: ProviderPayment | null): Promise<Payment | undefined> {
    const { store, book, provider } = this.deps;
    const remote = known === undefined ? await provider.getPayment(paymentId) : known;
    if (remote === null) return book.payment(paymentId);
    const payment = store.transaction(() => this.apply(paymentId, remote));
    if (payment) await this.afterApply(payment);
    return book.payment(paymentId);
  }

  async refund(paymentId: string, reason: string): Promise<Payment> {
    const { book, provider } = this.deps;
    const payment = book.payment(paymentId);
    if (!payment) throw new CloudError('PAYMENT_NOT_FOUND', 404);
    if (payment.status === 'refunded') return payment;
    if (payment.status !== 'paid') throw new CloudError('PAYMENT_NOT_REFUNDABLE');
    const remote = await provider.refund({ paymentId, reason });
    return (await this.sync(paymentId, remote))!;
  }

  private markUnknown(paymentId: string, error: unknown): Payment {
    const { store, book } = this.deps;
    return store.transaction(() => {
      const payment = book.payment(paymentId)!;
      if (payment.status === 'requested') {
        payment.status = 'unknown'; payment.failureCode = error instanceof Error ? error.message.slice(0, 80) : 'PG_UNREACHABLE';
        book.putPayment(payment);
      }
      return payment;
    });
  }

  private apply(paymentId: string, remote: ProviderPayment): Payment | undefined {
    const payment = this.deps.book.payment(paymentId);
    if (!payment || remote.status === 'pending') return payment;
    if (remote.status === 'paid' && (isOpen(payment) || payment.status === 'failed')) this.onPaid(payment, remote);
    else if (remote.status === 'failed' && isOpen(payment)) this.onFailed(payment, remote);
    else if (remote.status === 'refunded' && payment.status !== 'refunded') this.onRefunded(payment, remote);
    return this.deps.book.payment(paymentId);
  }

  /** PG가 알린 결제가 우리가 청구한 것과 다르면 지급하지 않는다: 금액, 빌링키, 통화. */
  private mismatch(payment: Payment, remote: ProviderPayment): string | null {
    if (remote.amountKrw !== payment.amountKrw) return 'amount-mismatch';
    if (remote.billingKeyRef !== payment.billingKeyRef) return 'billing-key-mismatch';
    return remote.currency !== undefined && remote.currency !== 'KRW' ? 'currency-mismatch' : null;
  }

  /** 결제는 됐지만 쓸 수 없는 이유. 있으면 지급하지 않고 환불 대상으로 표시한다. */
  private unusable(payment: Payment, enrollment: Enrollment | undefined): string | null {
    if (payment.kind === 'addon') return payment.grant?.expiresAt && payment.grant.expiresAt <= this.deps.now() ? 'addon-expired' : null;
    if (!enrollment || enrollment.status === 'expired') return 'enrollment-ended';
    if (payment.kind === 'upgrade') {
      const stale = enrollment.status !== 'active' || enrollment.cycleIndex !== payment.cycleIndex || enrollment.planId !== payment.fromPlanId;
      return stale ? 'stale-change' : null;
    }
    if (enrollment.status === 'canceled') return 'enrollment-canceled';
    return enrollment.cycleIndex >= payment.cycleIndex ? 'duplicate-cycle' : null;
  }

  private onPaid(payment: Payment, remote: ProviderPayment) {
    const { book, now } = this.deps;
    payment.status = 'paid'; payment.paidAt = remote.paidAt ?? now(); payment.failureCode = null;
    const enrollment = book.enrollment(payment.enrollmentId);
    const mismatch = this.mismatch(payment, remote), reason = mismatch ?? this.unusable(payment, enrollment);
    if (reason) payment.refundDue = reason;
    else if (payment.kind === 'cycle') this.applyCycle(payment, enrollment!);
    else if (payment.kind === 'upgrade') this.applyUpgrade(payment, enrollment!);
    else this.grantFor(payment);
    book.putPayment(payment);
    // 청구한 것과 다른 결제는 성립하지 않은 청구다: 돈은 환불로 돌려주고, 주기는 실패와 같은 재시도 길로 보낸다.
    if (mismatch) { payment.failureCode = mismatch; book.putPayment(payment); this.registerCycleFailure(payment); }
  }

  private grantFor(payment: Payment, expiresAt = payment.grant?.expiresAt ?? null) {
    const { wallet } = this.deps, grant = payment.grant;
    if (!grant || !grant.credits || expiresAt === null) return;
    wallet.grant({ accountId: payment.accountId, source: grant.source, reason: grant.reason, operatorId: null,
      amount: grant.credits, expiresAt, idempotencyKey: grant.key });
    payment.granted = true;
  }

  private applyCycle(payment: Payment, enrollment: Enrollment) {
    const { book, wallet } = this.deps;
    const anchorAt = enrollment.anchorAt ?? payment.paidAt!;
    // 이월은 1주기, 상한은 새로 받는 월 지급량이다. 자연 만료가 먼저 돌고 남은 몫이 상한을 넘으면 줄인다.
    wallet.forfeit(payment.accountId, 'plan_cycle', payment.grant?.credits ?? 0, `carry:${payment.paymentId}`);
    this.grantFor(payment, cycleGrantExpiry(anchorAt, payment.cycleIndex));
    Object.assign(enrollment, { anchorAt, cycleIndex: payment.cycleIndex, status: 'active', planId: payment.targetPlanId ?? enrollment.planId,
      chargeFailures: 0, dueAt: null, failureCode: null, everGranted: true });
    book.putEnrollment(enrollment);
  }

  private applyUpgrade(payment: Payment, enrollment: Enrollment) {
    this.grantFor(payment, cycleGrantExpiry(enrollment.anchorAt!, enrollment.cycleIndex));
    Object.assign(enrollment, { planId: payment.targetPlanId, pendingPlanId: null });
    this.deps.book.putEnrollment(enrollment);
  }

  private onFailed(payment: Payment, remote: ProviderPayment) {
    payment.status = 'failed'; payment.failureCode = remote.failureCode ?? 'PAYMENT_FAILED';
    this.deps.book.putPayment(payment);
    this.registerCycleFailure(payment);
  }

  /** 주기 결제가 성립하지 못했을 때의 가입 쪽 처리: 실패 횟수를 올리고 past_due로 보내거나 재시도를 소진하면 닫는다. */
  private registerCycleFailure(payment: Payment) {
    const { book, policy, now } = this.deps;
    const enrollment = book.enrollment(payment.enrollmentId);
    if (payment.kind !== 'cycle' || !enrollment || (enrollment.status !== 'pending' && enrollment.status !== 'active' && enrollment.status !== 'past_due')) return;
    enrollment.chargeFailures += 1; enrollment.failureCode = payment.failureCode;
    if (enrollment.status === 'active') { enrollment.status = 'past_due'; enrollment.dueAt = addMonths(enrollment.anchorAt!, payment.cycleIndex); }
    if (enrollment.status === 'past_due' && enrollment.chargeFailures > policy.retryDelaysMs.length) {
      book.end(enrollment, 'payment_failed', now()); // 이미 받은 크레딧은 각자의 만료까지 쓸 수 있다.
    } else book.putEnrollment(enrollment);
  }

  private onRefunded(payment: Payment, remote: ProviderPayment) {
    const { book, wallet, now } = this.deps;
    const wasOpen = isOpen(payment);
    // 적용된 결제만 지급·가입 상태를 움직였다. 쓸 수 없어서 환불한 결제(refundDue)와 적용 전에 환불된 결제는 되돌릴 것이 없다.
    const applied = payment.status === 'paid' && payment.refundDue === null;
    if (applied && payment.grant && payment.granted) payment.revoke = wallet.revoke(payment.accountId, payment.grant.key, `refund:${payment.paymentId}`);
    payment.status = 'refunded'; payment.refundDue = null; payment.paidAt = payment.paidAt ?? remote.paidAt;
    book.putPayment(payment);
    const enrollment = book.enrollment(payment.enrollmentId);
    if (!enrollment || enrollment.status === 'expired') return;
    if (payment.kind === 'cycle' && applied && enrollment.cycleIndex <= payment.cycleIndex) book.end(enrollment, 'refunded', now());
    else if (payment.kind === 'cycle' && wasOpen && !applied && enrollment.cycleIndex < payment.cycleIndex) this.registerCycleFailure(payment);
    else if (payment.kind === 'upgrade' && applied && enrollment.planId === payment.targetPlanId && payment.fromPlanId) {
      enrollment.planId = payment.fromPlanId; book.putEnrollment(enrollment);
    }
  }

  /** 반영 뒤 비동기 정리: 쓸 수 없는 결제의 환불, 종료된 가입의 빌링키 삭제. */
  private async afterApply(payment: Payment) {
    if (payment.status === 'paid' && payment.refundDue) await this.refund(payment.paymentId, payment.refundDue);
    await this.purgeKey(payment.enrollmentId);
  }

  /** 종료된 가입의 빌링키를 PG에서 지운다. 실패하면 이유를 가입 기록에 남기고 다음 tick이 다시 시도한다. */
  async purgeKey(enrollmentId: string) {
    const { store, book, provider } = this.deps;
    const enrollment = book.enrollment(enrollmentId);
    if (!enrollment || enrollment.status !== 'expired' || !enrollment.billingKeyRef) return;
    try {
      await provider.deleteBillingKey(enrollment.billingKeyRef);
      store.transaction(() => { const latest = book.enrollment(enrollmentId)!; latest.billingKeyRef = null; latest.keyPurgeError = null; book.putEnrollment(latest); });
    } catch (error) {
      store.transaction(() => { const latest = book.enrollment(enrollmentId)!; latest.keyPurgeError = error instanceof Error ? error.message.slice(0, 80) : 'KEY_PURGE_FAILED'; book.putEnrollment(latest); });
    }
  }
}
