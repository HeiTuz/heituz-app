import { test, expect } from "@playwright/test";
import { serveLibraryResults } from "./libraryFixture";

for (const width of [1440, 390]) {
  test(`create keyboard navigation starts only from a visible result at ${width}px`, async ({ page }) => {
    const origin = String(test.info().project.use.baseURL);
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.addInitScript(() => {
      localStorage.setItem("imggen2.locale", "ko");
      localStorage.setItem("imggen2.onboardingDismissed", "1");
      localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
      localStorage.setItem("imggen2.selectedFilename", "lib-1.png");
    });
    const observed = await serveLibraryResults(page, 3);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.goto("/#create");
    const thumbs = page.locator(".history-thumb img");
    await expect(thumbs).toHaveCount(3);
    await expect(page.locator(".canvas img")).toHaveCount(0);
    await page.locator("body").click({ position: { x: width - 4, y: 300 } });
    for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]) {
      await page.keyboard.press(key);
      await expect(page.locator(".canvas img")).toHaveCount(0);
      await expect(page.locator(".history-thumb.active")).toHaveCount(0);
    }
    await thumbs.nth(1).click();
    await expect(page.locator(".canvas img").first()).toHaveAttribute("src", /lib-1\.png/);
    // The thumbnail is a button and keeps the focus it was clicked with; the shortcut keys leave a focused button alone, so the focus is let go first.
    await page.locator("body").click({ position: { x: width - 4, y: 300 } });
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".canvas img").first()).toHaveAttribute("src", /lib-2\.png/);
    await expect(page.locator(".canvas img").first()).toBeVisible();
    await expect.poll(() => page.locator(".canvas img").first().evaluate(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`visible-anchor-${width}.png`) });
    expect(observed.generations).toEqual([]);
  });
}
