import { test, expect } from "@playwright/test";
import { E2E_ORIGIN } from "./_origin";

/**
 * The credit-plan link on the home card (P5b S11) opens the settings and puts focus on the plan block. The settings page
 * scrolls its content to the section's top when it opens; that scroll must not undo the block's own scroll, or focus lands on
 * a block that is below the fold. Only a browser sees where the block ends up. Runs against the offline preview server.
 */
test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== E2E_ORIGIN) return route.abort();
    return route.continue();
  });
  // The home card only offers the credit-plan link once a plan answers: the offline preview has no sign-in, so a ready answer is faked.
  await page.route("**/api/credit-plan", (route) => route.fulfill({ json: { state: "ready", view: {
    enrollment: null, plans: [], addons: [], balance: { available: 0, held: 0, spent: 0, expired: 0, granted: 0, nextExpiry: null },
    nextExpiring: null, everGranted: false, paymentPageUrl: "https://pay.example.test/account/plan",
  } } }));
  // The offline preview cannot read the key list, which the home card says as "could not check"; here the answer is "no key", so the connect strip shows.
  await page.route("**/api/keys/status", (route) => route.fulfill({ json: { gemini: { configured: false }, vertex: { configured: false } } }));
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "en");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  const health = await page.request.get("/api/health");
  expect((await health.json()).offlinePreview).toBe(true);
});

test("the credit-plan link on the home card lands on the plan block, focused and in view", async ({ page }) => {
  await page.goto("/#home");
  await page.getByRole("button", { name: "Credit plans", exact: true }).click();
  await expect(page).toHaveURL(/#settings$/);
  await expect(page.locator("#settings-account-plan")).toBeFocused();
  await expect(page.locator("#settings-account-plan-title")).toBeInViewport({ ratio: 0.9 });
});

test("the connect button of the same card lands on the connections block, focused and in view", async ({ page }) => {
  await page.goto("/#home");
  await page.locator(".home-connect__action").click();
  await expect(page.locator("#settings-account-connections")).toBeFocused();
  await expect(page.locator("#settings-account-connections-title")).toBeInViewport({ ratio: 0.9 });
});
