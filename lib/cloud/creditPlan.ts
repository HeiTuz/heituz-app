import type { BetaCreditView, PlanIntent, PlanView } from '../../shared/cloud/plans.js';
import { CloudClientError, type CloudClient } from './client.js';

/**
 * 앱이 크레딧 플랜 상태를 읽는 길. 제품 앱은 HeiTuz 로그인이 붙기 전에는 source가 없고(설정 화면은 '준비 중'),
 * 붙은 뒤에는 로그인 세션을 실은 CloudClient가 source가 된다. 결제 화면은 앱 안에 두지 않고 URL만 만들어 시스템 브라우저가 연다.
 */
export interface CreditPlanSource {
  read(): Promise<PlanView | BetaCreditView>;
  paymentsOpen?: boolean;
  /** 카드 등록 페이지 URL(PG가 만든다). */
  checkoutUrl(planId: string): Promise<string>;
}
export function cloudCreditPlanSource(client: CloudClient): CreditPlanSource {
  return {
    // 베타 앱에서는 플랜 서버가 잘못 마운트되어 있어도 결제를 열지 않는다.
    paymentsOpen: false,
    async read() {
      try { return await client.plan(); }
      catch (error) {
        if (!(error instanceof CloudClientError) || error.status !== 404) throw error;
        const balance = await client.balance();
        return { state: 'ready-beta', balance, hasGrants: balance.granted > 0, paymentsOpen: false, nextExpiring: null,
          ...(balance.creditAccess === undefined ? {} : { creditAccess: balance.creditAccess }),
          ...(balance.consentCurrent === undefined ? {} : { consentCurrent: balance.consentCurrent }),
          view: { enrollment: null, plans: [], addons: [], balance, everGranted: false, nextExpiring: null } };
      }
    },
    checkoutUrl: async () => { throw new CloudClientError('CREDIT_PAYMENTS_CLOSED', 409); },
  };
}

/** 가입 외의 의도는 웹 결제 페이지의 화면으로 보낸다. 페이지는 같은 로그인 세션으로 cloud API를 부른다. */
export function planPageUrl(view: Pick<PlanView, 'paymentPageUrl'>, intent: Exclude<PlanIntent, 'subscribe'>, params: { planId?: string | undefined; addonId?: string | undefined }) {
  if (!view.paymentPageUrl) throw new CloudClientError('CREDIT_PAYMENTS_CLOSED', 409);
  const url = new URL(view.paymentPageUrl);
  url.searchParams.set('intent', intent);
  if (params.planId) url.searchParams.set('plan', params.planId);
  if (params.addonId) url.searchParams.set('addon', params.addonId);
  return url.href;
}
