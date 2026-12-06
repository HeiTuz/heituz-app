import { test, expect, type Page } from "@playwright/test";
import { editorStep, panel, preparePhotoPage } from "./_photoEditHarness";
import { serveLibraryResults } from "./libraryFixture";

async function openEditor(page: Page): Promise<void> {
  await serveLibraryResults(page, 1);
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
}

test("changing selective color twice refreshes the local mask preview", async ({ page }, info) => {
  await preparePhotoPage(page);
  await openEditor(page);
  await panel(page).getByRole("tab", { name: "마스킹", exact: true }).click();
  await panel(page).getByRole("button", { name: "커스텀", exact: true }).click();
  await panel(page).getByRole("button", { name: "브러시 추가", exact: true }).click();
  const canvas = page.locator("canvas.canvas-retouch-layer");
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Retouch canvas has no layout box");
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 4 });
  await page.mouse.up();
  await panel(page).locator("summary").filter({ hasText: "선택적 색상" }).click();
  await panel(page).getByRole("button", { name: "뉴트럴", exact: true }).click();
  await panel(page).getByRole("button", { name: "절대", exact: true }).click();

  const cyan = panel(page).getByRole("slider", { name: "시안", exact: true });
  await cyan.fill("80");
  const first = await canvas.screenshot({ path: info.outputPath("local-selective-first.png") });
  await cyan.fill("-80");
  const second = await canvas.screenshot({ path: info.outputPath("local-selective-second.png") });
  expect(first.equals(second)).toBe(false);
});
