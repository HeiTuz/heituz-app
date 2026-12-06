import type express from 'express';
import { addonPurchaseRequestSchema, planChangeRequestSchema, planCheckoutRequestSchema } from '../shared/cloud/plans.js';
import type { CloudAuth } from './auth.js';
import { bearer, rawBodyOf } from './app.js';
import { CloudError } from './errors.js';
import type { CloudPlans } from './plans.js';

/**
 * 크레딧 플랜 API. 데스크톱은 결제 페이지 URL만 시스템 브라우저로 열고, 가입·변경·해지·크레딧 추가의 실제 호출은
 * 웹 결제 페이지가 같은 세션으로 부른다(정본 9절 14·20번). 환불 경로는 두지 않는다(법 검토 전, 9절 7번).
 */
export function mountCloudPlans(app: express.Express, auth: CloudAuth, plans: CloudPlans) {
  const account = (req: express.Request) => auth.account(bearer(req.headers.authorization));
  app.get('/v1/plan', async (req, res) => {
    const id = account(req);
    await plans.refresh(id); // 카드 등록을 마친 가입은 이 읽기에서 첫 결제로 이어진다.
    res.json(plans.view(id));
  });
  app.post('/v1/plan/checkout', async (req, res) => {
    res.json(await plans.startCheckout(account(req), planCheckoutRequestSchema.parse(req.body).planId));
  });
  app.post('/v1/plan/change', async (req, res) => {
    const id = account(req), body = planChangeRequestSchema.parse(req.body);
    res.json({ outcome: await plans.changePlan(id, body.planId, body.requestId), view: plans.view(id) });
  });
  app.post('/v1/plan/cancel', async (req, res) => {
    const id = account(req);
    res.json({ outcome: await plans.cancel(id), view: plans.view(id) });
  });
  app.post('/v1/addons/purchase', async (req, res) => {
    const id = account(req), body = addonPurchaseRequestSchema.parse(req.body);
    res.json({ outcome: await plans.buyAddon(id, body.addonId, body.requestId), view: plans.view(id) });
  });
  app.post('/v1/plan/resume', async (req, res) => {
    const id = account(req);
    res.json({ outcome: await plans.resume(id), view: plans.view(id) });
  });
  /** 세션이 아니라 서명으로 인증한다. 본문은 어떤 결제를 다시 조회할지만 알려 준다. */
  app.post('/v1/billing/webhook', async (req, res) => {
    const raw = rawBodyOf(req);
    if (!raw) throw new CloudError('WEBHOOK_BODY_REQUIRED', 400);
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
    res.json(await plans.handleWebhook(headers, raw));
  });
}
