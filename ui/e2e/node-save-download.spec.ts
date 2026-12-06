import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { solidPng } from "./libraryFixture";

const pixels = solidPng(640, 480, [80, 120, 160]);

/**
 * A phone does not fit this graph: its zoom floor is 1 (canvasMinZoom), the two nodes together are wider than the screen, and fitView centres what it
 * cannot fit. The rest is reached by panning, which is the design, so the spec pans the way a person does (a drag on the bare pane) until the save
 * button is whole on screen. A wide window needs no pan and the drag is skipped.
 */
async function panSaveButtonIntoView(page: Page) {
  const button = page.getByRole("button", { name: "이 이미지 저장", exact: true });
  const view = page.viewportSize();
  const box = await button.boundingBox();
  if (!view || !box) throw new Error("the save button has no box");
  const margin = 12;
  const target = Math.max(margin, Math.min(box.x, view.width - margin - box.width));
  const dx = Math.round(target - box.x);
  if (dx === 0) return;
  // A bare point of the pane (not a node, an edge, a control or a panel) far enough from the edge to take the whole drag.
  const start = await page.evaluate((shift) => {
    const pane = document.querySelector(".react-flow__pane")!.getBoundingClientRect();
    for (let y = pane.top + pane.height * 0.5; y < pane.bottom - 120; y += 24) {
      for (let x = pane.right - 8; x > pane.left + 8; x -= 8) {
        if (x + shift < 4 || x + shift > window.innerWidth - 4) continue;
        if (document.elementFromPoint(x, y)?.classList.contains("react-flow__pane")) return { x, y };
      }
    }
    return null;
  }, dx);
  if (!start) throw new Error("no bare pane point to drag from");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y, { steps: 8 });
  await page.mouse.up();
}

async function openSavedResult(page: Page, count = 1) {
  const origin = String(test.info().project.use.baseURL);
  const session = { id: "save-download", title: "저장 확인", graphVersion: 0, createdAt: 1, updatedAt: 1,
    nodes: [
      { id: "result", x: 0, y: 0, data: { provider: "grok", prompt: "fixture", status: "ready", imageUrl: "/generated/download.png",
        batchImages: Array.from({ length: count }, (_, index) => ({ nodeId: `result-${index}`, url: index ? `/generated/download-${index}.png` : "/generated/download.png" })) } },
      { id: "save", x: 400, y: 0, data: { nodeType: "image-save" } },
    ], edges: [{ id: "out", source: "result", target: "save", data: { sourceHandle: "images-out", targetHandle: "images-in" } }] };
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    localStorage.setItem("imggen2.activeSessionId", "save-download");
  });
  const submits: string[] = [];
  const downloads: string[] = [];
  page.on("download", file => downloads.push(file.suggestedFilename()));
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route("**/api/sessions**", route => route.fulfill({ json: route.request().method() === "PUT"
    ? { ok: true, graphVersion: 1 } : new URL(route.request().url()).pathname === "/api/sessions"
      ? { sessions: [{ ...session, nodeCount: 2 }] } : { session } }));
  await page.route("**/api/runs**", route => {
    if (route.request().method() === "POST" && route.request().postDataJSON()?.dryRun !== true) submits.push(route.request().url());
    return route.abort();
  });
  let status = 404;
  await page.route("**/generated/download*.png", route => route.request().resourceType() === "image" || status === 200
    ? route.fulfill({ contentType: "image/png", body: pixels })
    : status === 0 ? route.abort("failed") : route.fulfill({ status, body: "fixture download failure" }));
  await page.goto("/#node");
  await expect(page.locator(".image-save-node")).toBeVisible();
  await page.locator(".react-flow__controls-fitview").click();
  // fitView moves the canvas for a moment (an animation) and the button is measured where it is then, so the pan is measured again until the button is whole on screen.
  await expect(async () => {
    await panSaveButtonIntoView(page);
    await expect(page.getByRole("button", { name: "이 이미지 저장", exact: true })).toBeInViewport({ ratio: 0.99, timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  return { submits, downloads, allowDownload: () => { status = 200; }, failDownload: () => { status = 404; }, disconnect: () => { status = 0; } };
}

for (const width of [1440, 390]) {
  test(`single image failure and retry preserve bytes at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    const fixture = await openSavedResult(page);
    const save = page.getByRole("button", { name: "이 이미지 저장", exact: true });
    await save.click();
    await expect(page.locator(".toast__message").filter({ hasText: "이미지를 내려받지 못했습니다. 다시 시도해 주세요." })).toBeVisible();
    await expect(page.locator(".image-save-node__done")).toHaveText("");
    expect(fixture.downloads).toEqual([]);
    await page.screenshot({ path: test.info().outputPath(`failure-${width}.png`) });
    await page.locator(".toast__dismiss").first().click();
    fixture.allowDownload();
    const received = page.waitForEvent("download");
    await save.click();
    const file = await received;
    expect(file.suggestedFilename()).toBe("download.png");
    const path = await file.path();
    expect(path).not.toBeNull();
    if (!path) throw new Error("Missing downloaded file");
    expect(await readFile(path)).toEqual(pixels);
    await expect(page.locator(".image-save-node__done")).toHaveText("이 이미지를 받았습니다");
    await page.screenshot({ path: test.info().outputPath(`success-${width}.png`) });
    expect(fixture.submits).toEqual([]);
  });
}

test("enlarged image also reports a failed download", async ({ page }) => {
  await openSavedResult(page);
  await page.getByRole("button", { name: "이미지 크게 보기", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "이 장 저장", exact: true }).click();
  await expect(page.locator(".toast__message").filter({ hasText: "이미지를 내려받지 못했습니다. 다시 시도해 주세요." })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".image-save-node__done")).toHaveText("");
});

test("network failure offers download retry without a reload action", async ({ page }) => {
  const fixture = await openSavedResult(page);
  fixture.disconnect();
  const save = page.getByRole("button", { name: "이 이미지 저장", exact: true });
  await save.click();
  await expect(page.locator(".toast__message").filter({ hasText: "이미지를 내려받지 못했습니다. 다시 시도해 주세요." })).toBeVisible();
  await expect(page.locator(".image-save-node__done")).toHaveText("");
  await expect(page.locator(".toast__cta")).toHaveCount(0);
  expect(fixture.downloads).toEqual([]);
  fixture.allowDownload();
  const received = page.waitForEvent("download");
  await save.click();
  expect((await received).suggestedFilename()).toBe("download.png");
  await expect(page.locator(".image-save-node__done")).toHaveText("이 이미지를 받았습니다");
});

test("failed ZIP retry clears the previous success without downloading an error", async ({ page }) => {
  const fixture = await openSavedResult(page, 2);
  fixture.allowDownload();
  const save = page.getByRole("button", { name: "모두 저장 (ZIP)", exact: true });
  const received = page.waitForEvent("download");
  await save.click();
  await received;
  await expect(page.locator(".image-save-node__done")).toHaveText("2장을 ZIP으로 받았습니다");
  fixture.failDownload();
  await save.click();
  await expect(page.locator(".toast__message").filter({ hasText: "이미지를 내려받지 못했습니다. 다시 시도해 주세요." })).toBeVisible();
  await expect(page.locator(".image-save-node__done")).toHaveText("");
  expect(fixture.downloads).toEqual(["HeiTuz-images.zip"]);
});
