import { createHash } from 'node:crypto';
import { z } from 'zod';
import { addonOptionSchema, planOptionSchema, planStatusSchema } from '../shared/cloud/plans.js';
import { CloudError } from './errors.js';

/** 정책값은 모두 주입한다. 제품 가격·지급량·재시도 간격의 기본값을 코드에 두지 않는다. */
export const planPolicySchema = z.object({
  plans: z.array(planOptionSchema).min(1), addons: z.array(addonOptionSchema),
  /** 청구 시각(주기 경계)으로부터 재시도까지의 간격. 정책 후보는 1·3·5일이다. */
  retryDelaysMs: z.array(z.number().int().positive()).min(1),
  /** 추가 크레딧(애드온) 유효기간. */
  addonTtlMs: z.number().int().positive(),
  /** 카드 등록을 기다리는 시간. 지나면 가입 시도를 닫는다. */
  pendingTtlMs: z.number().int().positive(),
  /** PG가 아직 모르는 업그레이드·애드온 결제를 실패로 확정하기까지 기다리는 시간(요청이 처리 중일 수 있다). */
  unconfirmedGraceMs: z.number().int().positive(),
  /** 웹 결제 페이지 origin. */
  checkoutOrigin: z.string().url(),
}).strict().superRefine((policy, ctx) => {
  const dup = (ids: string[]) => new Set(ids).size !== ids.length;
  if (dup(policy.plans.map(p => p.planId))) ctx.addIssue({ code: 'custom', message: 'duplicate planId' });
  if (dup(policy.addons.map(a => a.addonId))) ctx.addIssue({ code: 'custom', message: 'duplicate addonId' });
  if (policy.retryDelaysMs.some((d, i, all) => i > 0 && d <= all[i - 1]!)) ctx.addIssue({ code: 'custom', message: 'retry delays must increase' });
});
export type PlanPolicy = z.infer<typeof planPolicySchema>;

export const enrollmentSchema = z.object({
  enrollmentId: z.string(), accountId: z.string(), planId: z.string(), pendingPlanId: z.string().nullable(),
  status: planStatusSchema,
  /** 마지막으로 결제된 주기. 첫 결제 전에는 -1이다. */
  cycleIndex: z.number().int(),
  /** 첫 결제 시각(PG가 알린 paidAt). 주기 경계는 여기서 달 단위로 센다. */
  anchorAt: z.number().nullable(),
  registrationId: z.string().nullable(), billingKeyRef: z.string().nullable(), cardLabel: z.string().nullable(),
  /** 지금 청구하려는 주기에서 실패한 청구 횟수. 결제되면 0으로 돌아간다. */
  chargeFailures: z.number().int().nonnegative(),
  /** past_due일 때 밀린 주기의 청구 예정 시각. */
  dueAt: z.number().nullable(),
  failureCode: z.string().nullable(),
  createdAt: z.number(),
  /** 카드 등록을 기다리기 시작한 시각. 가입을 다시 시작하면 갱신한다. */
  pendingSince: z.number(),
  /** 플랜 지급이 한 번이라도 있었는가. 재가입해도 이어진다. */
  everGranted: z.boolean(),
  canceledAt: z.number().nullable(),
  endedAt: z.number().nullable(), endReason: z.string().nullable(),
  /** 종료된 가입의 빌링키 삭제가 실패했을 때의 이유. 다음 tick이 다시 시도한다. */
  keyPurgeError: z.string().nullable(),
});
export type Enrollment = z.infer<typeof enrollmentSchema>;

export const paymentSchema = z.object({
  paymentId: z.string(), accountId: z.string(), enrollmentId: z.string(),
  kind: z.enum(['cycle', 'upgrade', 'addon']), cycleIndex: z.number().int(),
  amountKrw: z.number().int().nonnegative(), billingKeyRef: z.string(), orderName: z.string(),
  status: z.enum(['requested', 'unknown', 'paid', 'failed', 'refunded']),
  failureCode: z.string().nullable(), createdAt: z.number(), paidAt: z.number().nullable(),
  /** expiresAt이 null이면 주기 지급이라 앵커에서 계산한다. */
  grant: z.object({ credits: z.number().int().nonnegative(), source: z.enum(['plan_cycle', 'addon']), reason: z.string(),
    key: z.string(), expiresAt: z.number().nullable() }).nullable(),
  targetPlanId: z.string().nullable(), fromPlanId: z.string().nullable(),
  granted: z.boolean(),
  /** 결제는 됐지만 쓸 수 없는 상태(이미 종료됐거나 중복)라 환불해야 하는 이유. */
  refundDue: z.string().nullable(),
  revoke: z.object({ revoked: z.number().int(), unrecovered: z.number().int() }).nullable(),
});
export type Payment = z.infer<typeof paymentSchema>;

export const planCycleKey = (enrollmentId: string, cycleIndex: number) => `${enrollmentId}:${cycleIndex}`;
/** 같은 주기의 재시도마다 결제 ID를 달리해 PG의 중복 결제 거절과 부딪치지 않게 한다. 지급 멱등 키는 planCycleKey 하나다. */
export const cyclePaymentId = (enrollmentId: string, cycleIndex: number, failures: number) =>
  failures === 0 ? planCycleKey(enrollmentId, cycleIndex) : `${planCycleKey(enrollmentId, cycleIndex)}:r${failures}`;

/**
 * 업그레이드·애드온의 PG 결제 ID는 서버가 만든다. 클라이언트가 준 requestId는 멱등 키로만 쓰고 해시해서 넣으므로
 * 호출자가 PG의 결제 ID 공간에 원하는 문자열을 넣거나 다른 결제 ID를 짐작해 선점할 수 없다.
 */
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
export const upgradePaymentId = (enrollmentId: string, cycleIndex: number, requestId: string) =>
  `${planCycleKey(enrollmentId, cycleIndex)}:up:${digest(enrollmentId, String(cycleIndex), requestId)}`;
export const addonPaymentId = (accountId: string, requestId: string) => `addon-${digest(accountId, requestId)}`;

/** 앵커에서 n개월 뒤. 말일은 그 달의 마지막 날로 맞추고, 매번 앵커에서 세어 밀리지 않게 한다. */
export function addMonths(at: number, months: number): number {
  const source = new Date(at), day = source.getUTCDate();
  const target = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth() + months, 1,
    source.getUTCHours(), source.getUTCMinutes(), source.getUTCSeconds(), source.getUTCMilliseconds()));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.getTime();
}
export function periodOf(enrollment: Pick<Enrollment, 'anchorAt' | 'cycleIndex'>, cycleIndex = enrollment.cycleIndex) {
  if (enrollment.anchorAt === null || cycleIndex < 0) return null;
  return { start: addMonths(enrollment.anchorAt, cycleIndex), end: addMonths(enrollment.anchorAt, cycleIndex + 1) };
}
/** 주기 지급분은 다음 주기가 끝날 때까지 유효하다(이월 1주기). 이월 상한은 갱신 때 forfeit으로 맞춘다. */
export function cycleGrantExpiry(anchorAt: number, cycleIndex: number) { return addMonths(anchorAt, cycleIndex + 2); }

export function planOf(policy: PlanPolicy, planId: string) {
  const plan = policy.plans.find(p => p.planId === planId);
  if (!plan) throw new CloudError('PLAN_UNKNOWN', 404);
  return plan;
}
