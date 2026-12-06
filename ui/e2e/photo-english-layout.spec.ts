import { test, expect } from "@playwright/test";
import { serveLibraryResults } from "./libraryFixture";

test.beforeEach(async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "en");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  expect((await (await page.request.get("/api/health")).json()).offlinePreview).toBe(true);
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 960, height: 600 }, { width: 375, height: 812 }]) {
  test(`English photo tools fit ${viewport.width}px`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const fixture = await serveLibraryResults(page, 1);
    await page.goto("/#photo-edit");
    await page.getByRole("button", { name: /^Edit this photo:/ }).click();
    const panel = page.locator(".canvas-retouch");
    await expect(panel.locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
    if (viewport.width <= 800) await page.getByRole("button", { name: "Show retouch tools", exact: true }).click();
    await page.evaluate(() => document.fonts.ready);
    for (const tab of ["Global color", "Levels", "Masking", "Portrait", "Presets"]) {
      // Levels is a section of the global color panel; the others are the panels of the side rail.
      if (tab === "Levels") await panel.getByRole("button", { name: "Levels", exact: true }).click();
      else await panel.getByRole("tab", { name: tab, exact: true }).click();
      const body = (await panel.locator(".canvas-retouch__body").boundingBox())!;
      expect(body.height, `${tab}: usable body height`).toBeGreaterThan(40);
      const metrics = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        font: getComputedStyle(document.body).fontFamily,
      }));
      expect(metrics.overflow).toBeLessThanOrEqual(1);
      expect(metrics.font).toContain("JetBrains Mono");
      const labels = await panel.locator("[title], [aria-label]").evaluateAll(elements => elements
        .filter(element => element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0)
        .flatMap(element => [element.getAttribute("title") ?? "", element.getAttribute("aria-label") ?? ""])
        .filter(text => /[가-힣]/.test(text)));
      expect(labels).toEqual([]);
      if (tab === "Levels") {
        const fields = panel.locator(".canvas-retouch__group", { has: page.getByRole("button", { name: "Levels", exact: true }) }).getByRole("spinbutton");
        await expect(fields).toHaveCount(5);
        for (const field of await fields.all()) {
          await field.scrollIntoViewIfNeeded();
          await expect(field).toBeInViewport({ ratio: 1 });
          const bounds = (await field.boundingBox())!;
          const visibleBody = (await panel.locator(".canvas-retouch__body").boundingBox())!;
          expect(bounds.y + bounds.height).toBeLessThanOrEqual(visibleBody.y + visibleBody.height + 1);
        }
        // The levels histogram fits the body whole once it is scrolled to.
        const histogram = panel.locator(".canvas-retouch__group", { has: page.getByRole("button", { name: "Levels", exact: true }) }).locator("canvas.canvas-retouch__histogram");
        await histogram.scrollIntoViewIfNeeded();
        await expect(histogram).toBeInViewport({ ratio: 1 });
      }
      await page.screenshot({ path: info.outputPath(`${tab.toLowerCase().replace(" ", "-")}.png`) });
    }
    expect(fixture.generations).toEqual([]);
  });
}
