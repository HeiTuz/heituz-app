import { expect, test, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { startFlow } from "./_flowSteps";
import { laneRow } from "./fixtures/modelPicker";
import {
  FLOW_SCENARIOS, PAYMENT_URL, prepareFlowPage, returnFromPayment, serveCreditPlan, serveImageAccounts, servePaymentLink, serveRunPlans,
  type CreditPlanServer, type ExternalOpens, type RunPlanServer,
} from "./fixtures/flow";

/**
 * C5, the way back from the payment page: the balance is short, "add credits" opens the page, and when the person comes back to the window the same
 * dialog reads the credits again and offers to go on, in three actions (add credits, the trip to the payment page, continue). The dialog is never closed on
 * the way, so the plan and the person's place in it stay. Nothing is generated or paid: the payment address, the credit read and the plans are fixtures,
 * and a send is refused at the network after the spec has read its body.
 */

/** The dialog opens with a short scale-in; a measured box must be the settled one (plan v2 5.1-7: no fixed waits, reduced motion). */
test.use({ reducedMotion: "reduce" });

const FAL_ROW = /크레딧 모델/;
const FIRST_FAL_MODEL = "GPT Image 2.5 Flare";

interface Sent { readonly expectedPlanHash?: unknown; readonly spendCap?: unknown; readonly dryRun?: unknown }

async function serveApp(page: Page): Promise<{ credit: CreditPlanServer; plans: RunPlanServer; opens: ExternalOpens; sends: Sent[] }> {
  const scenario = FLOW_SCENARIOS.shortfall;
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  const opens = await servePaymentLink(page);
  const credit = await serveCreditPlan(page, scenario.credit, scenario.balance);
  const plans = await serveRunPlans(page, scenario.plan, scenario.options);
  const sends: Sent[] = [];
  await page.route("**/api/runs", (route) => {
    const request = route.request();
    const body = request.method() === "POST" ? request.postDataJSON() as Sent | null : null;
    if (body && body.dryRun !== true) sends.push(body);
    return route.fallback();
  });
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { lanes?: Record<string, { status: string }> };
    for (const id of ["oauth", "fal"]) if (body.lanes?.[id]) body.lanes[id].status = "ready";
    await route.fulfill({ response, json: body });
  });
  return { credit, plans, opens, sends };
}

/** The plan dialog of a credit run, opened with the balance too short for it. */
async function openShortDialog(page: Page) {
  const prepare = startFlow(page);
  await page.goto("/#create");
  await expect(laneRow(page, FAL_ROW)).toHaveCount(1);
  await prepare.select(page.getByRole("combobox", { name: "생성 프로바이더", exact: true }), FAL_ROW);
  await prepare.select(page.getByRole("combobox", { name: "생성 모델", exact: true }), FIRST_FAL_MODEL);
  await prepare.fill(page.getByRole("textbox", { name: /원하는 이미지를 설명/ }), "a lighthouse at dusk");
  await prepare.click(page.getByRole("button", { name: "생성", exact: true }));
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator('[data-credit-block="insufficientCredits"]')).toBeVisible();
  return dialog;
}

test("C5: short of credits, add credits, pay, come back: the same dialog goes on in three actions and sends the plan it showed", async ({ page }) => {
  const { credit, opens, sends } = await serveApp(page);
  const dialog = await openShortDialog(page);
  await expect(dialog.getByRole("button", { name: /크레딧으로 만들기|이어서 실행/ }), "no confirm while the plan is short").toHaveCount(0);
  const flow = startFlow(page);
  await flow.click(dialog.getByRole("button", { name: "크레딧 추가" }));
  // The dialog stays and says it is checking the payment; the payment page was asked for, never opened by the fixture.
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-payment="waiting"]')).toContainText("결제 확인 중");
  await expect.poll(() => opens.opened()).toEqual([PAYMENT_URL]);
  await flow.external(() => returnFromPayment(page, credit, "ready", { available: 70, granted: 100, plan: true }));
  await expect(dialog.locator('[data-payment="resumed"]')).toBeVisible();
  await expect(dialog.locator("[data-credit-block]")).toHaveCount(0);
  await expect(dialog.getByText("잔액 70 → 64")).toBeVisible();
  await flow.click(dialog.getByRole("button", { name: /이어서 실행/ }));
  expect(flow.count()).toBe(3);
  await expect.poll(() => sends.length).toBe(1);
  expect(sends[0]).toMatchObject({ expectedPlanHash: "flow-plan-firm", spendCap: 6 });
  expect(await flow.modalCount()).toBeLessThanOrEqual(1);
});

test("C5: back from the payment page with the balance still short, the dialog says so and stays on the same plan", async ({ page }) => {
  const { credit, sends } = await serveApp(page);
  const dialog = await openShortDialog(page);
  await dialog.getByRole("button", { name: "크레딧 추가" }).click();
  await expect(dialog.locator('[data-payment="waiting"]')).toBeVisible();
  await returnFromPayment(page, credit, "ready", { available: 4, granted: 100, plan: true });
  await expect(dialog.locator('[data-credit-block="insufficientCredits"]')).toContainText("잔액 4");
  await expect(dialog.locator('[data-payment="waiting"]')).toBeVisible();
  await expect(dialog.getByRole("button", { name: /이어서 실행|크레딧으로 만들기/ })).toHaveCount(0);
  expect(sends).toEqual([]);
});

test("C5: a plan the server changed while the person paid is not confirmed on the old answer: the send is refused as changed and the new plan is shown with a notice", async ({ page }) => {
  const { credit, sends } = await serveApp(page);
  // The first send is refused as changed (409 PLAN_CHANGED); the dialog asks for the plan again and shows it.
  let refused = false;
  await page.route("**/api/runs", (route) => {
    const request = route.request();
    const body = request.method() === "POST" ? request.postDataJSON() as Sent | null : null;
    if (body && body.dryRun !== true && !refused) {
      refused = true;
      return route.fulfill({ status: 409, json: { error: { code: "PLAN_CHANGED", message: "The plan changed" } } });
    }
    return route.fallback();
  });
  const dialog = await openShortDialog(page);
  await dialog.getByRole("button", { name: "크레딧 추가" }).click();
  await expect(dialog.locator('[data-payment="waiting"]')).toBeVisible();
  await returnFromPayment(page, credit, "ready", { available: 70, granted: 100, plan: true });
  await dialog.getByRole("button", { name: /이어서 실행/ }).click();
  await expect(page.getByRole("dialog").getByText("계획이 바뀌었습니다")).toBeVisible();
  expect(sends, "nothing was started on the old plan").toEqual([]);
  await expect(page.getByRole("dialog").getByRole("button", { name: "6 크레딧으로 만들기" })).toBeVisible();
});
