import { assertStubOnlyCalls, expect, seedBrowser, startApp, test } from "./fixtures/appServer";

test("J1 first run generates into the gallery on a configured MiniMax lane", async ({ page }) => {
  // API keys are a development route (D6): the product build the journeys run against has no key form, so the key
  // comes from the app's environment and the journey starts where a first image is made.
  const app = await startApp("minimax");
  try {
    // This isolated journey owns the first generation, not onboarding-popup behavior.
    await seedBrowser(page, { dismissOnboarding: true, provider: "minimax" });
    await page.goto(app.baseUrl);
    await page.locator("nav[aria-label='Main navigation']").getByRole("button", { name: "Create", exact: true }).click();
    await page.locator(".composer__textarea").fill("a red cube");
    await page.getByRole("button", { name: "Generate" }).click();
    await expect(page.locator(".gallery__tile, .result-img, img[alt=result]").first()).toBeVisible({ timeout: 20_000 });
    expect(app.stub.calls.some((call) => call.includes("/image_generation"))).toBeTruthy();
    assertStubOnlyCalls(app.stub);
  } finally {
    await page.close();
    await app.close();
  }
});
