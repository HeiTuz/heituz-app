import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createCloudApp } from "../cloud/app.ts";
import { createCloudAuth } from "../cloud/auth.ts";
import { mountCloudPlans } from "../cloud/planRoutes.ts";
import { CloudClient, CloudClientError } from "../lib/cloud/client.ts";
import { cloudCreditPlanSource, type CreditPlanSource } from "../lib/cloud/creditPlan.ts";
import { loginToCloud } from "../lib/cloud/login.ts";
import { registerCreditPlanRoutes } from "../routes/creditPlan.ts";
import { creditPlanAnswerSchema } from "../shared/cloud/plans.ts";
import { fakeIdp, listenCloud } from "./_cloudFixtures.ts";
import { planFixture, testPolicy } from "./_planFixture.ts";

/** The local server's credit plan routes: what the settings read, and the addresses the system browser is sent to. */
async function localApp(t: test.TestContext, source: CreditPlanSource | undefined) {
  const app = express();
  app.use(express.json());
  registerCreditPlanRoutes(app, { creditPlanSource: source });
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (body: unknown) => {
    const response = await fetch(`${base}/api/credit-plan/link`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  return { base, get: async () => creditPlanAnswerSchema.parse(await (await fetch(`${base}/api/credit-plan`)).json()), post };
}

test("without a source the answer is unavailable and no link is made", async (t) => {
  const app = await localApp(t, undefined);
  assert.deepEqual(await app.get(), { state: "unavailable" });
  const refused = await app.post({ intent: "addon" });
  assert.deepEqual({ status: refused.status, code: refused.body.error.code }, { status: 503, code: "CREDIT_PLAN_UNAVAILABLE" });
});

test("beta cloud source keeps checkout closed even when the cloud exposes plan routes", async t => {
  // Given
  const f = planFixture(t), idp = await fakeIdp(Date.now);
  const auth = createCloudAuth(f.store, idp.config);
  const cloud = await listenCloud(createCloudApp(auth, app => mountCloudPlans(app, auth, f.plans)));
  t.after(async () => { await cloud.close(); await idp.close(); });
  const session = await loginToCloud(cloud.base, async url => { await fetch(url); }, AbortSignal.timeout(5000));
  const app = await localApp(t, cloudCreditPlanSource(new CloudClient(cloud.base, () => session.token)));
  // When
  const link = await app.post({ intent: "subscribe", planId: "plan-s" });
  // Then
  assert.equal(link.status, 409);
  assert.equal(link.body.error.code, "CREDIT_PAYMENTS_CLOSED");
  const answer = await app.get();
  assert.equal(answer.state, "ready");
  if (answer.state === "ready") assert.equal(answer.paymentsOpen, false);
  assert.equal(f.plans.enrollmentOf(session.accountId), undefined);
});

test("a cloud-backed source reads the plan view and prepares payment page addresses", async (t) => {
  const f = planFixture(t), idp = await fakeIdp(Date.now);
  const auth = createCloudAuth(f.store, idp.config);
  const cloud = await listenCloud(createCloudApp(auth, (cloudApp) => mountCloudPlans(cloudApp, auth, f.plans)));
  t.after(async () => { await cloud.close(); await idp.close(); });
  const session = await loginToCloud(cloud.base, async (url) => { await fetch(url); }, AbortSignal.timeout(5000));
  const client = new CloudClient(cloud.base, () => session.token);
  // 기존 결제 라우트 계약은 fake PG source로만 검증한다. 제품 cloud source는 베타에서 닫혀 있다.
  const app = await localApp(t, { read: () => client.plan(), checkoutUrl: async planId => (await client.checkout(planId)).checkoutUrl });

  const empty = await app.get();
  assert.equal(empty.state, "ready");
  if (empty.state === "ready") { assert.equal(empty.view.enrollment, null); assert.deepEqual(empty.view.plans, testPolicy.plans); }
  const subscribe = await app.post({ intent: "subscribe", planId: "plan-s" });
  assert.match(subscribe.body.url, /^https:\/\/pay\.example\.test\/register\/reg-/);
  f.billing.completeRegistration(f.plans.enrollmentOf(session.accountId)!.registrationId!);
  const active = await app.get();
  assert.equal(active.state === "ready" && active.view.enrollment?.status, "active");

  const addon = await app.post({ intent: "addon", addonId: "pack" });
  assert.equal(addon.body.url, "https://pay.example.test/account/plan?intent=addon&addon=pack");
  const change = await app.post({ intent: "change", planId: "plan-l" });
  assert.equal(change.body.url, "https://pay.example.test/account/plan?intent=change&plan=plan-l");
  assert.equal((await app.post({ intent: "cancel" })).body.url, "https://pay.example.test/account/plan?intent=cancel");
  assert.equal((await app.post({ intent: "resume" })).body.url, "https://pay.example.test/account/plan?intent=resume");

  assert.equal((await app.post({ intent: "subscribe" })).status, 400, "subscribing needs a plan");
  assert.equal((await app.post({ intent: "refund" })).status, 400, "there is no refund intent");
  assert.equal((await app.post({ intent: "addon", extra: 1 })).status, 400);
});

test("a source that fails or has no session answers with a state, not a server error, and the link is refused for a non-https page", async (t) => {
  const down: CreditPlanSource = { read: async () => { throw new CloudClientError("CLOUD_INTERNAL_ERROR", 500); }, checkoutUrl: async () => "https://pay.example.test/x" };
  assert.deepEqual(await (await localApp(t, down)).get(), { state: "error", code: "CLOUD_INTERNAL_ERROR" });
  const signedOut: CreditPlanSource = { read: async () => { throw new CloudClientError("CLOUD_SESSION_REQUIRED", 401); }, checkoutUrl: async () => { throw new CloudClientError("CLOUD_SESSION_REQUIRED", 401); } };
  const out = await localApp(t, signedOut);
  assert.deepEqual(await out.get(), { state: "signedOut" });
  assert.equal((await out.post({ intent: "subscribe", planId: "plan-s" })).status, 401);
  const insecure: CreditPlanSource = { read: down.read, checkoutUrl: async () => "http://pay.example.test/register/x" };
  const refused = await (await localApp(t, insecure)).post({ intent: "subscribe", planId: "plan-s" });
  assert.deepEqual({ status: refused.status, code: refused.body.error.code }, { status: 502, code: "CREDIT_PLAN_LINK_REFUSED" });
});
