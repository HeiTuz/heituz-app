import { test, expect, type Page } from "@playwright/test";
import { serveLibraryResults, solidPng } from "./libraryFixture";

const png = solidPng(64, 80, [120, 160, 200]);
const item = (index: number, name: string, areaRatio?: number) => ({
  index, name, width: 64, height: 80, file: `segments/fake/${index}.png`,
  url: `/generated/segments/fake/${index}.png`, ...(areaRatio === undefined ? {} : { areaRatio }),
});

async function prepare(page: Page, width: number, theme: string) {
  const origin = "http://127.0.0.1:34689";
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.fallback() : route.abort());
  await page.addInitScript(({ theme }) => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    localStorage.setItem("imggen2.themeMode", theme);
  }, { theme });
  await serveLibraryResults(page, 2);
  await page.route("**/generated/segments/**", route => route.fulfill({ contentType: "image/png", body: png }));
  await page.setViewportSize({ width, height: width < 800 ? 844 : 1000 });
}

async function openResult(page: Page, width = 1440, theme = "dark") {
  await prepare(page, width, theme);
  await page.goto("/#create");
  await page.locator("img.history-thumb").first().click();
  const panel = page.locator(".segments-panel");
  await expect(panel).toBeVisible();
  if (width < 1180) {
    await expect(panel.locator(".segments-panel__body")).toBeHidden();
    await expect(panel.locator(".segments-panel__peek")).toContainText("세그먼트");
    await page.screenshot({ path: `/tmp/imggen2-segui-result-${width}-${theme}-collapsed.png` });
    await panel.getByRole("button", { name: "세그먼트 펼치기", exact: true }).click();
    await expect(panel.locator(".segments-panel__body")).toBeFocused();
  }
  return panel;
}

for (const width of [1440, 390]) for (const theme of ["dark", "light"]) {
  test(`segments group, save and isolate keys at ${width}px in ${theme}`, async ({ page }, info) => {
    const posts: unknown[] = [];
    await page.route("**/api/segments**", route => {
      if (route.request().method() === "POST") posts.push(route.request().postDataJSON());
      return route.fulfill({ json: { state: "ready", items: [
        item(7, "고양이"), item(19, "고양이"), item(40, "나무", 0.002), item(90, "작은 먼지", 0.001),
      ] } });
    });
    const panel = await openResult(page, width, theme);
    expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
    await expect(panel.locator(".segments-panel__group")).toHaveCount(2);
    await expect(panel).not.toContainText("작은 먼지");
    await panel.locator("summary").filter({ hasText: "고양이 (2)" }).click();
    await expect(panel.locator("img")).toHaveCount(4);
    const downloadEvent = page.waitForEvent("download");
    await panel.getByRole("link", { name: "고양이 19 PNG 저장" }).click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toBe("고양이-19.png");
    await panel.getByRole("link", { name: "고양이 19 PNG 저장" }).focus();
    for (const key of ["ArrowRight", "Home", "End", "Delete", "Backspace"]) await page.keyboard.press(key);
    await expect(page.locator(".result-preview-frame .result-img")).toHaveAttribute("src", /lib-0\.png/);
    expect(posts).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const bounds = await panel.boundingBox(), preview = await page.locator(".result-preview-frame").boundingBox();
    if (!bounds || !preview) throw new Error("result layout is missing");
    if (width >= 1180) expect(bounds.x).toBeGreaterThanOrEqual(preview.x + preview.width);
    else {
      expect(bounds.height).toBeCloseTo(page.viewportSize()!.height * 0.7, 0);
      expect(bounds.y).toBeLessThan(preview.y + preview.height);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    }
    await page.screenshot({ path: `/tmp/imggen2-segui-result-${width}-${theme}-expanded.png` });
    await page.screenshot({ path: info.outputPath(`segments-${width}-${theme}.png`), fullPage: true });
    if (width < 1180) {
      await page.keyboard.press("Escape");
      await expect(panel.locator(".segments-panel__body")).toBeHidden();
      await expect(panel.locator(".segments-panel__toggle")).toBeFocused();
      await panel.locator(".segments-panel__toggle").click();
      await panel.locator(".segments-panel__toggle").click();
      await expect(panel.locator(".segments-panel__body")).toBeHidden();
    }
  });
}

test("older image starts only by click, shows processing and retries failure explicitly", async ({ page }, info) => {
  let state = "none", posts = 0;
  await page.route("**/api/segments**", route => {
    if (route.request().method() === "POST") { posts += 1; state = posts === 1 ? "running" : "ready"; }
    return route.fulfill({ json: { state, items: state === "ready" ? [item(7, "고양이")] : [] } });
  });
  const panel = await openResult(page);
  await expect(panel.getByRole("button", { name: "이미지 분할", exact: true })).toBeVisible();
  expect(posts).toBe(0);
  await panel.getByRole("button", { name: "이미지 분할", exact: true }).click();
  await expect(panel.getByRole("status")).toHaveText("이미지를 분할하고 있습니다.");
  await page.screenshot({ path: info.outputPath("processing.png") });
  state = "failed";
  await expect(panel.getByRole("alert")).toBeVisible();
  expect(posts).toBe(1);
  await page.screenshot({ path: info.outputPath("failed.png") });
  await panel.getByRole("button", { name: "다시 시도", exact: true }).click();
  await expect(panel.getByRole("status")).toHaveText("분할 완료");
  expect(posts).toBe(2);
});

test("long lists initially show eight groups and allow showing all and folding back", async ({ page }) => {
  await page.route("**/api/segments**", route => route.fulfill({ json: {
    state: "ready", items: Array.from({ length: 11 }, (_, index) => item(index, `그룹 ${index}`)),
  } }));
  const panel = await openResult(page);
  await expect(panel.locator(".segments-panel__group")).toHaveCount(8);
  await panel.getByRole("button", { name: "전체 11개 그룹 보기" }).click();
  await expect(panel.locator(".segments-panel__group")).toHaveCount(11);
  await panel.getByRole("button", { name: "8개 그룹만 보기" }).click();
  await expect(panel.locator(".segments-panel__group")).toHaveCount(8);
});

for (const width of [1440, 390]) for (const theme of ["dark", "light"]) {
  test(`photo edit segments require a button press at ${width}px in ${theme}`, async ({ page }) => {
    let posts = 0;
    await page.route("**/api/segments**", route => {
      if (route.request().method() === "POST") posts += 1;
      return route.fulfill({ json: { state: posts ? "ready" : "none",
        items: posts ? Array.from({ length: 10 }, (_, index) => item(index, `조각 ${index}`)) : [] } });
    });
    await prepare(page, width, theme);
    await page.goto("/#photo-edit");
    await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
    if (width < 800) await page.locator(".photo-edit-editor__sheet-toggle").click();
    const section = page.locator(".segments-panel--photo");
    const start = section.getByRole("button", { name: "이미지 분할", exact: true });
    await expect(start).toBeVisible();
    await expect(start).toBeEnabled();
    expect(posts).toBe(0);
    await page.screenshot({ path: `/tmp/imggen2-segui-photo-${width}-${theme}-waiting.png` });
    await start.click();
    await expect(section.locator(".segments-panel__group")).toHaveCount(8);
    expect(posts).toBe(1);
    await section.getByRole("button", { name: "전체 10개 그룹 보기" }).click();
    await expect(section.locator(".segments-panel__group")).toHaveCount(10);
    await section.getByRole("button", { name: "8개 그룹만 보기" }).click();
    await expect(section.locator(".segments-panel__group")).toHaveCount(8);
    await section.getByRole("heading", { name: "세그먼트", exact: true }).scrollIntoViewIfNeeded();
    await expect(section.getByRole("heading", { name: "세그먼트", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `/tmp/imggen2-segui-photo-${width}-${theme}-ready.png` });
    await section.getByRole("button", { name: "전체 10개 그룹 보기" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `/tmp/imggen2-segui-photo-${width}-${theme}-end.png` });
  });
}

test("photo edit reuses the signed-out invite without uploading", async ({ page }) => {
  const methods: string[] = [];
  await page.route("**/api/segments**", route => {
    methods.push(route.request().method());
    return route.fulfill({ json: { state: "signedOut", items: [] } });
  });
  await prepare(page, 1440, "dark");
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  const section = page.locator(".segments-panel--photo");
  await expect(section.getByRole("button", { name: "구글로 시작하기" })).toBeVisible();
  await expect(section.getByRole("button", { name: "구글로 시작하기" })).toBeDisabled();
  expect(methods).toEqual(["GET"]);
});

test("signed-out image prompts login without submitting on browse", async ({ page }, info) => {
  const methods: string[] = [];
  await page.route("**/api/segments**", route => {
    methods.push(route.request().method());
    return route.fulfill({ json: { state: "signedOut", items: [] } });
  });
  const panel = await openResult(page);
  await expect(panel.getByRole("status")).toHaveText("이미지를 사람, 옷, 소품 조각으로 나눠 드려요.");
  await expect(panel.getByRole("button", { name: "구글로 시작하기" })).toBeDisabled();
  expect(methods).toEqual(["GET"]);
  await page.screenshot({ path: info.outputPath("signed-out.png") });
});
