import { expect, test, type Locator, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { startFlow } from "./_flowSteps";
import { expectRowSelected, laneRow } from "./fixtures/modelPicker";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts, serveRunPlans, type RunPlanServer } from "./fixtures/flow";

/**
 * The feedback surfaces of the redesign (plan v2 P4 B2a): the toasts and the error cards sit in astryx's top layer, so a toast over an open
 * dialog can be pressed (the old stack sat under the dialog's backdrop); a first result says where results are kept once; a result that finishes
 * on another screen carries a "view"; an account limit offers a credit model as a quiet second button that only switches the model and stops at
 * the generate button; a 402 and a spend limit carry "add credits". Nothing is generated: the run routes answer with fixture runs and every
 * request that would start one is recorded here and goes nowhere. Actions are counted through `startFlow`, and nothing waits on a clock.
 */

interface RunFixtures {
  /** The POSTs that would have started a run: a spec says "no run was started" from this. */
  readonly submits: string[];
  /** Holds the answer to "how did the run go?" until `release`, so a spec can leave the screen while a run is under way. */
  hold(): void;
  release(): void;
  /** The next run's ending: a finished image, or the code of the step that failed. */
  outcome: { readonly kind: "succeeded" } | { readonly kind: "failed"; readonly code: string } | { readonly kind: "refused"; readonly status: number; readonly code: string };
}

const attempt = (state: string, over: Record<string, unknown> = {}) => ({
  attemptId: `att_${state}`, number: 1, state, supersedes: null, provider: "oauth", model: "gpt-6-luna", renderer: null, providerTaskId: null, stage: null,
  reasonCode: null, reason: null, requestHash: "h", reconcilable: false, result: null, resultText: null, results: [], createdAt: Date.now() - 4000, submittedAt: Date.now() - 4000, finishedAt: null, ...over,
});

/** A run of the create form's one image step, ended the way the fixture says. */
function runOf(requestId: string, outcome: RunFixtures["outcome"]) {
  const succeeded = outcome.kind === "succeeded";
  const code = outcome.kind === "failed" ? outcome.code : null;
  const state = succeeded ? "succeeded" : "failed";
  const image = {
    stepId: "stp_image", ordinal: 0, nodeId: "image", nodeType: "image.generate", requestId: `${requestId}.image`, disposition: "run", dependsOn: [],
    estimate: { unit: "images", amount: 1, source: "fixture" }, reasonCode: code, reason: code ? "fixture failure" : null, state, inputHash: "h",
    reuse: { policy: "never", candidate: null, applied: false }, resultText: null, reusedFromAttemptId: null, clientSnapshot: null,
    attempts: [attempt(state, { finishedAt: Date.now() - 1000, reasonCode: code, reason: code ? "fixture failure" : null, result: succeeded ? { filename: "fixture-result.png" } : null })],
  };
  return {
    schema: "imggen2.run/1", runId: "run_fixture", requestId, sessionId: null, graphVersion: null, mode: "upstream", source: "template", surface: null, state,
    createdAt: Date.now() - 5000, updatedAt: Date.now() - 1000, finishedAt: Date.now() - 1000, planHash: "flow-plan-account",
    provenance: { workflowHash: "wf", template: { id: "basic-image", version: 1 }, bindings: { prompt: "a lighthouse at dusk" } }, summary: null, unchanged: [], spendCap: null, steps: [image],
  };
}

/** The run routes: a dry run is the plan fixture's (`serveRunPlans`), a real submission is recorded and answered by `outcome`, and the run the app then asks about is the ended one. */
async function serveRuns(page: Page): Promise<RunFixtures> {
  let open: () => void = () => undefined;
  let gate: Promise<void> | null = null;
  const fixtures: RunFixtures = {
    submits: [], outcome: { kind: "succeeded" },
    hold() { gate = new Promise<void>((resolve) => { open = resolve; }); },
    release() { gate = null; open(); },
  };
  await page.route(/\/api\/runs(?:\?|$)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST") {
      const body = request.postDataJSON() as { dryRun?: boolean; requestId?: string } | null;
      if (body?.dryRun === true) return route.fallback();
      fixtures.submits.push(request.url());
      const { outcome } = fixtures;
      if (outcome.kind === "refused") return route.fulfill({ status: outcome.status, json: { error: "refused by the fixture", code: outcome.code } });
      return route.fulfill({ json: { run: runOf(body?.requestId ?? "form_fixture", outcome) } });
    }
    const requestId = url.searchParams.get("requestId");
    if (request.method() === "GET" && requestId) {
      if (gate) await gate;
      return route.fulfill({ json: { runs: [runOf(requestId, fixtures.outcome)] } });
    }
    if (request.method() === "GET") return route.fulfill({ json: { runs: [] } });
    return route.fallback();
  });
  return fixtures;
}

const promptBox = (page: Page) => page.getByRole("textbox", { name: /원하는 이미지를 설명/ });
const generateButton = (page: Page) => page.getByRole("button", { name: "생성", exact: true });
const toasts = (page: Page) => page.locator(".toast");
const toastButton = (toast: Locator, name: string | RegExp) => toast.getByRole("button", { name });

interface Served { readonly runs: RunFixtures; readonly plans: RunPlanServer }

/** Serve the app a user with a ChatGPT account sees, with a credit lane whose models are priced (`priced: false`: none has a price), and the run routes above. */
async function serveApp(page: Page, options: { priced?: boolean; seeded?: boolean; credits?: "ready" | "readyBeta" | "signedOut"; available?: number } = {}): Promise<Served> {
  const { priced = true, seeded = false, credits = "ready", available } = options;
  await prepareFlowPage(page);
  // The first-result toast is owed once per device: a spec that is not about it starts as a user who has seen it.
  if (seeded) await page.addInitScript(() => localStorage.setItem("imggen2.toast.firstResultShown.v1", "1"));
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, credits, available === undefined ? {} : { available });
  const plans = await serveRunPlans(page, "account");
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { lanes?: Record<string, { status: string; creditHints?: unknown }> };
    for (const id of ["oauth", "fal"]) if (body.lanes?.[id]) body.lanes[id].status = "ready";
    if (body.lanes?.fal && priced) body.lanes.fal.creditHints = { "gpt-image-2-5-flare": { amount: 6, basis: "firm" }, "gpt-image-2-5-sunburst": { amount: 9, basis: "provisional" } };
    await route.fulfill({ response, json: body });
  });
  return { runs: await serveRuns(page), plans };
}

/** Types a prompt, presses generate and confirms the plan dialog: what a user does to make one image on their own account. */
async function makeOneImage(page: Page, flow = startFlow(page)): Promise<void> {
  await flow.fill(promptBox(page), "a lighthouse at dusk");
  await flow.click(generateButton(page));
  // The plan dialog's own yes (its one primary button): a toast left over from an earlier run can sit in the same layer, so "the last button" is not the yes.
  const dialog = page.getByTestId("run-plan-dialog");
  await expect(dialog).toBeVisible();
  await flow.click(dialog.locator('button[data-variant="primary"]'));
}

const laneSelect = (page: Page) => page.getByRole("combobox", { name: "생성 프로바이더", exact: true });
const modelSelect = (page: Page) => page.getByRole("combobox", { name: "생성 모델", exact: true });
const FIRST_RESULT_KEY = "imggen2.toast.firstResultShown.v1";

test("a toast sits in the page's top layer: with the plan dialog open it can be hit, and its close button takes it away", async ({ page }) => {
  const { runs } = await serveApp(page, { seeded: true });
  runs.outcome = { kind: "refused", status: 402, code: "CREDIT_INSUFFICIENT_BALANCE" };
  await page.goto("/#create");
  await makeOneImage(page);
  const toast = toasts(page).first();
  await expect(toast).toBeVisible();
  // A second press opens the plan dialog (a modal surface) while the toast, which stays until closed, is still up.
  await promptBox(page).fill("a lighthouse at dusk, again");
  await generateButton(page).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const add = toastButton(toast, "크레딧 추가");
  await add.click({ trial: true });
  await toast.getByRole("button", { name: "알림 닫기" }).click();
  await expect(toasts(page)).toHaveCount(0);
});

test("the first result says where results are kept, once: one toast with a view button, the flag is written, and a reload and a second result show none", async ({ page }) => {
  const { runs } = await serveApp(page);
  await page.goto("/#create");
  const flow = startFlow(page);
  await makeOneImage(page, flow);
  const toast = toasts(page);
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("라이브러리에 저장됨");
  await expect(toast).toContainText("생성했습니다");
  await expect(toastButton(toast, "보기")).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), FIRST_RESULT_KEY)).toBe("1");
  expect(runs.submits).toHaveLength(1);
  await page.reload();
  await expect(promptBox(page)).toBeVisible();
  await makeOneImage(page);
  await expect(toasts(page)).toHaveCount(1);
  await expect(toasts(page)).toContainText("생성했습니다");
  await expect(toasts(page)).not.toContainText("라이브러리에 저장됨");
  await expect(toasts(page).getByRole("button", { name: "보기" })).toHaveCount(0);
});

test("pressing view on the first result's toast opens the library", async ({ page }) => {
  await serveApp(page);
  await page.goto("/#create");
  await makeOneImage(page);
  await toastButton(toasts(page), "보기").click();
  await expect(page).toHaveURL(/#library/);
  await expect(toasts(page)).toHaveCount(0);
});

test("a result that finishes on another screen is one toast with a view button that opens it on the create screen; on the create screen it is the plain line", async ({ page }) => {
  const { runs } = await serveApp(page, { seeded: true });
  runs.hold();
  await page.goto("/#create");
  const flow = startFlow(page);
  await makeOneImage(page, flow);
  await flow.click(page.getByRole("button", { name: "라이브러리", exact: true }).first());
  await expect(page).toHaveURL(/#library/);
  runs.release();
  const toast = toasts(page);
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("생성했습니다");
  await expect(toast).not.toContainText("라이브러리에 저장됨");
  await toastButton(toast, "보기").click();
  await expect(page).toHaveURL(/#create/);
  await expect(page.getByRole("button", { name: "기기에 저장" })).toBeVisible();
  // Pressing "view" took the toast away; its exit is over before the next run starts (a modal that opens while a toast is still leaving keeps it on the page: found in the wave 1b merge, not fixed here).
  await expect(toasts(page)).toHaveCount(0);
  // The same result finishing in front of the user is the old one-line toast.
  runs.hold();
  await makeOneImage(page);
  runs.release();
  await expect(toasts(page)).toHaveCount(1);
  await expect(toasts(page).getByRole("button", { name: "보기" })).toHaveCount(0);
});

const LIMIT_TITLE = "계정 사용 한도에 도달했어요";

test("an account limit offers a credit model as a quiet second button: it switches the model and stops at the generate button, and nothing is sent", async ({ page }) => {
  const { runs, plans } = await serveApp(page, { seeded: true });
  runs.outcome = { kind: "failed", code: "OAUTH_RATE_LIMITED" };
  await page.goto("/#create");
  const flow = startFlow(page);
  await makeOneImage(page, flow);
  const card = toasts(page).filter({ hasText: LIMIT_TITLE });
  await expect(card).toHaveCount(1);
  await expect(page.getByRole("alert").filter({ hasText: LIMIT_TITLE })).toHaveCount(1);
  // The main button is still "view accounts"; the credit model is the second one.
  await expect(card.getByRole("button", { name: "계정 보기" })).toHaveCount(1);
  const second = card.getByRole("button", { name: /크레딧 모델로 이어서 만들기/ });
  await expect(second).toHaveCount(1);
  await expect(second).toContainText("약 6 크레딧");
  expect(await card.getByRole("button").count(), "the card has two actions and the close button").toBe(3);
  const submits = runs.submits.length, dryRuns = plans.dryRuns.length;
  await flow.click(second);
  await expectRowSelected(laneRow(page, /크레딧 모델/));
  await expect(generateButton(page)).toBeFocused();
  expect(runs.submits.length, "pressing it sends nothing").toBe(submits);
  expect(plans.dryRuns.length, "and opens no plan: the run still goes through its confirmation").toBe(dryRuns);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(card).toHaveCount(0);
});

test("the card's buttons and its close button are 44px tall, and its second button sits under the first", async ({ page }) => {
  const { runs } = await serveApp(page, { seeded: true });
  runs.outcome = { kind: "failed", code: "OAUTH_RATE_LIMITED" };
  await page.goto("/#create");
  await makeOneImage(page);
  const card = toasts(page).filter({ hasText: LIMIT_TITLE });
  await expect(card).toHaveCount(1);
  const boxes = await card.getByRole("button").evaluateAll((buttons) => buttons.map((button) => { const box = button.getBoundingClientRect(); return { name: button.textContent ?? "", height: Math.round(box.height), width: Math.round(box.width), top: box.top }; }));
  expect(boxes).toHaveLength(3);
  for (const box of boxes) expect(box.height, box.name).toBeGreaterThanOrEqual(44);
  const [main, second] = boxes.filter((box) => !/^$/.test(box.name));
  expect(second!.top, "the quiet second button is under the main one").toBeGreaterThan(main!.top);
});

test("the credit model is not offered where no credit model has a price", async ({ page }) => {
  const { runs } = await serveApp(page, { seeded: true, priced: false });
  runs.outcome = { kind: "failed", code: "OAUTH_RATE_LIMITED" };
  await page.goto("/#create");
  await makeOneImage(page);
  const card = toasts(page).filter({ hasText: LIMIT_TITLE });
  await expect(card).toHaveCount(1);
  await expect(card.getByRole("button", { name: "계정 보기" })).toHaveCount(1);
  await expect(card.getByRole("button", { name: /크레딧 모델로/ })).toHaveCount(0);
});

const CANNOT_RUN = [["signed out", { credits: "signedOut" }], ["with fewer credits than its price", { credits: "readyBeta", available: 3 }]] as const;
for (const [who, options] of CANNOT_RUN) {
  test(`the credit model is offered only to someone who can run it: ${who} gets no second button`, async ({ page }) => {
    const { runs } = await serveApp(page, { seeded: true, ...options });
    runs.outcome = { kind: "failed", code: "OAUTH_RATE_LIMITED" };
    await page.goto("/#create");
    await makeOneImage(page);
    const card = toasts(page).filter({ hasText: LIMIT_TITLE });
    await expect(card).toHaveCount(1);
    await expect(card.getByRole("button", { name: "계정 보기" })).toHaveCount(1);
    await expect(card.getByRole("button", { name: /크레딧 모델로/ })).toHaveCount(0);
  });
}

test("an error card stays until it is closed, while a plain toast goes by itself after a few seconds", async ({ page }) => {
  const { runs } = await serveApp(page, { seeded: true });
  runs.outcome = { kind: "failed", code: "OAUTH_RATE_LIMITED" };
  await page.goto("/#create");
  await makeOneImage(page);
  const card = toasts(page).filter({ hasText: LIMIT_TITLE });
  await expect(card).toHaveCount(1);
  runs.outcome = { kind: "succeeded" };
  await makeOneImage(page);
  const plain = toasts(page).filter({ hasText: "생성했습니다" });
  await expect(plain).toHaveCount(1);
  // The plain toast's own timer takes it away (the wait ends on that, not on a fixed time); the card is still there after it.
  await expect(plain).toHaveCount(0, { timeout: 10_000 });
  await expect(card).toHaveCount(1);
  await card.getByRole("button", { name: "알림 닫기" }).click();
  await expect(card).toHaveCount(0);
});

test("CREDIT_INSUFFICIENT_BALANCE: the failure toast carries \"add credits\" while payments are open, which opens the credits block of the settings and puts focus on it", async ({ page }) => {
  const { runs } = await serveApp(page, { seeded: true });
  runs.outcome = { kind: "refused", status: 402, code: "CREDIT_INSUFFICIENT_BALANCE" };
  await page.goto("/#create");
  const flow = startFlow(page);
  await makeOneImage(page, flow);
  const toast = toasts(page);
  await expect(toast).toHaveCount(1);
  // Astryx's own live region says it, assertively: the toast is announced as the alert it is.
  await expect(page.getByRole("alert").filter({ hasText: /./ })).toHaveCount(1);
  await flow.click(toastButton(toast, "크레딧 추가"));
  await expect(page).toHaveURL(/#settings/);
  await expect(page.locator("#settings-account-plan")).toBeFocused();
});

test("CREDIT_INSUFFICIENT_BALANCE in the beta (payments closed): the button promises only what the block can do, 'view my credits', and goes to the same block", async ({ page }) => {
  const { runs } = await serveApp(page, { seeded: true, credits: "readyBeta" });
  runs.outcome = { kind: "refused", status: 402, code: "CREDIT_INSUFFICIENT_BALANCE" };
  await page.goto("/#create");
  const flow = startFlow(page);
  await makeOneImage(page, flow);
  const toast = toasts(page);
  await expect(toast).toHaveCount(1);
  await expect(toastButton(toast, "크레딧 추가")).toHaveCount(0);
  await flow.click(toastButton(toast, "내 크레딧 보기"));
  await expect(page).toHaveURL(/#settings/);
  await expect(page.locator("#settings-account-plan")).toBeFocused();
});

test("SPEND_CAP_EXCEEDED: the price moved after the confirmation, so the toast says to run again and offers no credit button", async ({ page }) => {
  const { runs } = await serveApp(page, { seeded: true });
  runs.outcome = { kind: "refused", status: 409, code: "SPEND_CAP_EXCEEDED" };
  await page.goto("/#create");
  await makeOneImage(page);
  const toast = toasts(page);
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("다시 실행");
  await expect(page.getByRole("button", { name: /크레딧 추가|내 크레딧 보기/ })).toHaveCount(0);
});

test("no shortfall is said anywhere but where a run was tried: with nothing run, the create, home and library screens carry no credit toast", async ({ page }) => {
  await serveApp(page, { seeded: true });
  for (const hash of ["#create", "#home", "#library"]) {
    await page.goto(`/${hash}`);
    await expect(page.locator(".app")).toBeVisible();
    await expect(toasts(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "크레딧 추가" })).toHaveCount(0);
  }
});
