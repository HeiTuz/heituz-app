import { expect, test, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { startFlow } from "./_flowSteps";
import { laneRow } from "./fixtures/modelPicker";
import { FLOW_SCENARIOS, prepareFlowPage, serveCreditPlan, serveImageAccounts, serveRunPlans, type FlowScenarioName, type RunPlanServer } from "./fixtures/flow";

/**
 * The confirmation of a credit run (flow brief 4.2, plan v2 C4, C4b, C6, C9). A plan at one firm credit price is the short confirmation: the amount in
 * the title and on the button, the balance before and after, the read-only "up to" of the run, the table folded away, and cancel (the same size, the first
 * focus) beside the one confirm. A price that is only a start is not short: it says "from", asks for a check, and sends no ceiling. Nothing is
 * generated: a send is refused at the network after the spec has read its body, and the credit read and the plans are fixtures.
 */

/** The dialog opens with a short scale-in; a measured box must be the settled one (plan v2 5.1-7: no fixed waits, reduced motion). */
test.use({ reducedMotion: "reduce" });

const FAL_ROW = /크레딧 모델/;
const FIRST_FAL_MODEL = "GPT Image 2.5 Flare";

interface SentRun { readonly expectedPlanHash?: unknown; readonly spendCap?: unknown; readonly dryRun?: unknown }

/** Serve a scenario with the credit lane ready, and keep the body of every send (a POST /api/runs that is not a dry run). */
async function serveApp(page: Page, name: FlowScenarioName): Promise<{ plans: RunPlanServer; sends: SentRun[] }> {
  const scenario = FLOW_SCENARIOS[name];
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, scenario.credit, scenario.balance);
  const plans = await serveRunPlans(page, scenario.plan, scenario.options);
  const sends: SentRun[] = [];
  // Registered after the plan fixture, so it runs first: it reads the body of a send, then lets the fixture refuse it.
  await page.route("**/api/runs", (route) => {
    const request = route.request();
    const body = request.method() === "POST" ? request.postDataJSON() as SentRun | null : null;
    if (body && body.dryRun !== true) sends.push(body);
    return route.fallback();
  });
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { lanes?: Record<string, { status: string; creditHints?: unknown }> };
    for (const id of ["oauth", "fal"]) if (body.lanes?.[id]) body.lanes[id].status = "ready";
    if (body.lanes?.fal) body.lanes.fal.creditHints = { "gpt-image-2-5-flare": { amount: 6, basis: "firm" }, "gpt-image-2-5-sunburst": { amount: 9, basis: "provisional" } };
    await route.fulfill({ response, json: body });
  });
  return { plans, sends };
}

const laneSelect = (page: Page) => page.getByRole("combobox", { name: "생성 프로바이더", exact: true });
const modelSelect = (page: Page) => page.getByRole("combobox", { name: "생성 모델", exact: true });

/** Choose the credit lane and its first model, type a prompt and press generate; the plan dialog is what comes up. */
async function pressGenerate(page: Page) {
  const flow = startFlow(page);
  await page.goto("/#create");
  // On a phone the form is the sheet its bar opens (create screen, S4), and the plan dialog opens over that sheet.
  if ((page.viewportSize()?.width ?? 1440) <= 800) await page.getByTestId("create-bar").getByRole("button").click();
  await expect(laneRow(page, FAL_ROW)).toHaveCount(1);
  await flow.select(laneSelect(page), FAL_ROW);
  await flow.select(modelSelect(page), FIRST_FAL_MODEL);
  await flow.fill(page.getByRole("textbox", { name: /원하는 이미지를 설명/ }), "a lighthouse at dusk");
  await flow.click(page.getByRole("button", { name: "생성", exact: true }));
  const dialog = page.getByRole("dialog").filter({ has: page.locator(".run-plan__actions") });
  await expect(dialog).toBeVisible();
  return { flow, dialog };
}

test("C4: one firm credit price is the short confirmation: the amount in the title and on the button, the balance before and after, cancel first in focus and the same size", async ({ page }) => {
  const { sends } = await serveApp(page, "firm");
  const { dialog } = await pressGenerate(page);
  await expect(dialog.getByRole("heading", { name: "6 크레딧을 사용해 만들까요?" })).toBeVisible();
  await expect(dialog.locator("[data-presentation]")).toHaveAttribute("data-presentation", "compact");
  await expect(dialog.getByText("잔액 70 → 64")).toBeVisible();
  const confirm = dialog.getByRole("button", { name: "6 크레딧으로 만들기" });
  const cancel = dialog.getByRole("button", { name: "취소", exact: true });
  await expect(confirm).toBeVisible();
  await expect(confirm).toBeEnabled();
  // Cancel has the first focus, and is a button of the same size: neither is the small print of the other (invariant I6).
  await expect(cancel).toBeFocused();
  const [confirmBox, cancelBox] = [await confirm.boundingBox(), await cancel.boundingBox()];
  expect(Math.round(confirmBox?.height ?? 0), "the confirm is 36px high").toBe(36);
  expect(Math.round(cancelBox?.height ?? 0), "and so is cancel").toBe(36);
  // The table and the steps are folded under "Details" until opened.
  const details = dialog.getByRole("button", { name: "자세히" });
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(dialog.getByRole("table")).toBeHidden();
  await details.click();
  await expect(dialog.getByRole("table")).toBeVisible();
  expect(sends, "nothing is sent before the confirm").toEqual([]);
});

test("C4, C9: the confirm sends the plan's hash and, as the ceiling, exactly what the run may use; the run's most is read-only", async ({ page }) => {
  const { plans, sends } = await serveApp(page, "firm");
  const { dialog } = await pressGenerate(page);
  // C9: one ceiling, read only: said as "up to", with no field to type another.
  await expect(dialog.getByText("이번 실행 최대 6 크레딧")).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await expect(dialog.getByRole("spinbutton")).toHaveCount(0);
  await dialog.getByRole("button", { name: "6 크레딧으로 만들기" }).click();
  await expect.poll(() => sends.length).toBe(1);
  expect(sends[0]).toMatchObject({ expectedPlanHash: "flow-plan-firm", spendCap: 6 });
  expect(plans.dryRuns.length).toBeGreaterThan(0);
});

test("C9: on a plan of my account's image and 6 credits, the screen says 'up to 6' and the server is sent 7", async ({ page }) => {
  const { sends } = await serveApp(page, "mixed");
  const { dialog } = await pressGenerate(page);
  await expect(dialog.locator("[data-presentation]")).toHaveAttribute("data-presentation", "full");
  await expect(dialog.getByText("이번 실행 최대 6 크레딧")).toBeVisible();
  await dialog.getByRole("button", { name: "6 크레딧으로 만들기" }).click();
  await expect.poll(() => sends.length).toBe(1);
  expect(sends[0]).toMatchObject({ spendCap: 7 });
});

test("C4 on a phone: the two answers share one row, each at least 44px high, and the dialog stays inside the screen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await serveApp(page, "firm");
  const { dialog } = await pressGenerate(page);
  const confirm = await dialog.getByRole("button", { name: "6 크레딧으로 만들기" }).boundingBox();
  const cancel = await dialog.getByRole("button", { name: "취소", exact: true }).boundingBox();
  expect(confirm && cancel).toBeTruthy();
  expect(confirm!.height).toBeGreaterThanOrEqual(44);
  expect(cancel!.height).toBeGreaterThanOrEqual(44);
  expect(Math.abs(confirm!.y - cancel!.y), "one row").toBeLessThanOrEqual(1);
  const box = await dialog.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("C4: cancel, and Escape, answer no and send nothing", async ({ page }) => {
  const { sends } = await serveApp(page, "firm");
  const { dialog } = await pressGenerate(page);
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "생성", exact: true }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(sends).toEqual([]);
});

test("C4b: a price that is only a start is not the short confirmation: 'from', a check to tick and a reason under the button, and no ceiling is sent", async ({ page }) => {
  const { sends } = await serveApp(page, "provisional");
  const { dialog } = await pressGenerate(page);
  await expect(dialog.locator("[data-presentation]")).toHaveAttribute("data-presentation", "full");
  await expect(dialog.getByText("약 6 크레딧부터", { exact: true })).toBeVisible();
  await expect(dialog.getByText("프롬프트 길이에 따라 더 들 수 있어요", { exact: true })).toBeVisible();
  await expect(dialog.getByText("잔액 70 · 예상 6 이상")).toBeVisible();
  const text = await dialog.innerText();
  expect(text.includes("최대"), "a start is never called a most").toBe(false);
  expect(text.includes("→"), "no after-balance: the final price is not known").toBe(false);
  const confirm = dialog.getByRole("button", { name: /^약 6 크레딧부터 만들기$/ });
  await expect(confirm).toBeDisabled();
  await expect(dialog.getByText("위 확인란을 체크하면 만들 수 있어요")).toBeVisible();
  await dialog.getByRole("checkbox").check();
  await expect(confirm).toBeEnabled();
  await expect(dialog.getByText("위 확인란을 체크하면 만들 수 있어요")).toBeHidden();
  await confirm.click();
  await expect.poll(() => sends.length).toBe(1);
  expect(sends[0]).toMatchObject({ expectedPlanHash: "flow-plan-provisional" });
  expect(sends[0] && "spendCap" in sends[0], "a start carries no ceiling").toBe(false);
});

test("C9: a run over the limit set for one run is raised from the dialog, and the same plan is then asked again", async ({ page }) => {
  const { sends } = await serveApp(page, "overRunCap");
  const { dialog } = await pressGenerate(page);
  await expect(dialog.locator('[data-credit-block="overRunCap"]')).toBeVisible();
  await expect(dialog.getByRole("button", { name: /크레딧으로 만들기/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "이번 실행 상한을 30 크레딧으로 올리기" }).click();
  await expect(dialog.locator("[data-credit-block]")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("imggen2.runCreditCap.v1"))).toBe("30");
  await dialog.getByRole("button", { name: "30 크레딧으로 만들기" }).click();
  await expect.poll(() => sends.length).toBe(1);
  expect(sends[0]).toMatchObject({ spendCap: 30 });
});

/** A form run the ledger says has finished, with one image step priced in credits (what `GET /api/runs?requestId=` answers). `image` is the step's state. */
function finishedRun(requestId: string, image: "succeeded" | "failed" | "unknown", credits = 6): Record<string, unknown> {
  const attempt = {
    attemptId: "att_c6", number: 1, state: image === "succeeded" ? "succeeded" : image, supersedes: null, provider: "fal", model: "flux-fixture", renderer: null, providerTaskId: null,
    stage: null, reasonCode: image === "failed" ? "PROVIDER_REJECTED" : null, reason: null, requestHash: "h", reconcilable: image === "unknown", result: null, resultText: null,
    results: [] as unknown[], createdAt: 1, submittedAt: 2, finishedAt: image === "unknown" ? null : 3,
  };
  if (image === "succeeded") {
    const result = { nodeId: "image", filename: "c6.png", sha256: "s", bytes: 1 };
    Object.assign(attempt, { result, results: [result] });
  }
  return {
    schema: "imggen2.run/1", runId: "run_c6", requestId, sessionId: null, graphVersion: null, mode: "upstream", source: "template", surface: null,
    state: image === "succeeded" ? "succeeded" : image === "failed" ? "failed" : "unknown", createdAt: Date.now(), updatedAt: Date.now(), finishedAt: Date.now(), planHash: "flow-plan-firm",
    provenance: { workflowHash: "wf", template: { id: "basic-image", version: 1 }, bindings: { prompt: "a lighthouse at dusk", provider: "fal" } }, summary: null, unchanged: [], spendCap: null,
    steps: [{
      stepId: "stp_image", ordinal: 0, nodeId: "image", nodeType: "image.generate", requestId, disposition: "run", dependsOn: [],
      estimate: { unit: "credits", amount: credits, source: "credit-quote:flow-fixture" }, reasonCode: null, reason: null, state: image === "succeeded" ? "succeeded" : image === "failed" ? "failed" : "unknown",
      inputHash: "i", reuse: { policy: "if-same-input", candidate: null, applied: false }, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts: [attempt],
    }],
  };
}

/** The create screen with a credit model whose confirmed run ends as `image` says; the credit read answers 64 from the send on. */
async function serveEndedRun(page: Page, image: "succeeded" | "failed" | "unknown") {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  const credit = await serveCreditPlan(page, "ready", { available: 70, granted: 100, plan: true });
  await serveRunPlans(page, "firm", { credits: 6 });
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { lanes?: Record<string, { status: string; creditHints?: unknown }> };
    for (const id of ["oauth", "fal"]) if (body.lanes?.[id]) body.lanes[id].status = "ready";
    if (body.lanes?.fal) body.lanes.fal.creditHints = { "gpt-image-2-5-flare": { amount: 6, basis: "firm" } };
    await route.fulfill({ response, json: body });
  });
  let requestId = "";
  await page.route((url) => url.pathname === "/api/runs", (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = request.postDataJSON() as { requestId?: string; dryRun?: unknown };
      if (body.dryRun === true) return route.fallback();
      requestId = String(body.requestId);
      credit.set("ready", { available: 64, granted: 100, plan: true });
      return route.fulfill({ status: 202, json: finishedRun(requestId, image) });
    }
    if (requestId && new URL(request.url()).searchParams.get("requestId") === requestId) return route.fulfill({ json: { runs: [finishedRun(requestId, image)] } });
    return route.fallback();
  });
  const { dialog } = await pressGenerate(page);
  await dialog.getByRole("button", { name: "6 크레딧으로 만들기" }).click();
}

test("C6: right after a run, the line states what it used and the balance read when it ended, never the balance from before", async ({ page }) => {
  await serveEndedRun(page, "succeeded");
  const after = page.locator(".cost-line__after");
  await expect(after).toHaveAttribute("data-after-run", "used");
  await expect(after).toContainText("약 6 크레딧 사용(예상) · 잔액 64");
  // B3a: the step bar says it once, with the balance, and the step row does not say it again.
  await expect(page.locator(".run-steps__credit")).toHaveText("약 6 크레딧 사용(예상) · 잔액 64");
  await expect(page.locator('.run-steps__charge[data-charge="creditsEstimated"]')).toHaveCount(0);
});

test("C6: a step that failed says nothing about cost, and a step in doubt says its credits may be on temporary hold", async ({ page }) => {
  await serveEndedRun(page, "failed");
  await expect(page.locator(".run-steps")).toBeVisible();
  await expect(page.locator(".cost-line__after")).toHaveCount(0);
  await expect(page.locator(".run-steps__credit")).toHaveCount(0);
  await expect(page.locator(".run-steps")).not.toContainText("크레딧 사용");
  const held = await page.context().newPage();
  await serveEndedRun(held, "unknown");
  await expect(held.locator(".cost-line__after")).toHaveAttribute("data-after-run", "held");
  await expect(held.locator(".cost-line__after")).toContainText("임시 보류");
  await expect(held.locator(".cost-line__after")).toContainText("잔액 64");
  await expect(held.locator(".cost-line__after")).not.toContainText("크레딧 사용");
  await expect(held.locator(".run-steps__credit")).toHaveAttribute("data-after-run", "held");
  await expect(held.locator(".run-steps__credit")).toContainText("임시 보류");
});
