import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { startFlow } from "./_flowSteps";
import { laneRow } from "./fixtures/modelPicker";
import { FLOW_SCENARIOS, prepareFlowPage, returnFromPayment, serveCreditPlan, serveImageAccounts, servePaymentLink, serveRunPlans, type FlowScenario } from "./fixtures/flow";

/**
 * Every state of the credit confirmation dialog, at a phone width and a desktop width, light and dark: what it looks like and that nothing in it is cut
 * off or runs past the screen (the plan v2 review found that only the full plan had been looked at). Compact (one firm price), provisional (a start, not a
 * price), full (my account and credits), the three blocks (short, over the run's ceiling, beta), and the wait and the return after payment.
 * The checks are geometry; the pictures are kept when IMGGEN2_CAPTURE_DIR names a folder (a person looks at them). Offline preview only: a send is refused.
 */

test.use({ reducedMotion: "reduce" });

const FAL_ROW = /크레딧 모델/;
const FIRST_FAL_MODEL = "GPT Image 2.5 Flare";
const CAPTURE_DIR = process.env.IMGGEN2_CAPTURE_DIR;

async function serveApp(page: Page, scenario: FlowScenario): Promise<void> {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  await servePaymentLink(page);
  await serveCreditPlan(page, scenario.credit, scenario.balance);
  await serveRunPlans(page, scenario.plan, scenario.options);
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { lanes?: Record<string, { status: string; creditHints?: unknown }> };
    for (const id of ["oauth", "fal"]) if (body.lanes?.[id]) body.lanes[id].status = "ready";
    if (body.lanes?.fal) body.lanes.fal.creditHints = { "gpt-image-2-5-flare": { amount: 6, basis: "firm" }, "gpt-image-2-5-sunburst": { amount: 9, basis: "provisional" } };
    await route.fulfill({ response, json: body });
  });
}

async function openDialog(page: Page): Promise<Locator> {
  const flow = startFlow(page);
  await page.goto("/#create");
  // On a phone the form is the sheet the create screen's bar opens (flow brief S4); the plan dialog opens over it.
  if ((page.viewportSize()?.width ?? 1440) <= 800) await page.getByTestId("create-bar").getByRole("button").click();
  const lane = page.getByRole("combobox", { name: "생성 프로바이더", exact: true });
  await expect(laneRow(page, FAL_ROW)).toHaveCount(1);
  await flow.select(lane, FAL_ROW);
  await flow.select(page.getByRole("combobox", { name: "생성 모델", exact: true }), FIRST_FAL_MODEL);
  await flow.fill(page.getByRole("textbox", { name: /원하는 이미지를 설명/ }), "a lighthouse at dusk");
  await flow.click(page.getByRole("button", { name: "생성", exact: true }));
  const dialog = page.getByTestId("run-plan-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Nothing of the dialog is cut off by its own box or the screen: every control and line sits inside both, and the page does not scroll sideways. */
async function expectContained(page: Page, dialog: Locator): Promise<void> {
  const box = (await dialog.boundingBox())!;
  const view = page.viewportSize()!;
  expect(box.x, "the dialog starts on screen").toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, "and ends on screen").toBeLessThanOrEqual(view.width + 0.5);
  const stray = await dialog.evaluate((root) => {
    const frame = root.getBoundingClientRect();
    return [...root.querySelectorAll<HTMLElement>("button, p, h2, dt, dd, label")].filter((node) => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && (rect.left < frame.left - 0.5 || rect.right > frame.right + 0.5);
    }).map((node) => node.textContent?.trim().slice(0, 40) ?? node.tagName);
  });
  expect(stray, "every control and line is inside the dialog").toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), "nothing scrolls sideways").toBe(0);
}

/** A phone's buttons are 44px tall (the HIG's tap target), the confirm and cancel, the details row and the exits of a block alike. */
async function expectTapTargets(dialog: Locator): Promise<void> {
  const small = await dialog.getByRole("button").evaluateAll((buttons) => buttons.map((button) => ({ name: (button.textContent ?? "").trim().slice(0, 30), height: Math.round(button.getBoundingClientRect().height), width: button.getBoundingClientRect().width }))
    .filter((box) => box.width > 0 && box.height < 44));
  expect(small, "buttons under 44px on a phone").toEqual([]);
}

async function keep(page: Page, name: string, theme: string, width: number): Promise<void> {
  if (!CAPTURE_DIR) return;
  mkdirSync(CAPTURE_DIR, { recursive: true });
  await page.screenshot({ path: join(CAPTURE_DIR, `runplan-${name}__${width}__${theme}.png`) });
}

/** A beta account that has not been given credit access: nothing can be run on credits until the operator registers it. */
const BETA_REQUIRED: FlowScenario = { credit: "betaRequired", balance: { available: 0, granted: 0 }, plan: "firm", options: { credits: 6 } };

const VARIANTS: ReadonlyArray<readonly [name: string, scenario: FlowScenario, check: (dialog: Locator, page: Page) => Promise<void>]> = [
  ["compact", FLOW_SCENARIOS.firm, async (dialog) => {
    await expect(dialog.locator("[data-presentation]")).toHaveAttribute("data-presentation", "compact");
    await expect(dialog.getByRole("button", { name: "6 크레딧으로 만들기" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "취소", exact: true })).toBeFocused();
  }],
  ["provisional", FLOW_SCENARIOS.provisional, async (dialog) => {
    await expect(dialog.locator("[data-presentation]")).not.toHaveAttribute("data-presentation", "compact");
    await expect(dialog.getByRole("checkbox")).toBeVisible();
    await expect(dialog.getByText(/최대/)).toHaveCount(0);
    // The reason the price is only a start sits inside the dialog, under the buttons' row or above it, not outside it.
    await expect(dialog.locator("#run-plan-reason")).toBeVisible();
  }],
  ["full", FLOW_SCENARIOS.mixed, async (dialog) => {
    await expect(dialog.locator("[data-presentation]")).toHaveAttribute("data-presentation", "full");
  }],
  ["short", FLOW_SCENARIOS.shortfall, async (dialog) => {
    await expect(dialog.locator('[data-credit-block="insufficientCredits"]')).toBeVisible();
  }],
  ["over-run-cap", FLOW_SCENARIOS.overRunCap, async (dialog) => {
    await expect(dialog.locator('[data-credit-block="overRunCap"]')).toBeVisible();
    await expect(dialog.getByRole("button", { name: "이번 실행 상한을 30 크레딧으로 올리기" })).toBeVisible();
  }],
  ["beta", FLOW_SCENARIOS.beta, async (dialog) => {
    // Credits granted by the operator are credits: the short confirmation, with no block and nothing to buy.
    await expect(dialog.locator("[data-presentation]")).toHaveAttribute("data-presentation", "compact");
    await expect(dialog.locator("[data-credit-block]")).toHaveCount(0);
  }],
  ["beta-required", BETA_REQUIRED, async (dialog) => {
    await expect(dialog.locator('[data-credit-block="creditBetaRequired"]')).toBeVisible();
  }],
];

for (const [width, height] of [[1280, 800], [375, 812]] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const [name, scenario, check] of VARIANTS) {
      test(`${name} at ${width}px, ${theme}: nothing cut off, nothing past the screen`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: theme });
        await page.addInitScript((mode) => localStorage.setItem("imggen2.themeMode", mode), theme);
        await serveApp(page, scenario);
        const dialog = await openDialog(page);
        await check(dialog, page);
        await expectContained(page, dialog);
        if (width === 375) await expectTapTargets(dialog);
        await keep(page, name, theme, width);
      });
    }
    test(`waiting for payment and the return at ${width}px, ${theme}: the dialog goes on in place`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript((mode) => localStorage.setItem("imggen2.themeMode", mode), theme);
      await prepareFlowPage(page);
      await serveImageAccounts(page, "chatgpt");
      await servePaymentLink(page);
      const scenario = FLOW_SCENARIOS.shortfall;
      const credit = await serveCreditPlan(page, scenario.credit, scenario.balance);
      await serveRunPlans(page, scenario.plan, scenario.options);
      await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
      await page.route("**/api/models", async (route) => {
        const response = await route.fetch();
        const body = await response.json() as { lanes?: Record<string, { status: string }> };
        for (const id of ["oauth", "fal"]) if (body.lanes?.[id]) body.lanes[id].status = "ready";
        await route.fulfill({ response, json: body });
      });
      const dialog = await openDialog(page);
      await dialog.getByRole("button", { name: "크레딧 추가" }).click();
      await expect(dialog.locator('[data-payment="waiting"]')).toBeVisible();
      await expectContained(page, dialog);
      await keep(page, "waiting", theme, width);
      await returnFromPayment(page, credit, "ready", { available: 70, granted: 100, plan: true });
      await expect(dialog.locator('[data-payment="resumed"]')).toBeVisible();
      await expect(dialog.getByRole("button", { name: /이어서 실행/ })).toBeVisible();
      await expectContained(page, dialog);
      await keep(page, "resumed", theme, width);
    });
  }
}
