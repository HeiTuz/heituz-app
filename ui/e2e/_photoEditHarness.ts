import { expect, type Page } from "@playwright/test";
import { serveLibraryResults } from "./libraryFixture";
import { E2E_ORIGIN } from "./_origin";

export const editorStep = (page: Page) => page.locator('[data-photo-edit-step="editor"]');
export const panel = (page: Page) => page.locator(".canvas-retouch");
export const applyButton = (page: Page) => panel(page).getByRole("button", { name: "적용", exact: true });
export const sheetToggle = (page: Page) => page.locator(".photo-edit-editor__sheet-toggle");

export async function preparePhotoPage(page: Page): Promise<void> {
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
}

export async function openEditorOnPhone(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await serveLibraryResults(page, 3);
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
}

export async function stageRatio(page: Page): Promise<number> {
  const height = page.viewportSize()!.height;
  return ((await page.locator(".photo-edit-stage").boundingBox())!.height) / height;
}
