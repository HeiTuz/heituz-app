import { z } from 'zod';
import { balanceSchema, creditsSchema } from './wallet.js';

export { RUN_CAP_DEFAULT_RATIO, defaultRunCreditCap } from './runCap.js';

const idSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const krwSchema = z.number().int().positive().max(100_000_000);

/** 플랜 수·가격·월 지급량은 D7 실측 뒤 정한다. 제품 코드에는 값이 없고 운영 설정으로만 들어온다. */
/** 플랜 표시 이름(로케일별, 모두 선택). 이름이 없는 로케일은 planId로 보인다. 실제 이름은 D7 뒤 운영 설정으로 들어온다. */
const nameSchema = z.string().trim().min(1).max(40);
export const planNamesSchema = z.object({ ko: nameSchema, en: nameSchema, 'zh-Hant': nameSchema, 'zh-Hans': nameSchema }).partial().strict();
export const planOptionSchema = z.object({ planId: idSchema, priceKrw: krwSchema, grantCredits: creditsSchema.positive(), names: planNamesSchema.optional() }).strict();
export const addonOptionSchema = z.object({ addonId: idSchema, priceKrw: krwSchema, credits: creditsSchema.positive() }).strict();
export const planStatusSchema = z.enum(['pending', 'active', 'past_due', 'canceled', 'expired']);

export const enrollmentViewSchema = z.object({
  planId: idSchema, status: planStatusSchema, cycleIndex: z.number().int(),
  periodStart: z.number().nullable(), periodEnd: z.number().nullable(),
  /** 다음 주기에 적용될 하향 플랜. */
  pendingPlanId: idSchema.nullable(),
  /** 다음 청구(또는 재시도) 시각. 해지 예약·종료·결제 전이면 null. */
  nextChargeAt: z.number().nullable(),
  cardLabel: z.string().nullable(), failureCode: z.string().nullable(),
}).strict();
export const planViewSchema = z.object({
  enrollment: enrollmentViewSchema.nullable(),
  plans: z.array(planOptionSchema), addons: z.array(addonOptionSchema),
  balance: balanceSchema,
  nextExpiring: z.object({ at: z.number(), amount: creditsSchema }).nullable(),
  /** 플랜 지급이 한 번이라도 있었는가(부족 안내가 "플랜 없음"과 "크레딧 소진"을 가른다). */
  everGranted: z.boolean(),
  /** 시스템 브라우저로 여는 웹 결제 페이지. 데스크톱은 이 URL만 연다. */
  paymentPageUrl: z.string().url().optional(),
}).strict();

export const planCheckoutRequestSchema = z.object({ planId: idSchema }).strict();
export const planCheckoutResponseSchema = z.object({ checkoutUrl: z.string().url() }).strict();
const requestIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
export const planChangeRequestSchema = z.object({ planId: idSchema, requestId: requestIdSchema }).strict();
export const addonPurchaseRequestSchema = z.object({ addonId: idSchema, requestId: requestIdSchema }).strict();
export const planActionResponseSchema = z.object({
  outcome: z.enum(['applied', 'scheduled', 'unchanged', 'granted', 'canceled', 'resumed']), view: planViewSchema,
}).strict();

/** 앱이 결제 페이지를 여는 목적. 가입은 카드 등록 페이지, 나머지는 웹 결제 페이지의 해당 화면이다. */
export const planIntentSchema = z.enum(['subscribe', 'change', 'addon', 'cancel', 'resume']);
export const planLinkRequestSchema = z.object({ intent: planIntentSchema, planId: idSchema.optional(), addonId: idSchema.optional() }).strict();
export const planLinkResponseSchema = z.object({ url: z.string().url() }).strict();
/** 플랜 경로를 열지 않는 베타도 지급 이력과 잔액을 잃지 않는다. */
export const betaCreditViewSchema = z.object({
  state: z.literal('ready-beta'), balance: balanceSchema,
  view: planViewSchema,
  hasGrants: z.boolean(), paymentsOpen: z.literal(false),
  nextExpiring: z.object({ at: z.number(), amount: creditsSchema }).nullable(),
  accountId: z.string().optional(),
  creditAccess: z.boolean().optional(),
  consentCurrent: z.boolean().optional(),
}).strict();
export type BetaCreditView = z.infer<typeof betaCreditViewSchema>;
/** 로컬 서버가 설정 화면에 주는 크레딧 플랜 상태. cloud에 닿지 못하거나 연결이 없어도 화면은 이 네 가지로 갈린다. */
export const creditPlanAnswerSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('unavailable') }).strict(),
  z.object({ state: z.literal('signedOut') }).strict(),
  z.object({ state: z.literal('error'), code: z.string() }).strict(),
  z.object({ state: z.literal('ready'), view: planViewSchema,
    paymentsOpen: z.boolean().optional(), hasGrants: z.boolean().optional(), accountId: z.string().optional(),
    creditAccess: z.boolean().optional(), consentCurrent: z.boolean().optional() }).strict(),
  betaCreditViewSchema,
]);

export type PlanIntent = z.infer<typeof planIntentSchema>;
export type CreditPlanAnswer = z.infer<typeof creditPlanAnswerSchema>;
export type PlanOption = z.infer<typeof planOptionSchema>;
export type AddonOption = z.infer<typeof addonOptionSchema>;
export type PlanStatus = z.infer<typeof planStatusSchema>;
export type EnrollmentView = z.infer<typeof enrollmentViewSchema>;
export type PlanView = z.infer<typeof planViewSchema>;
