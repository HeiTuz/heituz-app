import { expect, test, type Locator, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { E2E_ORIGIN } from "./_origin";
import { startFlow } from "./_flowSteps";
import { laneRow } from "./fixtures/modelPicker";
import { FLOW_SCENARIOS, prepareFlowPage, serveCreditPlan, serveImageAccounts, serveRunPlans, type FlowScenario } from "./fixtures/flow";

/**
 * The root font size at 125% (a browser set to "large", P6 rem): the sizes the app draws from rem tokens grow with it, and the credit sale path
 * must still work. Three things are read from the browser, which only a browser can compute: the page does not scroll sideways, the two answers
 * of the credit confirmation are inside the screen and fit their labels, and the settings credit block
 * offers its purchase action where a finger or a pointer reaches it. The root is raised by an init script on the page; no fixture is touched.
 * Nothing is generated or paid: the plan, the credit read and the payment link are fixtures, and a send is refused at the network.
 */
test.use({ reducedMotion: "reduce" });

const SCALE = 1.25;
const FAL_ROW = /크레딧 모델/;
const FIRST_FAL_MODEL = "GPT Image 2.5 Flare";
const TOUCH_MIN = 44;
const SIZES = [{ width: 375, height: 812 }, { width: 1280, height: 800 }];

// (The reduced-motion rule gives every element a 10us transition, so a font size read in the same frame can still be the old one: the root is asserted with a retrying matcher.)
// The init script can run before <html> exists, so it sets the size again once the document is parsed.
const scaleRoot = (page: Page, percent = SCALE * 100) => page.addInitScript((value) => {
  const set = () => { if (document.documentElement) document.documentElement.style.fontSize = `${value}%`; };
  set();
  document.addEventListener("DOMContentLoaded", set);
}, percent);
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** A scenario's credit plan on the create screen (the firm price by default): the credit lane's first model, a prompt, and the generate button that opens the confirmation. */
async function openConfirmation(page: Page, scenario: FlowScenario = FLOW_SCENARIOS.firm, percent = SCALE * 100) {
  await prepareFlowPage(page);
  await scaleRoot(page, percent);
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, scenario.credit, scenario.balance);
  await serveRunPlans(page, scenario.plan, scenario.options);
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { lanes?: Record<string, { status: string; creditHints?: unknown }> };
    for (const id of ["oauth", "fal"]) if (body.lanes?.[id]) body.lanes[id].status = "ready";
    if (body.lanes?.fal) body.lanes.fal.creditHints = { "gpt-image-2-5-flare": { amount: 6, basis: "firm" } };
    await route.fulfill({ response, json: body });
  });
  const flow = startFlow(page);
  await page.goto("/#create");
  // On a phone the form is the sheet its bar opens, and the confirmation opens over that sheet.
  if ((page.viewportSize()?.width ?? 1440) <= 800) await page.getByTestId("create-bar").getByRole("button").click();
  await expect(laneRow(page, FAL_ROW)).toHaveCount(1);
  await flow.select(page.getByRole("combobox", { name: "생성 프로바이더", exact: true }), FAL_ROW);
  await flow.select(page.getByRole("combobox", { name: "생성 모델", exact: true }), FIRST_FAL_MODEL);
  await flow.fill(page.getByRole("textbox", { name: /원하는 이미지를 설명/ }), "a lighthouse at dusk");
  await flow.click(page.getByRole("button", { name: "생성", exact: true }));
  const dialog = page.getByTestId("run-plan-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

const inside = async (locator: Locator, viewport: { width: number; height: number }) => {
  const box = await locator.boundingBox();
  expect(box, "the control has a box").toBeTruthy();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  return box!;
};

for (const viewport of SIZES) {
  test(`${viewport.width}px: the root really is 125%, and the credit confirmation keeps both answers on screen`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const dialog = await openConfirmation(page);
    await expect(page.locator("html")).toHaveCSS("font-size", `${16 * SCALE}px`);
    expect(await noSideScroll(page), "no sideways page scroll").toBe(true);
    const confirm = dialog.getByRole("button", { name: "6 크레딧으로 만들기" });
    const cancel = dialog.getByRole("button", { name: "취소", exact: true });
    const [confirmBox, cancelBox] = [await inside(confirm, viewport), await inside(cancel, viewport)];
    await inside(dialog, viewport);
    // The label is not cut: a clipped label would have a scroll width wider than its box.
    expect(await confirm.evaluate((el) => el.scrollWidth <= el.clientWidth), "the confirm label fits").toBe(true);
    if (viewport.width <= 800) {
      expect(confirmBox.height, "a phone's confirm grows with the root, past the touch minimum").toBeGreaterThanOrEqual(TOUCH_MIN * SCALE);
      expect(cancelBox.height).toBeGreaterThanOrEqual(TOUCH_MIN * SCALE);
    }
  });
}

for (const viewport of SIZES) {
  test(`${viewport.width}px: the settings credit block's purchase action is reachable`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.route("**/*", (route) => (new URL(route.request().url()).origin === E2E_ORIGIN ? route.continue() : route.abort()));
    await page.addInitScript(() => {
      localStorage.setItem("imggen2.locale", "ko");
      localStorage.setItem("imggen2.onboardingDismissed", "1");
      localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    });
    await scaleRoot(page);
    const END = Date.UTC(2026, 10, 14, 3);
    await page.route("**/api/credit-plan", (route) => route.fulfill({ json: { state: "ready", view: {
      enrollment: { planId: "plan-s", status: "active", cycleIndex: 0, periodStart: END - 31 * 86_400_000, periodEnd: END, pendingPlanId: null, nextChargeAt: END, cardLabel: "FAKE •••• 4242", failureCode: null },
      plans: [{ planId: "plan-s", priceKrw: 10000, grantCredits: 100, names: { ko: "스몰" } }], addons: [{ addonId: "pack", priceKrw: 5000, credits: 40 }],
      balance: { available: 70, held: 0, spent: 30, expired: 0, granted: 100, nextExpiry: END + 31 * 86_400_000 },
      nextExpiring: { at: END + 31 * 86_400_000, amount: 70 }, everGranted: true, paymentPageUrl: "https://pay.example.test/account/plan",
    } } }));
    await page.goto("/#settings");
    await expect(page.locator("html")).toHaveCSS("font-size", `${16 * SCALE}px`);
    const buy = page.locator("#settings-account-plan").getByRole("button", { name: "크레딧 추가" });
    await buy.scrollIntoViewIfNeeded();
    await expect(buy).toBeVisible();
    await inside(buy, viewport);
    // A trial click checks that nothing covers the button at the point a click would land, without pressing it.
    await buy.click({ trial: true });
    expect(await noSideScroll(page), "no sideways page scroll").toBe(true);
  });
}

// The blocks' exits are buttons whose words grow with the root ("raise this run's ceiling to 30 credits"): on a phone they wrap inside the dialog
// instead of widening it, at 125% and at 150% (the plan v2 review found the ceiling block cut off at both).
const BETA_REQUIRED: FlowScenario = { credit: "betaRequired", balance: { available: 0, granted: 0 }, plan: "firm", options: { credits: 6 } };
for (const percent of [125, 150]) {
  for (const [name, scenario] of [["short", FLOW_SCENARIOS.shortfall], ["over-run-cap", FLOW_SCENARIOS.overRunCap], ["beta-required", BETA_REQUIRED]] as const) {
    test(`375px, root ${percent}%: the ${name} block and its exits stay inside the dialog`, async ({ page }) => {
      await page.setViewportSize(SIZES[0]);
      const dialog = await openConfirmation(page, scenario, percent);
      await expect(page.locator("html")).toHaveCSS("font-size", `${16 * percent / 100}px`);
      await expect(dialog.locator("[data-credit-block]")).toBeVisible();
      expect(await noSideScroll(page), "no sideways page scroll").toBe(true);
      const stray = await dialog.evaluate((root) => {
        const frame = root.getBoundingClientRect();
        return [...root.querySelectorAll<HTMLElement>("button, p, h2, dt, dd, label")].filter((node) => {
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && (rect.left < frame.left - 0.5 || rect.right > frame.right + 0.5 || node.scrollWidth > node.clientWidth + 0.5);
        }).map((node) => node.textContent?.trim().slice(0, 40) ?? node.tagName);
      });
      expect(stray, "every control and line is inside the dialog and uncut").toEqual([]);
    });
  }
}
