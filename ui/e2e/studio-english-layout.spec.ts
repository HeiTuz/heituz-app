import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('imggen2.locale', 'en');
    localStorage.setItem('imggen2.onboardingDismissed', '1');
    localStorage.setItem('imggen2.workSettingsSeen.v1', '1');
  });
  expect((await (await page.request.get('/api/health')).json()).offlinePreview).toBe(true);
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 960, height: 600 }, { width: 375, height: 812 }]) {
  test(`English menus and JetBrains Mono fit ${viewport.width}px`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    for (const [route, selector] of [['home', '.home-workspace'], ['create', '.create-workspace'], ['library', '.library'],
      ['node', '.node-canvas'], ['photo-edit', '.photo-edit'], ['settings', '.settings-workspace']]) {
      await page.goto(`/#${route}`);
      await expect(page.locator(selector).first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const metrics = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        family: getComputedStyle(document.body).fontFamily,
        fontReady: document.fonts.check('13px "JetBrains Mono"'),
      }));
      expect(metrics.fontReady).toBe(true);
      expect(metrics.family).toContain('JetBrains Mono');
      expect(metrics.overflow, `${route}: horizontal overflow`).toBeLessThanOrEqual(1);
      await page.screenshot({ path: info.outputPath(`${route}.png`) });
    }
    const language = page.getByRole('combobox', { name: 'Language', exact: true });
    await expect(language).toHaveValue('en');
    const labels = await page.locator('[title], [aria-label]').evaluateAll(elements => elements
      .filter(element => element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0)
      .flatMap(element => [element.getAttribute('title') ?? '', element.getAttribute('aria-label') ?? ''])
      .filter(text => /[가-힣]/.test(text)));
    expect(labels).toEqual([]);
  });
}
