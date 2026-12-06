import { test, expect, type Page } from "@playwright/test";
import { serveLibraryResults } from "./libraryFixture";
import { editorStep, panel, preparePhotoPage } from "./_photoEditHarness";

/**
 * The manual number boxes beside the retouch sliders, in English: every slider row shares `RetouchSlider`, so the colour, body,
 * brush and skin sliders each get one box in the value column. Nothing here starts a generation, an edit or a login; the
 * library fixture and the offline preview server answer the screen.
 */

const apply = (page: Page) => panel(page).getByRole("button", { name: "Apply", exact: true });
const row = (page: Page, label: string) => panel(page).locator(".canvas-retouch__slider").filter({ hasText: label });
const box = (page: Page, label: string) => row(page, label).getByRole("spinbutton");
const range = (page: Page, label: string) => row(page, label).getByRole("slider");

test.beforeEach(async ({ page }) => {
  await preparePhotoPage(page);
  // The harness prepares fresh preferences in Korean; this spec drives the panel in English, which the later script wins.
  await page.addInitScript(() => localStorage.setItem("imggen2.locale", "en"));
});

/** Opens the editor on the first fixture result and waits until the retouch preview is ready (the panel body is inert until then). */
async function openEditor(page: Page): Promise<void> {
  await serveLibraryResults(page, 1);
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: /^Edit this photo:/ }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
}

test("every retouch slider carries a number box, and 0.125 typed on Exposure moves that slider", async ({ page }) => {
  await openEditor(page);
  const visible = (role: "slider" | "spinbutton") => panel(page).getByRole(role).filter({ visible: true });
  await expect(visible("spinbutton")).toHaveCount(await visible("slider").count());
  await expect(apply(page)).toBeDisabled();

  await box(page, "Exposure").fill("0.125");
  await box(page, "Exposure").press("Enter");
  await expect(box(page, "Exposure")).toHaveValue("0.125");
  await expect(range(page, "Exposure")).toHaveValue("0.125");
  await expect(apply(page)).toBeEnabled();

  await panel(page).getByRole("tab", { name: "Portrait", exact: true }).click();
  await expect(visible("spinbutton")).toHaveCount(await visible("slider").count());
});

test("a typed value outside the slider's range is refused and the box returns to the slider", async ({ page }) => {
  await openEditor(page);
  await box(page, "Exposure").fill("9");
  await box(page, "Exposure").press("Enter");
  await expect(box(page, "Exposure")).toHaveAttribute("aria-invalid", "true");
  await expect(range(page, "Exposure")).toHaveValue("0");
  await expect(apply(page)).toBeDisabled();

  await box(page, "Exposure").blur();
  await expect(box(page, "Exposure")).toHaveValue("0");
  await expect(box(page, "Exposure")).not.toHaveAttribute("aria-invalid", "true");
});

test("Escape drops a typed value and leaves the slider where it was", async ({ page }) => {
  await openEditor(page);
  await box(page, "Exposure").fill("1.5");
  await box(page, "Exposure").press("Escape");
  await expect(box(page, "Exposure")).toHaveValue("0");
  await expect(range(page, "Exposure")).toHaveValue("0");
  await expect(apply(page)).toBeDisabled();
});
