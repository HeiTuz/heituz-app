import { test, expect } from "@playwright/test";
import { startFlow } from "./_flowSteps";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts } from "./fixtures/flow";

/**
 * The first run on a phone (flow brief F2): the common area of the shell stands a connect card above the styles screen (a phone starts there),
 * and a connection starts from it in two actions. The window is 375x812 on purpose: the layout, not a desktop window made narrow, is what is
 * measured. The welcome is a page-load event ("later" was said), so these start from what is left once it is put away; flow-first-run.spec.ts
 * has the welcome itself. The home screen's own connect card keeps working (it is B5's).
 */

test.use({ viewport: { width: 375, height: 812 } });

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page, { onboardingDismissed: true, workSettingsSeen: true });
  await serveImageAccounts(page, "none");
  await serveCreditPlan(page, "unavailable");
  await page.route("**/api/auth/switch", (route) => route.fulfill({ json: { sessionId: "0123456789abcdef", verificationUrl: "https://login.example.test/approve", flow: "browser" } }));
  await page.route("**/api/auth/switch/*", (route) => route.fulfill({ json: { status: "pending" } }));
});

test("F2: on a phone the styles screen's common card starts a connection in two actions, with no modal in the way", async ({ page }) => {
  const flow = startFlow(page);
  await page.goto("/#styles");
  expect(page.viewportSize()).toEqual({ width: 375, height: 812 });
  await expect(page.locator(".app")).toHaveAttribute("data-mobile", "1");
  const card = page.getByTestId("phone-connect-card");
  await expect(card).toBeVisible();
  await flow.click(card.getByRole("button", { name: "계정 연결" })); // 1: the card opens the connection block of the settings
  await expect(page.locator(".settings-workspace")).toBeVisible();
  expect(await flow.modalCount()).toBe(0);
  // 2: the sign-in is a trip out of the app; the button that starts it is that trip.
  const login = page.getByRole("button", { name: "ChatGPT 연결" });
  await expect(login).toBeInViewport();
  await flow.external(() => login.click());
  // The button gave way to the waiting state: the login was started, nothing was approved or connected.
  await expect(login).toHaveCount(0);
  expect(flow.count()).toBeLessThanOrEqual(2);
  expect(await flow.modalCount()).toBe(0);
});

test("the card is not drawn on another screen, and the home screen's own card still starts a connection", async ({ page }) => {
  await page.goto("/#library");
  await expect(page.locator(".nav-rail--mobile")).toBeVisible();
  await expect(page.getByTestId("phone-connect-card")).toHaveCount(0);
  // Away from the styles screen the one-line notice says it instead.
  await expect(page.getByTestId("shell-notice-connectNeeded")).toBeVisible();
  await page.goto("/#home");
  await expect(page.getByRole("button", { name: "계정 연결" }).first()).toBeVisible();
});

test("a phone that is already connected sees no connect card and no first-image card on the home screen", async ({ page }) => {
  await serveImageAccounts(page, "chatgpt");
  await page.goto("/#styles");
  await expect(page.locator(".nav-rail--mobile")).toBeVisible();
  await expect(page.getByTestId("phone-connect-card")).toHaveCount(0);
  await page.goto("/#home");
  await expect(page.getByTestId("home-card-create")).toBeVisible();
  await expect(page.locator(".home-connect__action")).toHaveCount(0);
  await expect(page.getByTestId("connected-next-step")).toHaveCount(0);
});
