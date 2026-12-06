import { test, expect, type Page } from "@playwright/test";
import sharp from "sharp";
import { writeFile } from "node:fs/promises";
import { applyButton, editorStep, panel, preparePhotoPage } from "./_photoEditHarness";
import { serveLibraryResults, solidPng } from "./libraryFixture";

async function openRedEditor(page: Page): Promise<void> {
  await serveLibraryResults(page, 1);
  await page.route("**/generated/lib-0.png", (route) => route.fulfill({ contentType: "image/png", body: solidPng(640, 480, [180, 40, 40]) }));
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
}

async function pixel(png: Buffer, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const offset = (y * info.width + x) * info.channels;
  return [...data.subarray(offset, offset + 3)];
}

test("local levels updates masked pixels, cache and the applied PNG", async ({ page }, info) => {
  const saved: Buffer[] = [];
  await preparePhotoPage(page);
  await page.route("**/generated/lib-0-v1.png*", (route) => route.fulfill({ contentType: "image/png", body: saved[0] ?? solidPng(640, 480, [180, 40, 40]) }));
  await page.route("**/api/canvas-versions?*", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataBuffer();
    if (body) saved.push(body);
    return route.fulfill({ json: { item: { filename: "lib-0-v1.png", url: "/generated/lib-0-v1.png", image: "/generated/lib-0-v1.png",
      canvasVersion: true, canvasSourceFilename: "lib-0.png", canvasMergedAt: Date.now(), createdAt: Date.now(), provider: "oauth" } } });
  });
  await openRedEditor(page);
  await panel(page).getByRole("tab", { name: "마스킹", exact: true }).click();
  await panel(page).getByRole("button", { name: "커스텀", exact: true }).click();
  await panel(page).getByRole("button", { name: "브러시 추가", exact: true }).click();
  const canvas = page.locator("canvas.canvas-retouch-layer");
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Retouch canvas has no layout box");
  await panel(page).getByRole("slider", { name: "크기", exact: true }).fill("60");
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 4 });
  await page.mouse.up();
  await panel(page).locator("summary").filter({ hasText: "레벨" }).click();
  await expect(panel(page).locator("summary").filter({ hasText: "레벨" })).not.toContainText("준비 중");
  const group = panel(page).locator("details:visible").filter({ hasText: "레벨" });
  await group.getByRole("button", { name: "RGB", exact: true }).click();
  const outWhite = group.getByRole("slider", { name: "출력 흰색", exact: true });

  await outWhite.fill("50");
  await panel(page).getByRole("tab", { name: "전체 색감", exact: true }).click();
  const first = await canvas.screenshot({ path: info.outputPath("local-levels-first.png") });
  await panel(page).getByRole("tab", { name: "마스킹", exact: true }).click();
  await outWhite.fill("25");
  await panel(page).getByRole("tab", { name: "전체 색감", exact: true }).click();
  const second = await canvas.screenshot({ path: info.outputPath("local-levels-second.png") });
  await panel(page).getByRole("tab", { name: "마스킹", exact: true }).click();
  await outWhite.fill("50");
  await panel(page).getByRole("tab", { name: "전체 색감", exact: true }).click();
  const finalPreview = await canvas.screenshot({ path: info.outputPath("local-levels-final-preview.png") });
  const firstCenter = await pixel(first, 500, 240);
  const secondCenter = await pixel(second, 500, 240);
  const finalCenter = await pixel(finalPreview, 500, 240);
  expect(firstCenter).not.toEqual(secondCenter);
  expect(await pixel(first, 10, 10)).toEqual(await pixel(second, 10, 10));
  expect(await pixel(second, 10, 10)).toEqual(await pixel(finalPreview, 10, 10));

  await applyButton(page).click();
  await expect(page.locator(".toast__message").filter({ hasText: "보정을 새 버전으로 저장했습니다" })).toBeVisible();
  expect(saved).toHaveLength(1);
  const savedCenter = await pixel(saved[0]!, 500, 240);
  const savedOutside = await pixel(saved[0]!, 10, 10);
  expect(savedCenter).toEqual(finalCenter);
  expect(savedOutside).toEqual([180, 40, 40]);
  await page.screenshot({ path: info.outputPath("local-levels-applied.png"), fullPage: true });
  await writeFile(info.outputPath("local-levels-measurements.json"), JSON.stringify({ firstCenter, secondCenter, finalCenter, savedCenter, savedOutside }, null, 2));
});
