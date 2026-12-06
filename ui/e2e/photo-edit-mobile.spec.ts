import { test, expect } from "@playwright/test";
import { openEditorOnPhone, panel, applyButton, sheetToggle, stageRatio, preparePhotoPage } from "./_photoEditHarness";

test.beforeEach(async ({ page }) => preparePhotoPage(page));

const TABS = ["전체 색감", "마스킹", "인물 보정", "프리셋"];

for (const [width, height] of [[375, 812], [390, 844]] as const) {
  test(`phone ${width}x${height}: the retouch card starts folded, keeps the photo half the screen, and 'apply' stays in view`, async ({ page }) => {
    await openEditorOnPhone(page, width, height);
    await expect(page.locator(".photo-edit-editor")).toHaveAttribute("data-sheet", "closed");
    expect(await stageRatio(page)).toBeGreaterThanOrEqual(0.5);
    await expect(sheetToggle(page)).toBeVisible();
    await expect(sheetToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(panel(page).getByRole("tab").first()).not.toBeVisible();
    const apply = await applyButton(page).boundingBox();
    expect(apply).not.toBeNull();
    expect(apply!.x).toBeGreaterThanOrEqual(0);
    expect(apply!.y).toBeGreaterThanOrEqual(0);
    expect(apply!.y + apply!.height).toBeLessThanOrEqual(height);
    expect(apply!.x + apply!.width).toBeLessThanOrEqual(width);
  });

  test(`phone ${width}x${height}: the zoom buttons stay 44px targets and size the photo`, async ({ page }) => {
    await openEditorOnPhone(page, width, height);
    const names = ["축소", "확대", "맞춤", "100%"];
    for (const name of names) {
      const button = page.getByRole("button", { name, exact: true });
      await expect(button).toBeVisible();
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    const image = page.locator(".photo-edit-stage__img");
    await page.getByRole("button", { name: "100%", exact: true }).click();
    await expect(image).toHaveJSProperty("clientWidth", 640);
    await page.getByRole("button", { name: "확대", exact: true }).click();
    await expect(image).toHaveJSProperty("clientWidth", 800);
    await page.getByRole("button", { name: "맞춤", exact: true }).click();
    await expect(page.getByRole("button", { name: "맞춤", exact: true })).toHaveAttribute("aria-pressed", "true");
  });

  test(`phone ${width}x${height}: the screen does not scroll sideways`, async ({ page }) => {
    await openEditorOnPhone(page, width, height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test(`phone ${width}x${height}: the toggle unfolds the tabs and folds the sheet back`, async ({ page }) => {
    await openEditorOnPhone(page, width, height);
    await sheetToggle(page).click();
    await expect(page.locator(".photo-edit-editor")).toHaveAttribute("data-sheet", "open");
    await expect(sheetToggle(page)).toHaveAttribute("aria-expanded", "true");
    // The rail tabs are icons; each one is named for its panel.
    await expect(panel(page).getByRole("tab")).toHaveCount(TABS.length);
    for (const [index, name] of TABS.entries()) await expect(panel(page).getByRole("tab").nth(index)).toHaveAccessibleName(name);
    await expect(sheetToggle(page)).toHaveText("보정 도구 접기");
    await sheetToggle(page).click();
    await expect(page.locator(".photo-edit-editor")).toHaveAttribute("data-sheet", "closed");
    await expect(sheetToggle(page)).toHaveText("보정 도구 펼치기");
    expect(await stageRatio(page)).toBeGreaterThanOrEqual(0.5);
  });
}
