import { test, expect } from "@playwright/test";
import { E2E_ORIGIN } from "./_origin";

/**
 * The phone bar: six tabs (styles, create, photo edit, library, "More", settings) of at least 44px, with home, workflows,
 * and Agent in the "More" sheet. The same flow as the mobile navigation test in j8-composer-transitions.spec.ts,
 * which needs its own app server; this one runs against the offline preview. Nothing may send a request to a provider.
 */

const TABS = ["스타일", "만들기", "편집", "라이브러리", "더보기", "설정"];

test("phone settings uses one row of tabs and its last section remains reachable", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/#settings");
  const chips = page.locator(".settings-tabbar [data-tab-value]");
  await expect(chips).toHaveCount(4);
  const tops = await chips.evaluateAll((elements) => elements.map((element) => Math.round(element.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  await chips.last().click();
  await expect(chips.last()).toHaveAttribute("aria-current", "true");
  const content = page.locator(".settings-content");
  await content.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  // The app tab lands on the first app section; the last one (about) is reached by reading on, and its end is above the phone bar.
  await expect(page.locator("#about")).toBeInViewport();
  const lastControl = content.locator("button:visible").last();
  await lastControl.scrollIntoViewIfNeeded();
  await lastControl.click({ trial: true });
  const bottom = await lastControl.evaluate((element) => element.getBoundingClientRect().bottom);
  const navTop = await page.locator(".nav-rail--mobile").evaluate((element) => element.getBoundingClientRect().top);
  expect(bottom).toBeLessThanOrEqual(navTop);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test.beforeEach(async ({ page }) => {
  // Never connect to providers, and use fresh browser preferences for each test.
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== E2E_ORIGIN) return route.abort();
    return route.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  const health = await page.request.get("/api/health");
  expect((await health.json()).offlinePreview).toBe(true);
});

for (const width of [375, 390]) {
  test(`phone bar ${width}: six tabs of 44px or more, all in view, and workflows through "More"`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#home");
    const nav = page.locator(".nav-rail--mobile");
    const tabs = nav.getByRole("button");
    await expect(tabs).toHaveCount(TABS.length);
    expect(await tabs.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")))).toEqual(TABS);
    const boxes = await tabs.evaluateAll((buttons) => buttons.map((button) => {
      const r = button.getBoundingClientRect();
      return { width: r.width, height: r.height, left: r.left, right: r.right };
    }));
    for (const box of boxes) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    // No scrolling needed: the last tab (settings) ends inside the bar.
    expect(boxes[boxes.length - 1]!.right).toBeLessThanOrEqual(width);
    expect(await nav.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

    // Workflows has no tab; it is a row of the sheet.
    await expect(nav.getByRole("button", { name: "워크플로", exact: true })).toHaveCount(0);
    const more = nav.getByRole("button", { name: "더보기", exact: true });
    const sheet = page.getByRole("dialog", { name: "더보기", exact: true });
    await expect(sheet).toHaveCount(0);
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(sheet).toBeVisible();
    // Every row of the sheet is a full-width 44px target; workflows and Agent are among them.
    const rows = await sheet.getByRole("button").evaluateAll((buttons) => buttons.map((button) => ({ name: button.getAttribute("aria-label"), height: button.getBoundingClientRect().height })));
    expect(rows.map((row) => row.name)).toEqual(expect.arrayContaining(["워크플로", "에이전트"]));
    for (const row of rows) expect(row.height).toBeGreaterThanOrEqual(44);
    const workflows = sheet.getByRole("button", { name: "워크플로", exact: true });
    expect((await workflows.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await workflows.click();
    await expect(sheet).toHaveCount(0);
    await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "node");
    await expect(page).toHaveURL(/#node$/);
    await expect(more).toHaveClass(/is-active/);
    await expect(more).toHaveAttribute("aria-current", "true");
    await expect(nav.getByRole("button", { name: "설정", exact: true })).toBeInViewport({ ratio: 0.99 });
    await more.click();
    await sheet.getByRole("button", { name: "에이전트", exact: true }).click();
    await expect(page.getByRole("main", { name: "에이전트", exact: true })).toBeVisible();
  });
}

test("the More sheet closes on Escape and on the scrim, keeps the bar out of reach while it is open, and a row goes to its screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#home");
  const nav = page.locator(".nav-rail--mobile");
  const more = nav.getByRole("button", { name: "더보기", exact: true });
  const sheet = page.getByRole("dialog", { name: "더보기", exact: true });
  await more.click();
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(more).toBeFocused();

  await more.click();
  await page.mouse.click(20, 20); // the scrim above the page (ui/Sheet's own)
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "home");

  // The sheet is a modal now: the bar's own tabs are under its scrim, so a press there closes the sheet and goes nowhere.
  await more.click();
  await expect(sheet).toBeVisible();
  const covered = await nav.getByRole("button", { name: "만들기", exact: true }).evaluate((tab) => {
    const box = tab.getBoundingClientRect();
    return !tab.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  expect(covered).toBe(true);
  await sheet.getByRole("button", { name: "워크플로", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "node");
});

test("the \"needs a check\" row of the More sheet leaves focus on the sheet it opens, and closing that sheet returns to the bar", async ({ page }) => {
  await page.route("**/api/runs/holds", (route) => route.fulfill({ json: { holds: [{
    runId: "run-1", requestId: "req-1", attemptId: "attempt-1", state: "uncertain", stage: null, reconcilable: true, reasonCode: null,
    reason: null, surface: "generate", intentKey: "intent-1", sessionId: null, prompt: "a cat in a forest", provider: "gpt", model: "gpt-image",
    createdAt: 1_700_000_000_000,
  }] } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#home");
  const nav = page.locator(".nav-rail--mobile");
  const more = nav.getByRole("button", { name: /^더보기/ });
  const sheet = page.getByRole("dialog", { name: "더보기" });
  await more.click();
  await sheet.getByRole("button", { name: /^확인 필요/ }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator("#hold-center-title")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#hold-center")).toHaveCount(0);
  await expect(more).toBeFocused();
});
