import { expect, test, type Page } from "@playwright/test";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts } from "./fixtures/flow";

/**
 * The command menu (Cmd/Ctrl+K, plan v2 B1): it opens from 801px up, loads its code on the first press, goes to the screens, the settings
 * blocks and the theme, and stands down while a modal is open. Offline preview only.
 */

const palette = (page: Page) => page.getByRole("dialog", { name: "명령 메뉴" });

/** The key is answered once the shell has mounted its listener (and again after a modal closed): the host says so on the root element, then the key is pressed once. */
async function openMenu(page: Page): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute("data-command-menu", "ready");
  await page.keyboard.press("ControlOrMeta+K");
  await expect(palette(page)).toBeVisible();
}

async function pick(page: Page, query: string): Promise<void> {
  await openMenu(page);
  await page.keyboard.type(query);
  // The first row is not highlighted until the arrow key reaches it (astryx's own rule): the row is chosen with ArrowDown, then Enter.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, "signedOut");
  await page.setViewportSize({ width: 1280, height: 900 });
});

test("the key opens the menu and Escape closes it, and the menu's code is fetched only on the first press", async ({ page }) => {
  const chunks: string[] = [];
  page.on("request", (request) => { if (/CommandMenu/.test(request.url())) chunks.push(request.url()); });
  await page.goto("/#home");
  await expect(page.locator(".nav-rail")).toBeVisible();
  expect(chunks).toHaveLength(0);
  await page.keyboard.press("ControlOrMeta+K");
  await expect(palette(page)).toBeVisible();
  expect(chunks.length).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
});

test("a screen, a settings block and the theme are reached from the menu", async ({ page }) => {
  await page.goto("/#home");
  await pick(page, "라이브러리");
  await expect(page).toHaveURL(/#library$/);
  await pick(page, "설정: 크레딧");
  await expect(page).toHaveURL(/#settings$/);
  await expect(page.locator("#settings-account-plan")).toBeFocused();
  await page.goto("/#home");
  await pick(page, "테마: 다크");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("new creation opens the form with the cursor in the prompt, and asset generation opens its screen", async ({ page }) => {
  await page.goto("/#home");
  await pick(page, "새로 만들기");
  await expect(page).toHaveURL(/#create$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("textarea").first()).toBeFocused();
  await pick(page, "에셋 생성");
  await expect(page).toHaveURL(/#asset-gen$/);
});

test("nothing happens at 800px and below, and the menu works from 801px", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/#home");
  await expect(page.locator(".nav-rail--mobile")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+K");
  await expect(palette(page)).toHaveCount(0);
  await page.setViewportSize({ width: 801, height: 900 });
  await expect(page.locator(".nav-rail:not(.nav-rail--mobile)")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+K");
  await expect(palette(page)).toBeVisible();
});

test("an open modal keeps the key: the first-run welcome stays and no menu opens over it", async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem("imggen2.onboardingDismissed"));
  await serveImageAccounts(page, "none");
  await page.goto("/#home");
  const modal = page.locator('[aria-modal="true"]:not(dialog:not([open]))');
  await expect(modal).toBeVisible();
  await page.keyboard.press("ControlOrMeta+K");
  await expect(palette(page)).toHaveCount(0);
  await expect(modal).toBeVisible();
});
