import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { BillingProvider, ProviderPayment, RegistrationResult, WebhookEvent } from './billingProvider.js';
import { CloudError } from './errors.js';

/** 다음 청구 한 건의 결과를 정한다. 비어 있으면 카드가 승인한다. */
export type ChargeScript = 'paid' | 'decline' | 'timeout' | 'lost-response' | 'delayed';
export interface FakeDelivery { readonly headers: Record<string, string>; readonly body: Buffer }
interface Registration { accountId: string; result: RegistrationResult; declines: boolean }

/**
 * 시험과 개발용 가짜 PG. 외부 호출이 없고 시계와 서명 비밀을 주입받는다.
 * 청구는 paymentId로 멱등이고, 상태가 바뀔 때마다 서명된 webhook 전달본을 outbox에 쌓는다.
 * 전달본을 중복하거나 순서를 바꿔 보내는 것은 시험이 정한다.
 */
export class FakeBilling implements BillingProvider {
  readonly name = 'fake';
  readonly chargeCalls: string[] = [];
  readonly refundCalls: string[] = [];
  readonly deletedKeys: string[] = [];
  readonly outbox: FakeDelivery[] = [];
  /** getPayment가 던지게 한다(PG 장애). */
  failLookups = false;
  failKeyDeletes = false;
  /** 다음 청구에 덮어쓰는 필드. PG가 우리가 청구한 것과 다른 결제를 알리는 경우를 시험한다. */
  tamper: Partial<ProviderPayment> | null = null;
  private readonly script: ChargeScript[] = [];
  private readonly delayed: ProviderPayment[] = [];
  private readonly registrations = new Map<string, Registration>();
  private readonly payments = new Map<string, ProviderPayment>();
  private readonly keys = new Map<string, { declines: boolean; deleted: boolean }>();

  constructor(private readonly options: { now: () => number; webhookSecret: string; checkoutOrigin: string }) {}

  /** 다음 청구들의 결과를 순서대로 정한다. */
  queue(...outcomes: ChargeScript[]) { this.script.push(...outcomes); }

  async createRegistration(input: { accountId: string; enrollmentId: string }) {
    const registrationId = `reg-${randomUUID()}`;
    this.registrations.set(registrationId, { accountId: input.accountId, result: { status: 'pending' }, declines: false });
    return { registrationId, checkoutUrl: new URL(`/register/${registrationId}`, this.options.checkoutOrigin).href };
  }
  /** 사용자가 결제 페이지에서 카드를 등록했다. declines이면 이 카드의 청구는 모두 거절된다. */
  completeRegistration(registrationId: string, card = 'FAKE •••• 4242', declines = false) {
    const registration = this.registrations.get(registrationId);
    if (!registration) throw new Error('FAKE_REGISTRATION_UNKNOWN');
    const billingKeyRef = `bk-${randomUUID()}`;
    this.keys.set(billingKeyRef, { declines, deleted: false });
    registration.result = { status: 'registered', billingKeyRef, cardLabel: card };
    this.emit({ eventId: `evt-${randomUUID()}`, type: 'registration', registrationId });
    return billingKeyRef;
  }
  failRegistration(registrationId: string, code: string) {
    const registration = this.registrations.get(registrationId);
    if (!registration) throw new Error('FAKE_REGISTRATION_UNKNOWN');
    registration.result = { status: 'failed', code };
    this.emit({ eventId: `evt-${randomUUID()}`, type: 'registration', registrationId });
  }
  async resolveRegistration(registrationId: string): Promise<RegistrationResult> {
    return this.registrations.get(registrationId)?.result ?? { status: 'failed', code: 'REGISTRATION_UNKNOWN' };
  }

  async charge(input: { paymentId: string; billingKeyRef: string; amountKrw: number; orderName: string }): Promise<ProviderPayment> {
    this.chargeCalls.push(input.paymentId);
    const known = this.payments.get(input.paymentId);
    if (known) {
      if (known.amountKrw !== input.amountKrw) throw new Error('FAKE_PAYMENT_AMOUNT_MISMATCH');
      return known;
    }
    const outcome = this.script.shift() ?? 'paid', key = this.keys.get(input.billingKeyRef);
    if (outcome === 'timeout') throw new Error('FAKE_PG_TIMEOUT');
    const failure = !key || key.deleted ? 'BILLING_KEY_INVALID' : key.declines || outcome === 'decline' ? 'CARD_DECLINED' : null;
    const payment: ProviderPayment = { paymentId: input.paymentId, status: failure ? 'failed' : 'paid', amountKrw: input.amountKrw,
      billingKeyRef: input.billingKeyRef, paidAt: failure ? null : this.options.now(), failureCode: failure, ...this.tamper };
    this.tamper = null;
    if (outcome === 'delayed') { this.delayed.push(payment); throw new Error('FAKE_PG_TIMEOUT'); } // PG는 아직 처리 중이다.
    this.payments.set(payment.paymentId, payment);
    this.emit({ eventId: `evt-${randomUUID()}`, type: 'payment', paymentId: payment.paymentId });
    if (outcome === 'lost-response') throw new Error('FAKE_PG_RESPONSE_LOST');
    return payment;
  }
  /** 처리 중이던 청구가 PG에서 끝났다. 결제가 기록되고 webhook이 나간다. */
  settleDelayed() {
    for (const payment of this.delayed.splice(0)) {
      this.payments.set(payment.paymentId, { ...payment, paidAt: payment.status === 'paid' ? this.options.now() : null });
      this.emit({ eventId: `evt-${randomUUID()}`, type: 'payment', paymentId: payment.paymentId });
    }
  }
  async getPayment(paymentId: string) {
    if (this.failLookups) throw new Error('FAKE_PG_UNREACHABLE');
    return this.payments.get(paymentId) ?? null;
  }
  async refund(input: { paymentId: string; reason: string }) {
    this.refundCalls.push(input.paymentId);
    const payment = this.payments.get(input.paymentId);
    if (!payment || payment.status === 'failed' || payment.status === 'pending') throw new Error('FAKE_PAYMENT_NOT_REFUNDABLE');
    if (payment.status === 'refunded') return payment;
    const refunded: ProviderPayment = { ...payment, status: 'refunded' };
    this.payments.set(payment.paymentId, refunded);
    this.emit({ eventId: `evt-${randomUUID()}`, type: 'payment', paymentId: payment.paymentId });
    return refunded;
  }
  async deleteBillingKey(billingKeyRef: string) {
    if (this.failKeyDeletes) throw new Error('FAKE_KEY_DELETE_FAILED');
    const key = this.keys.get(billingKeyRef);
    if (key) key.deleted = true;
    this.deletedKeys.push(billingKeyRef);
  }

  verifyWebhook(headers: Readonly<Record<string, string | undefined>>, rawBody: Buffer): WebhookEvent {
    const given = Buffer.from(headers['x-fake-signature'] ?? '', 'hex'), expected = this.sign(rawBody);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new CloudError('WEBHOOK_SIGNATURE_INVALID', 401);
    const event = JSON.parse(rawBody.toString('utf8')) as WebhookEvent;
    if (event.type !== 'payment' && event.type !== 'registration') throw new CloudError('WEBHOOK_EVENT_UNKNOWN', 400);
    return event;
  }
  private sign(body: Buffer) { return createHmac('sha256', this.options.webhookSecret).update(body).digest(); }
  private emit(event: WebhookEvent) {
    const body = Buffer.from(JSON.stringify(event));
    this.outbox.push({ headers: { 'x-fake-signature': this.sign(body).toString('hex'), 'content-type': 'application/json' }, body });
  }
  /** 시험이 서명을 틀리게 만든 전달본을 얻는다. */
  forged(delivery: FakeDelivery): FakeDelivery {
    const headers = { ...delivery.headers, 'x-fake-signature': '00'.repeat(32) };
    return { headers, body: delivery.body };
  }
  /** PG 쪽의 현재 결제 상태. 시험의 확인용이다. */
  stored(paymentId: string) { return this.payments.get(paymentId); }
}
