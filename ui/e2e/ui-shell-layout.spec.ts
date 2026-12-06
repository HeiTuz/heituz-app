import { expect, test, type Page } from "@playwright/test";
import { creditAnswerOf, planViewOf, prepareFlowPage, serveCreditPlan, serveImageAccounts } from "./fixtures/flow";

/**
 * The shell (plan v2 B1): the desktop rail is the astryx SideNav, an icon strip until it is opened; the phone keeps its six-tab bar; the
 * common area (one-line notice, balance button) answers the account and credit state. Offline preview only; nothing reaches a provider.
 */

const desktopRail = (page: Page) => page.locator(".nav-rail:not(.nav-rail--mobile)");
/** The rail's width, or -1 while astryx has the collapsing and the opening rail on screen together. */
const railWidth = (page: Page) => page.evaluate(() => {
  const rails = document.querySelectorAll(".nav-rail:not(.nav-rail--mobile)");
  return rails.length === 1 ? rails[0]!.getBoundingClientRect().width : -1;
});
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
});

for (const width of [1280, 1440]) {
  test(`${width}px: the rail is an icon strip beside the screen, named, and nothing scrolls sideways`, async ({ page }) => {
    await serveCreditPlan(page, "signedOut");
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#home");
    const rail = desktopRail(page);
    await expect(rail).toBeVisible();
    await expect(rail).toHaveAttribute("aria-label", "기본 내비게이션");
    const box = (await rail.boundingBox())!;
    expect(box.x).toBe(0);
    expect(box.width).toBeGreaterThanOrEqual(40);
    expect(box.width).toBeLessThanOrEqual(56);
    // Every screen starts where the rail ends: the rail's width and the grid column are one value.
    const screen = (await page.locator(".home-workspace").boundingBox())!;
    expect(screen.x).toBeGreaterThanOrEqual(box.width - 1);
    expect(screen.x).toBeLessThanOrEqual(box.width + 1);
    expect(await sideways(page)).toBe(0);
    // The items are buttons named by their labels (the icon strip shows them as tooltips).
    for (const name of ["홈", "만들기", "스타일", "편집", "라이브러리", "설정"]) await expect(rail.getByRole("button", { name, exact: true })).toBeVisible();
    await expect(rail.getByRole("button", { name: "홈", exact: true })).toHaveAttribute("aria-current", "page");
  });
}

test("the strip's toggle opens the rail with its section titles, and the choice is kept across a reload", async ({ page }) => {
  await serveCreditPlan(page, "signedOut");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#home");
  await expect(desktopRail(page)).toBeVisible();
  const strip = await railWidth(page);
  await page.getByRole("button", { name: "사이드바 펼치기" }).click();
  await expect.poll(() => railWidth(page)).toBeGreaterThan(160);
  for (const title of ["다듬기·모으기", "고급"]) await expect(page.locator(".nav-rail").getByText(title, { exact: true })).toBeVisible();
  const open = await railWidth(page);
  const screen = (await page.locator(".home-workspace").boundingBox())!;
  expect(Math.abs(screen.x - open)).toBeLessThanOrEqual(1);
  expect(await sideways(page)).toBe(0);
  await page.reload();
  await expect.poll(() => railWidth(page)).toBe(open);
  await page.getByRole("button", { name: "사이드바 접기" }).click();
  await expect.poll(() => railWidth(page)).toBe(strip);
});

test("a rail item goes where the old rail went: create is the form, edit and settings keep their screens", async ({ page }) => {
  await serveCreditPlan(page, "signedOut");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#home");
  const rail = desktopRail(page);
  await rail.getByRole("button", { name: "만들기", exact: true }).click();
  await expect(page).toHaveURL(/#create$/);
  await rail.getByRole("button", { name: "라이브러리", exact: true }).click();
  await expect(page).toHaveURL(/#library$/);
  await rail.getByRole("button", { name: "설정", exact: true }).click();
  await expect(page).toHaveURL(/#settings$/);
  await expect(rail.getByRole("button", { name: "설정", exact: true })).toHaveAttribute("aria-current", "page");
});

test("English names the landmark 'Main navigation'", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("imggen2.locale", "en"));
  await serveCreditPlan(page, "signedOut");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#home");
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
});

test("375px: the rail gives way to the bar of six tabs, and the page does not scroll sideways", async ({ page }) => {
  await serveCreditPlan(page, "signedOut");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/#home");
  await expect(page.locator(".nav-rail--mobile")).toBeVisible();
  await expect(desktopRail(page)).toBeHidden();
  await expect(page.locator(".nav-rail--mobile").getByRole("button")).toHaveCount(6);
  expect(await sideways(page)).toBe(0);
});

test("the balance button is for someone who holds credits, and it opens the credit block of the settings", async ({ page }) => {
  await serveCreditPlan(page, "ready", { available: 70, granted: 100 });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#create");
  const balance = page.getByTestId("rail-balance");
  await expect(balance).toBeVisible();
  await expect(balance).toHaveAccessibleName("크레딧 70");
  await balance.click();
  await expect(page).toHaveURL(/#settings$/);
  await expect(page.locator("#settings-account-plan")).toBeFocused();
});

test("without credits there is no balance button", async ({ page }) => {
  await serveCreditPlan(page, "signedOut");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#create");
  await expect(desktopRail(page)).toBeVisible();
  await expect(page.getByTestId("rail-balance")).toHaveCount(0);
});

test("a low balance is one line that can be closed, and it stays closed for the grant period", async ({ page }) => {
  await serveCreditPlan(page, "readyBeta", { available: 5, granted: 100 });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#create");
  const notice = page.getByTestId("shell-notice-lowBalance");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("크레딧이 얼마 남지 않았어요");
  await expect(page.getByText(/부족/)).toHaveCount(0);
  await notice.getByRole("button", { name: "알림 닫기" }).click();
  await expect(notice).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("imggen2.notice.lowBalanceDismissed.v1"))).not.toBeNull();
  await page.reload();
  await expect(desktopRail(page)).toBeVisible();
  await expect(page.getByTestId("shell-notice-lowBalance")).toHaveCount(0);
});

test("a payment that failed is one line with a way to the credit block", async ({ page }) => {
  await prepareFlowPage(page);
  const answer = creditAnswerOf("ready", { available: 70 });
  if (answer?.state !== "ready") throw new Error("a ready answer was expected");
  const view = planViewOf({ plan: true, available: 70 });
  await page.route("**/api/credit-plan", (route) => route.fulfill({
    json: { ...answer, view: { ...view, enrollment: { ...view.enrollment!, status: "past_due", failureCode: "CARD_DECLINED" } } },
  }));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#create");
  const notice = page.getByTestId("shell-notice-pastDue");
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "결제 확인" }).click();
  await expect(page).toHaveURL(/#settings$/);
});
