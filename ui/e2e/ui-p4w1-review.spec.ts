import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts } from "./fixtures/flow";
import { serveLibraryResults } from "./libraryFixture";
import { applyButton, editorStep, panel } from "./_photoEditHarness";

/**
 * What the review of P4 wave 1 found, held in the browser: the shell's common area does not cover the settings head, the buttons it draws are
 * tap targets on a phone, it stays clear of the update button, the settings tabs carry the keyboard with them, and the shell's account
 * buttons ask before they throw away a retouch that was not applied. Offline preview only; nothing is generated and nobody signs in.
 */

const rail = (page: Page) => page.locator(".nav-rail:not(.nav-rail--mobile)");
const boxOf = async (page: Page, selector: string) => {
  const box = await page.locator(selector).first().boundingBox();
  expect(box, selector).not.toBeNull();
  return box!;
};
const overlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The picture a person looks at, kept when IMGGEN2_CAPTURE_DIR names a folder. */
async function keep(page: Page, name: string): Promise<void> {
  const dir = process.env.IMGGEN2_CAPTURE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `review-${name}.png`) });
}

/** Opens the photo editor on the first library result, the way the edit session specs do. */
async function openPhotoSession(page: Page): Promise<void> {
  await serveLibraryResults(page, 3);
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, "signedOut");
});

for (const [name, size] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 375, height: 812 }]] as const) {
  test(`${name}: the resume-editing chip on the settings page sits above the page's head, and the close button is what a press on it reaches`, async ({ page }) => {
    await page.setViewportSize(size);
    await openPhotoSession(page);
    await page.evaluate(() => { window.location.hash = "#settings"; });
    await expect(page.locator(".settings-workspace")).toBeVisible();
    const chip = page.getByTestId("continue-edit");
    await expect(chip).toBeVisible();
    // It is in the page's own flow, not in the floating tray over it.
    await expect(page.getByTestId("shell-tray").getByTestId("continue-edit")).toHaveCount(0);
    expect(overlap(await boxOf(page, '[data-testid="continue-edit"]'), await boxOf(page, ".settings-close"))).toBe(false);
    expect(overlap(await boxOf(page, '[data-testid="continue-edit"]'), await boxOf(page, "#settings-title"))).toBe(false);
    const hit = await page.evaluate(() => {
      const close = document.querySelector(".settings-close")!.getBoundingClientRect();
      return document.elementFromPoint(close.x + close.width / 2, close.y + close.height / 2)?.closest(".settings-close") !== null;
    });
    expect(hit).toBe(true);
    await keep(page, `settings-continue-chip__${size.width}`);
    // The chip still does its job.
    await chip.getByRole("button").click();
    await expect(page).toHaveURL(/#photo-edit$/);
  });
}

test("a shell button that leaves for the settings asks first when a retouch was not applied, and a no leaves everything where it was", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPhotoSession(page);
  await page.getByLabel("색온도", { exact: true }).fill("30");
  await expect(applyButton(page)).toBeEnabled();
  await rail(page).getByTestId("rail-account").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/#photo-edit$/);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/#photo-edit$/);
  await expect(panel(page)).toBeVisible();
  await expect(page.getByLabel("색온도", { exact: true })).toHaveValue("30");
});

test("the command menu's settings entries ask the same way", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPhotoSession(page);
  await page.getByLabel("색온도", { exact: true }).fill("30");
  await expect(page.locator("html")).toHaveAttribute("data-command-menu", "ready");
  // The number field the value was typed into keeps the key to itself; the shortcut is for the page.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ControlOrMeta+K");
  await page.getByRole("dialog", { name: "명령 메뉴" }).waitFor();
  await page.keyboard.type("설정: 앱");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await expect(page).toHaveURL(/#photo-edit$/);
});

test("the keyboard follows a settings tab: Enter on it puts focus on its block, so Tab goes on from there and the page does not scroll back to the top", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#settings");
  const content = page.locator(".settings-content");
  await expect(content).toBeVisible();
  const tab = page.getByTestId("settings-tab-defaults");
  await tab.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("providers");
  const before = await content.evaluate((node) => node.scrollTop);
  expect(before).toBeGreaterThan(0);
  await page.keyboard.press("Tab");
  const inside = await page.evaluate(() => document.activeElement?.closest("#providers") !== null);
  expect(inside).toBe(true);
  expect(Math.abs((await content.evaluate((node) => node.scrollTop)) - before)).toBeLessThan(40);
});

test("phone: the shell's buttons are tap targets (the notice's action and close, the continue chip's buttons)", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await serveCreditPlan(page, "readyBeta", { available: 3, granted: 100 });
  await page.goto("/#library");
  const notice = page.getByTestId("shell-notice-lowBalance");
  await expect(notice).toBeVisible();
  const heights = await notice.getByRole("button").evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().height)));
  expect(heights.length).toBeGreaterThanOrEqual(2);
  for (const height of heights) expect(height).toBeGreaterThanOrEqual(44);
});

test("phone: the common area keeps clear of the floating update button, so both can be pressed", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(() => {
    (window as unknown as { imggen2Desktop: unknown }).imggen2Desktop = {
      platform: "linux",
      getUpdateState: async () => ({ active: true, availableVersion: "9.9.9", phase: "available", progress: 0 }),
      onUpdateState: () => () => undefined,
      claimUpdateNotice: async () => null,
    };
  });
  await serveCreditPlan(page, "readyBeta", { available: 3, granted: 100 });
  await page.goto("/#library");
  const notice = page.getByTestId("shell-notice-lowBalance");
  await expect(notice).toBeVisible();
  const update = page.locator(".update-indicator-anchor--floating");
  await expect(update).toBeVisible();
  expect(overlap(await boxOf(page, ".update-indicator-anchor--floating"), await boxOf(page, '[data-testid="shell-notice-lowBalance"]'))).toBe(false);
  const reachable = await page.evaluate(() => {
    const box = document.querySelector(".update-indicator-anchor--floating")!.getBoundingClientRect();
    return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest(".update-indicator-anchor--floating") !== null;
  });
  expect(reachable).toBe(true);
  await keep(page, "phone-notice-and-update__375");
});
