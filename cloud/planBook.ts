import { z } from 'zod';
import type { CloudStore } from './store.js';
import { enrollmentSchema, paymentSchema, type Enrollment, type Payment } from './planSchema.js';

/** 플랜 가입·결제·webhook 처리 기록의 저장소 접근. 상태 전이 규칙은 가지지 않는다. */
export class PlanBook {
  constructor(readonly store: CloudStore) {}
  enrollment(id: string) { return this.store.get('plan-enrollment', id, enrollmentSchema); }
  putEnrollment(enrollment: Enrollment) { this.store.put('plan-enrollment', enrollment.enrollmentId, enrollment); }
  enrollments() { return this.store.list('plan-enrollment', enrollmentSchema); }
  /** 계정의 가장 최근 가입. 종료된 가입도 기록으로 남고 새 가입이 이 칸을 덮는다. */
  current(accountId: string) {
    const id = this.store.get('plan-account', accountId, z.string());
    return id ? this.enrollment(id) : undefined;
  }
  setCurrent(accountId: string, enrollmentId: string) { this.store.put('plan-account', accountId, enrollmentId); }
  byRegistration(registrationId: string) {
    const id = this.store.get('plan-registration', registrationId, z.string());
    return id ? this.enrollment(id) : undefined;
  }
  setRegistration(registrationId: string, enrollmentId: string) { this.store.put('plan-registration', registrationId, enrollmentId); }
  payment(id: string) { return this.store.get('plan-payment', id, paymentSchema); }
  insertPayment(payment: Payment) { this.store.insert('plan-payment', payment.paymentId, payment); }
  putPayment(payment: Payment) { this.store.put('plan-payment', payment.paymentId, payment); }
  payments() { return this.store.list('plan-payment', paymentSchema); }
  eventSeen(eventId: string) { return this.store.get('plan-event', eventId, z.number()) !== undefined; }
  markEvent(eventId: string, at: number) { this.store.put('plan-event', eventId, at); }
  end(enrollment: Enrollment, reason: string, at: number) {
    enrollment.status = 'expired'; enrollment.endedAt = at; enrollment.endReason = reason; enrollment.pendingPlanId = null;
    this.putEnrollment(enrollment);
  }
}
