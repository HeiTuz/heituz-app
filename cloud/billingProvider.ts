/**
 * PG 중립 결제 인터페이스. 포트원 V2·토스페이먼츠(1단계)와 Paddle(2단계)을 같은 모양 뒤에 둔다.
 * 지급의 근거는 항상 "결제 단건 조회 결과" 하나다. webhook 본문은 어떤 결제를 다시 조회할지만 알려 준다.
 * 카드 번호와 빌링키 원문은 cloud에 오지 않고, 우리는 PG가 준 빌링키 참조만 저장한다.
 */
export type ProviderPaymentStatus = 'pending' | 'paid' | 'failed' | 'refunded';

export interface ProviderPayment {
  readonly paymentId: string;
  readonly status: ProviderPaymentStatus;
  readonly amountKrw: number;
  /** PG가 통화를 알려 주면 KRW여야 한다. */
  readonly currency?: string;
  readonly billingKeyRef: string;
  readonly paidAt: number | null;
  readonly failureCode: string | null;
}
export type RegistrationResult =
  | { readonly status: 'pending' }
  | { readonly status: 'failed'; readonly code: string }
  | { readonly status: 'registered'; readonly billingKeyRef: string; readonly cardLabel: string };
/** webhook이 알려 주는 것은 대상뿐이다. 상태는 반드시 다시 조회한다. */
export type WebhookEvent =
  | { readonly eventId: string; readonly type: 'payment'; readonly paymentId: string }
  | { readonly eventId: string; readonly type: 'registration'; readonly registrationId: string };

export interface BillingProvider {
  readonly name: string;
  /** 시스템 브라우저로 열 카드 등록(빌링키 발급) 페이지를 만든다. */
  createRegistration(input: { accountId: string; enrollmentId: string }): Promise<{ registrationId: string; checkoutUrl: string }>;
  resolveRegistration(registrationId: string): Promise<RegistrationResult>;
  /** 같은 paymentId로 다시 불러도 한 번만 청구하고 같은 결과를 돌려준다. */
  charge(input: { paymentId: string; billingKeyRef: string; amountKrw: number; orderName: string }): Promise<ProviderPayment>;
  /** PG가 모르는 결제는 null이다. */
  getPayment(paymentId: string): Promise<ProviderPayment | null>;
  refund(input: { paymentId: string; reason: string }): Promise<ProviderPayment>;
  deleteBillingKey(billingKeyRef: string): Promise<void>;
  /** 서명이 틀리면 던진다. 본문은 서명을 검증한 원문 그대로 받는다. */
  verifyWebhook(headers: Readonly<Record<string, string | undefined>>, rawBody: Buffer): WebhookEvent;
}
