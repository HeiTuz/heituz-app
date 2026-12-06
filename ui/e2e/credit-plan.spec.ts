import { test, expect, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./_origin";

/**
 * The credit plan block of the settings (P6b) in a real browser, against the offline preview server. That server has no
 * HeiTuz sign-in and mounts no credit route, so every state, "unavailable" included, is a fake answer handed to the page.
 * Opening the payment page is checked as the request the app sends (the address of the page goes to the system browser).
 */
// The screen names a plan by its display name and never shows the internal planId, so each plan carries a name of its own.
const PLANS = [{ planId: "plan-s", priceKrw: 10000, grantCredits: 100, names: { ko: "스몰" } }, { planId: "plan-l", priceKrw: 30000, grantCredits: 400, names: { ko: "라지" } }];
const END = Date.UTC(2026, 10, 14, 3);
const BALANCE = { available: 70, held: 0, spent: 30, expired: 0, granted: 100, nextExpiry: END + 31 * 86_400_000 };
const activeView = {
  enrollment: { planId: "plan-s", status: "active", cycleIndex: 0, periodStart: END - 31 * 86_400_000, periodEnd: END, pendingPlanId: null,
    nextChargeAt: END, cardLabel: "FAKE •••• 4242", failureCode: null },
  plans: PLANS, addons: [{ addonId: "pack", priceKrw: 5000, credits: 40 }], balance: BALANCE,
  nextExpiring: { at: END + 31 * 86_400_000, amount: 70 }, everGranted: true, paymentPageUrl: "https://pay.example.test/account/plan",
};

test.beforeEach(async ({ page }) => {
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

const answer = (page: Page, body: unknown) => page.route("**/api/credit-plan", (route) => route.fulfill({ json: body }));

test("without HeiTuz sign-in the plan block still says coming soon and offers nothing to press", async ({ page }) => {
  // A build with no cloud answers "unavailable". The offline preview server mounts no credit route at all, and a failed read
  // is shown as a failed read (with a button to read again), so the answer a build without a cloud gives is handed to the page.
  await answer(page, { state: "unavailable" });
  await page.goto("/#settings");
  const block = page.locator("#settings-account-plan");
  await expect(block.getByRole("heading", { name: "크레딧 플랜 · 준비 중" })).toBeVisible();
  await expect(block.getByRole("button", { name: "크레딧 플랜 보기" })).toHaveCount(0);
});

test("an active plan shows its facts, and each payment step sends the app to the web payment page", async ({ page }) => {
  await answer(page, { state: "ready", view: activeView });
  await page.route("**/api/credit-plan/link", (route) => route.fulfill({ json: { url: "https://pay.example.test/account/plan?intent=addon" } }));
  await page.goto("/#settings");
  const block = page.locator("#settings-account-plan");
  await expect(block.locator("[data-plan-line]")).toHaveText("스몰 · 월 100 크레딧 · ₩10,000");
  await expect(block).toContainText("다음 결제 2026-11-14");
  await expect(block.getByLabel("1회 실행 크레딧 상한")).toHaveValue("10");
  for (const name of ["플랜 변경", "크레딧 추가", "해지"]) await expect(block.getByRole("button", { name })).toBeVisible();
  const sent = page.waitForRequest((request) => request.url().endsWith("/api/credit-plan/link"));
  await block.getByRole("button", { name: "크레딧 추가" }).click();
  expect((await sent).postDataJSON()).toEqual({ intent: "addon" });
});

test("the per-run credit ceiling is saved on leaving the field, survives a reload, and goes back to the default", async ({ page }) => {
  await answer(page, { state: "ready", view: activeView });
  await page.goto("/#settings");
  const field = page.locator("#settings-account-plan").getByLabel("1회 실행 크레딧 상한");
  await field.fill("25"); await field.blur();
  expect(await page.evaluate(() => localStorage.getItem("imggen2.runCreditCap.v1"))).toBe("25");
  await page.reload();
  await expect(field).toHaveValue("25");
  await page.locator("#settings-account-plan").getByRole("button", { name: "기본값으로" }).click();
  await expect(field).toHaveValue("10");
  expect(await page.evaluate(() => localStorage.getItem("imggen2.runCreditCap.v1"))).toBeNull();
  await field.fill("0"); await field.blur();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  expect(await page.evaluate(() => localStorage.getItem("imggen2.runCreditCap.v1"))).toBeNull();
});

test("a user without a plan picks one from the catalog, and a failed link is told", async ({ page }) => {
  await answer(page, { state: "ready", view: { ...activeView, enrollment: null, everGranted: false, balance: { ...BALANCE, available: 0 }, nextExpiring: null } });
  await page.route("**/api/credit-plan/link", (route) => route.fulfill({ status: 502, json: { error: { code: "CREDIT_PLAN_LINK_REFUSED" } } }));
  await page.goto("/#settings");
  const block = page.locator("#settings-account-plan");
  await expect(block.getByRole("button", { name: "라지 플랜 가입" })).toBeVisible();
  const sent = page.waitForRequest((request) => request.url().endsWith("/api/credit-plan/link"));
  await block.getByRole("button", { name: "라지 플랜 가입" }).click();
  expect((await sent).postDataJSON()).toEqual({ intent: "subscribe", planId: "plan-l" });
  await expect(block.locator("[data-plan-open]")).toContainText("결제 페이지를 열지 못했습니다");
});

/** A page that may not have opened: the window call comes back empty (a pop-up blocker) or throws; the address is offered to copy. */
async function stubWindow(page: Page, mode: "blocked" | "throws") {
  await page.addInitScript((how) => {
    (window as unknown as { __copied: string[] }).__copied = [];
    window.open = () => { if (how === "throws") throw new Error("blocked"); return null; };
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => { (window as unknown as { __copied: string[] }).__copied.push(text); } } });
  }, mode);
}
const ADDRESS = "https://pay.example.test/account/plan?intent=addon";

test("a blocked payment window is not called a failure: the app says what to do and offers the address to copy", async ({ page }) => {
  await stubWindow(page, "blocked");
  await answer(page, { state: "ready", view: activeView });
  await page.route("**/api/credit-plan/link", (route) => route.fulfill({ json: { url: ADDRESS } }));
  await page.goto("/#settings");
  const block = page.locator("#settings-account-plan");
  await block.getByRole("button", { name: "크레딧 추가" }).click();
  await expect(block.locator("[data-plan-open]")).toContainText("열리지 않았다면 아래 주소를 복사해 브라우저에 붙여 넣으세요");
  await expect(block.locator("[data-plan-open]")).not.toContainText("열지 못했습니다");
  await expect(block.getByText(ADDRESS)).toBeVisible();
  await block.getByRole("button", { name: "주소 복사" }).click();
  await expect(block.getByText("주소를 복사했습니다")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual([ADDRESS]);
});

test("a window call that throws is told as not opened, with the address to copy", async ({ page }) => {
  await stubWindow(page, "throws");
  await answer(page, { state: "ready", view: activeView });
  await page.route("**/api/credit-plan/link", (route) => route.fulfill({ json: { url: ADDRESS } }));
  await page.goto("/#settings");
  const block = page.locator("#settings-account-plan");
  await block.getByRole("button", { name: "크레딧 추가" }).click();
  await expect(block.locator("[data-plan-open]")).toContainText("결제 페이지를 열지 못했습니다. 아래 주소를 복사해");
  await expect(block.getByRole("button", { name: "주소 복사" })).toBeVisible();
});

test("an address that is not https is never opened or offered", async ({ page }) => {
  await answer(page, { state: "ready", view: activeView });
  await page.route("**/api/credit-plan/link", (route) => route.fulfill({ json: { url: "http://pay.example.test/plan" } }));
  await page.goto("/#settings");
  const block = page.locator("#settings-account-plan");
  await block.getByRole("button", { name: "크레딧 추가" }).click();
  await expect(block.locator("[data-plan-open]")).toContainText("결제 페이지를 열지 못했습니다. 잠시 뒤");
  await expect(block.getByRole("button", { name: "주소 복사" })).toHaveCount(0);
});
