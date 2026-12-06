import { expect, test, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { startFlow } from "./_flowSteps";
import { expectRowSelected, laneRow, laneRows, modelRow, modelRows } from "./fixtures/modelPicker";
import { RECENT_SESSION, nodePalette, pane, paneAt, serveNodeScreen } from "./_studioNodeHarness";
import {
  CREDIT_STATES, prepareFlowPage, serveCreditPlan, serveImageAccounts, serveRunPlans, type CreditPlanServer, type CreditState, type RunPlanServer,
} from "./fixtures/flow";

/**
 * The seven credit states (flow brief 4.1) on the surfaces that name them: the lane and model rows, the form's cost line, the node list and
 * the plan dialog a run goes to (C2, C3). The credit read is a fixture, so every state is one answer and every surface follows it. Nothing is
 * generated: a run is refused at the network and recorded, and a spec says "no generation request was sent" from that record. Actions are
 * counted through `startFlow`, and every control is found by its role and name.
 *
 * C2: "coming soon" is the `unavailable` state's alone. In every other state, on the rows, the cost line and the node list, it is not said.
 * C3: a credit model can be chosen before HeiTuz sign-in; the sign-in is asked where the run is confirmed, and the choice is still there after.
 */

const SOON = "준비 중";
const FAL_ROW = /크레딧 모델/;
const FIRST_FAL_MODEL = "GPT Image 2.5 Flare";

/** What each state says on the lane row (after the chips), on the form's cost line, and whether the row can be chosen. */
const EXPECTED: Record<CreditState, { row: RegExp | null; line: string; kind: string; selectable: boolean }> = {
  loading: { row: /확인 중/, line: "확인 중", kind: "creditsState", selectable: true },
  signedOut: { row: /HeiTuz 로그인 필요/, line: "HeiTuz 로그인이 필요해요", kind: "creditsState", selectable: true },
  betaRequired: { row: /베타 등록 필요/, line: "베타 등록이 필요해요", kind: "creditsState", selectable: true },
  readyBeta: { row: null, line: "크레딧", kind: "credits", selectable: true },
  ready: { row: null, line: "크레딧", kind: "credits", selectable: true },
  error: { row: /확인 못 함/, line: "확인하지 못했어요 · 다시 확인", kind: "creditsState", selectable: true },
  unavailable: { row: /준비 중/, line: "크레딧 견적 준비 전 · 지금은 실행할 수 없습니다", kind: "creditsNotReady", selectable: false },
};

/** Serve the app a user with a ChatGPT account sees: the credit read answers `state`, the lane catalog has the credit lane ready, nothing is generated. */
async function serveApp(page: Page, state: CreditState, falStatus: "ready" | "key-missing" = "ready"): Promise<{ credit: CreditPlanServer; plans: RunPlanServer }> {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  const credit = await serveCreditPlan(page, state);
  const plans = await serveRunPlans(page, "firm");
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  // The offline preview server has no accounts, so every lane reports as disconnected; the lane catalog this fixture reads has the two lanes ready.
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { lanes?: Record<string, { status: string; creditHints?: unknown }> };
    for (const id of ["oauth", "fal"]) if (body.lanes?.[id]) body.lanes[id].status = id === "fal" ? falStatus : "ready";
    // The server states the price of one image on the credit models it can price: one firm, one a start (a token-priced model can cost more).
    if (body.lanes?.fal) body.lanes.fal.creditHints = { "gpt-image-2-5-flare": { amount: 6, basis: "firm" }, "gpt-image-2-5-sunburst": { amount: 9, basis: "provisional" } };
    await route.fulfill({ response, json: body });
  });
  return { credit, plans };
}

const laneSelect = (page: Page) => page.getByRole("combobox", { name: "생성 프로바이더", exact: true });
const modelSelect = (page: Page) => page.getByRole("combobox", { name: "생성 모델", exact: true });
const costLine = (page: Page) => page.locator(".cost-line");
/** The credit lane's row of the lane list: a row of the astryx Selector, read without opening the list (fixtures/modelPicker.ts). */
const falOption = (page: Page) => laneRow(page, FAL_ROW);
/** The lane list answers from a fixture after the page loads: choosing a row before it is there finds no option, so the row is waited for. */
async function pickCreditLane(page: Page): Promise<void> {
  await expect(falOption(page)).toHaveCount(1);
  await startFlow(page).select(laneSelect(page), FAL_ROW);
}

for (const state of CREDIT_STATES) {
  test(`${state}: the credit lane row, its models and the cost line say what the state is, and only an unavailable row is off`, async ({ page }) => {
    await serveApp(page, state);
    await page.goto("/#create");
    const expected = EXPECTED[state];
    await expect(falOption(page)).toHaveCount(1);
    if (expected.row) await expect(falOption(page)).toHaveText(expected.row);
    if (expected.selectable) await expect(falOption(page)).toBeEnabled();
    else await expect(falOption(page)).toBeDisabled();
    // C2: 'coming soon' is said by the unavailable state and by nothing else.
    const rowText = (await laneRows(page).allTextContents()).join(" | ");
    expect(rowText.includes(SOON), `lane rows of ${state}: ${rowText}`).toBe(state === "unavailable");
    if (!expected.selectable) {
      await expectRowSelected(laneRow(page, "GPT"));
      return;
    }
    // The row is picked like any other, in one action; the model rows and the cost line follow.
    const flow = startFlow(page);
    await flow.select(laneSelect(page), FAL_ROW);
    await expectRowSelected(falOption(page));
    expect(flow.count()).toBe(1);
    await expect(modelRow(page, FIRST_FAL_MODEL)).toBeEnabled();
    const modelText = (await modelRows(page).allTextContents()).join(" | ");
    expect(modelText.includes(SOON), `model rows of ${state}: ${modelText}`).toBe(false);
    const line = costLine(page);
    await expect(line).toHaveAttribute("data-cost", expected.kind);
    await expect(line).toContainText(expected.line);
    await expect(line).not.toContainText(SOON);
    await expect(page.locator(".form-connect")).toHaveCount(0);
    // The button is free in every one of these states: the plan dialog answers at the press.
    await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill("a lighthouse at dusk");
    await expect(page.getByRole("button", { name: "생성", exact: true })).toBeEnabled();
  });
}

test("unavailable: nothing can be asked, so the cost line says so, the button is off and the form shows the plans are not open", async ({ page }) => {
  const { plans } = await serveApp(page, "unavailable");
  await page.goto("/#create");
  await expect(falOption(page)).toBeDisabled();
  // A saved selection that points at the credit lane (the row cannot be picked now) shows the stop where the user looks.
  await page.evaluate(() => localStorage.setItem("imggen2.generationDefaults", JSON.stringify({ provider: "fal" })));
  await page.reload();
  await expectRowSelected(falOption(page));
  await expect(costLine(page)).toHaveAttribute("data-cost", "creditsNotReady");
  await expect(falOption(page)).toContainText(SOON); // the form says it once, in the credit row (the separate connect line is gone)
  await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill("a lighthouse at dusk");
  await expect(page.getByRole("button", { name: "생성", exact: true })).toBeDisabled();
  expect(plans.dryRuns).toEqual([]);
  expect(plans.submits).toEqual([]);
});

for (const state of CREDIT_STATES) {
  test(`${state}: the node list locks a paid node only where it always did, says why in the state's words, and never says coming soon`, async ({ page }) => {
    await serveApp(page, state);
    const submits = await serveNodeScreen(page, [RECENT_SESSION]);
    await page.goto("/#node");
    await expect(pane(page)).toBeVisible();
    const point = await paneAt(page);
    await page.mouse.dblclick(point.x, point.y);
    await expect(nodePalette(page)).toBeVisible();
    await nodePalette(page).getByRole("searchbox").or(nodePalette(page).locator("input")).first().fill("Seedance");
    const paid = nodePalette(page).getByRole("option").filter({ hasText: /Seedance/ }).first();
    await expect(paid).toBeVisible();
    // The lock is the same truth table as before: a product build holds the paid nodes while the credit read is not an answer, and an unregistered beta account always.
    const locked = state === "loading" || state === "signedOut" || state === "error" || state === "betaRequired";
    if (locked) await expect(paid).toBeDisabled();
    else await expect(paid).toBeEnabled();
    const why = { loading: "확인 중", signedOut: "HeiTuz 로그인 필요", error: "확인 못 함", betaRequired: "베타 등록 필요" } as const;
    if (locked) await expect(paid).toContainText(why[state as keyof typeof why]);
    // C2: the whole node list, locked or not, never says coming soon.
    await expect(nodePalette(page)).not.toContainText(SOON);
    expect(submits).toEqual([]);
  });
}

/** What the plan dialog puts in front of the run in each state: the confirmation, or the block that says what is missing. */
const BLOCK: Partial<Record<CreditState, string>> = { signedOut: "signInRequired", betaRequired: "creditBetaRequired", error: "creditsUnknown" };

for (const state of ["signedOut", "betaRequired", "error", "readyBeta", "ready"] as const) {
  test(`${state}: pressing generate on the credit model opens the plan dialog (blocked where it must be), and no generation request is sent`, async ({ page }) => {
    const { plans } = await serveApp(page, state);
    const generations: string[] = [];
    await page.route("**/api/generate**", (route) => { generations.push(route.request().url()); return route.fulfill({ status: 400, json: { error: "fixture stop" } }); });
    await page.goto("/#create");
    const flow = startFlow(page);
    await flow.select(laneSelect(page), FAL_ROW);
    await flow.fill(page.getByRole("textbox", { name: /원하는 이미지를 설명/ }), "a lighthouse at dusk");
    await flow.click(page.getByRole("button", { name: "생성", exact: true }));
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await flow.modalCount()).toBe(1);
    const block = BLOCK[state];
    if (block) await expect(dialog.locator(`[data-credit-block="${block}"]`)).toBeVisible();
    else await expect(dialog.locator("[data-credit-block]")).toHaveCount(0);
    // The dry run was asked for (the plan the dialog shows); nothing that spends was sent, whatever the dialog says.
    expect(plans.dryRuns.length).toBeGreaterThan(0);
    expect(plans.submits).toEqual([]);
    expect(generations).toEqual([]);
    // Nothing the dialog offers is a confirmation while the state is not an answer: a blocked plan has no confirm button.
    if (block) await expect(dialog.getByRole("button", { name: /크레딧으로 만들기|생성|확인/ })).toHaveCount(0);
  });
}

test("C3 on the server's own signed-out answer: the credit lane is key-missing until the HeiTuz sign-in, and the row, the cost line and the press still lead to the sign-in block", async ({ page }) => {
  const { plans } = await serveApp(page, "signedOut", "key-missing");
  await page.goto("/#create");
  const flow = startFlow(page);
  await flow.select(laneSelect(page), FAL_ROW);
  await expect(falOption(page)).toBeEnabled();
  await expect(falOption(page)).toContainText("HeiTuz 로그인 필요");
  await expect(falOption(page)).not.toContainText("키 없음");
  const line = costLine(page);
  await expect(line).toHaveAttribute("data-cost", "creditsState");
  await expect(line).toContainText("HeiTuz 로그인이 필요해요");
  await expect(line).not.toContainText("쓸 수 없습니다");
  await flow.fill(page.getByRole("textbox", { name: /원하는 이미지를 설명/ }), "a lighthouse at dusk");
  await expect(page.getByRole("button", { name: "생성", exact: true })).toBeEnabled();
  await flow.click(page.getByRole("button", { name: "생성", exact: true }));
  await expect(page.getByRole("dialog").locator('[data-credit-block="signInRequired"]')).toBeVisible();
  expect(plans.dryRuns.length).toBeGreaterThan(0);
  expect(plans.submits).toEqual([]);
});

test("loading: the plan dialog waits for the credit read, and shows the confirmation once it answers", async ({ page }) => {
  const { credit, plans } = await serveApp(page, "loading");
  await page.goto("/#create");
  await pickCreditLane(page);
  await expect(costLine(page)).toHaveAttribute("data-credit-state", "loading");
  await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill("a lighthouse at dusk");
  await page.getByRole("button", { name: "생성", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  credit.set("ready");
  credit.release();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog").locator("[data-credit-block]")).toHaveCount(0);
  expect(plans.submits).toEqual([]);
});

test("C3: a credit model is chosen before sign-in, the sign-in is one trip out from the plan dialog, and the same model is still selected after it", async ({ page }) => {
  const { credit, plans } = await serveApp(page, "signedOut");
  // The system browser's sign-in finishes: the cloud login call returns, and the credit read answers `ready` from then on.
  await page.route("**/api/cloud/login", async (route) => { credit.set("ready"); await route.fulfill({ json: { ok: true } }); });
  await page.goto("/#create");
  const flow = startFlow(page);
  await flow.select(laneSelect(page), FAL_ROW);
  await flow.select(modelSelect(page), FIRST_FAL_MODEL);
  await expectRowSelected(modelRow(page, FIRST_FAL_MODEL));
  await flow.fill(page.getByRole("textbox", { name: /원하는 이미지를 설명/ }), "a lighthouse at dusk");
  await flow.click(page.getByRole("button", { name: "생성", exact: true }));
  const dialog = page.getByRole("dialog");
  const block = dialog.locator('[data-credit-block="signInRequired"]');
  await expect(block).toBeVisible();
  expect(plans.submits, "before sign-in nothing is sent").toEqual([]);
  // One consent and one trip to the system browser; the dialog then shows the plan to confirm, not the block.
  await flow.click(block.getByRole("checkbox"));
  await flow.external(() => block.locator("[data-cloud-login-start]").click());
  await expect(dialog.locator("[data-credit-block]")).toHaveCount(0);
  expect(plans.submits, "signing in confirms nothing: the plan still waits for the user").toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expectRowSelected(falOption(page));
  await expectRowSelected(modelRow(page, FIRST_FAL_MODEL));
  await expect(costLine(page)).toHaveAttribute("data-cost", "credits");
  expect(plans.submits).toEqual([]);
});

test("M7: a credit model row states the price the lane catalog carries: each for a firm price, from for a start, and the state where there is no price to state", async ({ page }) => {
  await serveApp(page, "ready");
  await page.goto("/#create");
  await pickCreditLane(page);
  const row = (name: string) => modelRow(page, name);
  await expect(row("GPT Image 2.5 Flare")).toContainText("약 6 크레딧/장");
  await expect(row("GPT Image 2.5 Sunburst")).toContainText("약 9 크레딧부터");
  await expect(row("Nano Banana 2.1")).not.toContainText("크레딧/장");
  await expect(row("Nano Banana 2.1")).not.toContainText("크레딧부터");
});

test("M7: a beta account sees the same price, and a state that cannot say one shows the state in its place", async ({ page }) => {
  const { credit } = await serveApp(page, "readyBeta");
  await page.goto("/#create");
  await pickCreditLane(page);
  await expect(modelRow(page, "GPT Image 2.5 Flare")).toContainText("약 6 크레딧/장");
  credit.set("signedOut");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const flare = modelRow(page, "GPT Image 2.5 Flare");
  await expect(flare).toContainText("HeiTuz 로그인 필요");
  await expect(flare).not.toContainText("크레딧/장");
});

test("A.7: a credit read that failed is a line that reads again, and the state follows the new answer", async ({ page }) => {
  const { credit } = await serveApp(page, "error");
  await page.goto("/#create");
  await pickCreditLane(page);
  const again = costLine(page).getByRole("button", { name: "확인하지 못했어요 · 다시 확인" });
  await expect(again).toBeVisible();
  const before = credit.reads();
  credit.set("ready");
  await again.click();
  await expect(costLine(page)).toHaveAttribute("data-cost", "credits");
  expect(credit.reads()).toBeGreaterThan(before);
});

/** The read-only quote of the form (POST /api/runs/quote): what the cost line states before anything is sent. The fixture records each question it is asked. */
async function serveQuote(page: Page, answer: { status?: number; body: unknown }): Promise<Array<Record<string, unknown>>> {
  const asked: Array<Record<string, unknown>> = [];
  await page.route("**/api/runs/quote", (route) => {
    asked.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ status: answer.status ?? 200, json: answer.body });
  });
  return asked;
}

test("M7: the cost line states the quote's price and the balance: 'about N credits · balance M' for a price, 'from' for a start", async ({ page }) => {
  await serveApp(page, "ready");
  const asked = await serveQuote(page, { body: { credits: 6, basis: "exact", billing: "credits", unavailable: false } });
  await page.goto("/#create");
  await pickCreditLane(page);
  await expect(costLine(page)).toContainText("약 6 크레딧 · 잔액 70");
  await expect(costLine(page)).toHaveAttribute("data-price", "firm");
  expect(asked.length, "the quote is asked for, once the form has sat still").toBeGreaterThan(0);
  // The question is the form's own: a quote id of its own, never the run's, and it carries no ceiling or plan hash.
  expect(Object.keys(asked[0]!).sort()).toEqual(["template"]);
  await page.unroute("**/api/runs/quote");
  await serveQuote(page, { body: { credits: 9, basis: "provisional", billing: "credits", unavailable: false } });
  await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill("a lighthouse at dusk");
  await expect(costLine(page)).toContainText("약 9 크레딧부터 · 잔액 70");
  await expect(costLine(page)).toHaveAttribute("data-price", "provisional");
});

test("M7: where no quote can be had (the product build answers 409 PRODUCT_CREDIT_UNAVAILABLE) the line states the model's price as a start and never stops the run", async ({ page }) => {
  await serveApp(page, "ready");
  await serveQuote(page, { status: 409, body: { error: { code: "PRODUCT_CREDIT_UNAVAILABLE", message: "not yet" } } });
  await page.goto("/#create");
  await pickCreditLane(page);
  await startFlow(page).select(modelSelect(page), FIRST_FAL_MODEL);
  await expect(costLine(page)).toContainText("약 6 크레딧부터 · 잔액 70");
  await expect(costLine(page)).not.toContainText("쓸 수 없");
  await expect(costLine(page)).not.toContainText("견적 없음");
  await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill("a lighthouse at dusk");
  await expect(page.getByRole("button", { name: "생성", exact: true })).toBeEnabled();
});

test("a person who holds credits and has no account connected is shown both ways in the generate slot, and the credit model is one press that sends nothing", async ({ page }) => {
  await serveApp(page, "readyBeta");
  await serveImageAccounts(page, "none");
  const sends: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && /\/api\/(runs|generate|edit)(?:$|[/?])/.test(request.url()) && !/dry/i.test(request.postData() ?? "")) sends.push(request.url()); });
  await page.goto("/#create");
  // The slot's own step is still the account; the line says the other way, and the button is the second one, not the main one.
  await expect(page.locator(".generate-btn--entry")).toHaveText("계정 연결");
  await expect(page.getByText("계정을 연결하거나 크레딧 모델로 만들 수 있어요")).toBeVisible();
  const swap = page.getByRole("button", { name: "크레딧 모델로 바꾸기 · 약 6 크레딧" });
  await expect(swap).toBeVisible();
  await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill("a lighthouse at dusk");
  await startFlow(page).click(swap);
  await expectRowSelected(laneRow(page, FAL_ROW));
  // The account step gave way to the generate button, which has the focus; nothing was started.
  await expect(page.getByRole("button", { name: "생성", exact: true })).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(sends).toEqual([]);
});

test("a person with no credits and no account sees the account step alone: no credit model is offered", async ({ page }) => {
  await serveApp(page, "signedOut");
  await serveImageAccounts(page, "none");
  await page.goto("/#create");
  await expect(page.locator(".generate-btn--entry")).toHaveText("계정 연결");
  await expect(page.getByText("먼저 계정을 연결하세요")).toBeVisible();
  await expect(page.getByRole("button", { name: /크레딧 모델로 바꾸기/ })).toHaveCount(0);
});

test("M7: a model of my own account never asks for a quote and says, on a line in view, that no credits are used", async ({ page }) => {
  await serveApp(page, "ready");
  const asked = await serveQuote(page, { body: { credits: 6, basis: "exact", billing: "credits", unavailable: false } });
  await page.goto("/#create");
  await expect(costLine(page)).toContainText("내 계정 사용 한도로 만들어요 · 크레딧은 쓰지 않아요");
  await expect(costLine(page).locator(".cost-line__text")).toBeVisible();
  expect(asked, "a model of my account has no price to ask").toEqual([]);
});

test("C3: a signed-out credit model has the one HeiTuz sign-in on the cost line itself, and the same model is still chosen once it is signed in", async ({ page }) => {
  const { credit } = await serveApp(page, "signedOut");
  await page.route("**/api/cloud/login", async (route) => { credit.set("ready"); await route.fulfill({ json: { ok: true } }); });
  await page.goto("/#create");
  await pickCreditLane(page);
  await startFlow(page).select(modelSelect(page), FIRST_FAL_MODEL);
  await expectRowSelected(modelRow(page, FIRST_FAL_MODEL));
  const login = page.locator(".cost-line__login");
  await expect(login).toBeVisible();
  const flow = startFlow(page);
  await flow.click(login.getByRole("checkbox"));
  await flow.external(() => login.locator("[data-cloud-login-start]").click());
  expect(flow.count(), "one consent and one trip out").toBe(2);
  await expect(page.locator(".cost-line__login")).toHaveCount(0);
  await expectRowSelected(falOption(page));
  await expectRowSelected(modelRow(page, FIRST_FAL_MODEL));
  await expect(costLine(page)).toHaveAttribute("data-cost", "credits");
});
