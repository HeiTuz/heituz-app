import { test, expect } from "@playwright/test";
import { serveLibraryResults } from "./libraryFixture";
import { E2E_ORIGIN } from "./_origin";

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => new URL(route.request().url()).origin === E2E_ORIGIN ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  await serveLibraryResults(page, 1);
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(page.locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
});

test("levels place output arrows above and input arrows below the histogram and keep keyboard adjustment", async ({ page }) => {
  await page.getByRole("button", { name: "레벨", exact: true }).click();
  const graph = page.locator(".canvas-retouch__levels-graph");
  const output = graph.getByRole("group", { name: "출력 레벨", exact: true });
  const input = graph.getByRole("group", { name: "입력 레벨", exact: true });
  const histogram = graph.getByRole("img", { name: "히스토그램", exact: true });
  const [top, middle, bottom] = await Promise.all([output.boundingBox(), histogram.boundingBox(), input.boundingBox()]);
  expect(top).not.toBeNull(); expect(middle).not.toBeNull(); expect(bottom).not.toBeNull();
  if (!top || !middle || !bottom) return;
  expect(top.y + top.height).toBeLessThanOrEqual(middle.y + 1);
  expect(bottom.y).toBeGreaterThanOrEqual(middle.y + middle.height - 1);
  await output.getByRole("slider", { name: "출력 검정", exact: true }).press("ArrowRight");
  await expect(page.getByRole("spinbutton", { name: "출력 검정", exact: true })).toHaveValue("1");
  await input.getByRole("slider", { name: "검정점", exact: true }).press("ArrowRight");
  await expect(page.getByRole("spinbutton", { name: "검정점", exact: true })).toHaveValue("1");
});

test("one curve click creates a point at the cursor and that point can be dragged and deleted", async ({ page }) => {
  await page.getByRole("button", { name: "곡선", exact: true }).click();
  const graph = page.getByRole("group", { name: "톤 커브 편집기", exact: true });
  await expect(graph.getByRole("slider")).toHaveCount(2);
  const box = await graph.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.3);
  await expect(graph.getByRole("slider")).toHaveCount(3);
  const point = graph.getByRole("slider").nth(1);
  expect(Number(await point.getAttribute("aria-valuenow"))).toBeGreaterThan(170);
  await expect(page.getByRole("button", { name: "적용", exact: true })).toBeEnabled();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.25, { steps: 4 });
  await page.mouse.up();
  await expect(graph.getByRole("slider")).toHaveCount(3);
  expect(Number(await point.getAttribute("aria-valuenow"))).toBeGreaterThan(185);
  await page.getByRole("button", { name: "점 삭제", exact: true }).click();
  await expect(graph.getByRole("slider")).toHaveCount(2);
});
