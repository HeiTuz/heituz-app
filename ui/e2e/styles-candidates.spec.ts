import { test, expect, type Page, type Route } from "@playwright/test";
import sharp from "sharp";
import { writeFile } from "node:fs/promises";
import { installStylesAssets } from "./styles-assets";
import { E2E_ORIGIN } from "./_origin";

const ORIGIN = E2E_ORIGIN;
const picture = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="200"><rect width="160" height="200" fill="${color}"/></svg>`;
const preset = {
  id: "cohesion-look", title: "Portrait", family: "portrait", date: "2026-10-26", slot: "lunch",
  publishedAt: "2026-10-26T03:00:00.000Z", cover: "/api/presets/feed/thumb/cohesion.webp",
  images: ["/api/presets/feed/thumb/cohesion.webp"], prompt: "warm portrait", aspect: "4:5",
  modelLabel: "GPT Image", source: { kind: "threads" },
};

async function capture(page: Page, path: string, width: number, theme: "light" | "dark") {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  await page.evaluate(async (value) => {
    document.documentElement.dataset.theme = value;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }, theme);
  await page.screenshot({ path, fullPage: true });
}

test("Styles retains two results, reloads them from generation history, and hands off without generating", async ({ page }, info) => {
  const history: Array<Record<string, unknown>> = [];
  const requests: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];
  const navigation: Array<{ target: string; hash: string; selected: string }> = [];
  const measurements: Array<{ width: number; theme: string; images: Array<{ src: string; naturalWidth: number; naturalHeight: number; x: number; y: number; width: number; height: number }> }> = [];
  const photo = await sharp(Buffer.from(picture("#7a905d"))).png().toBuffer();
  const results = await Promise.all(["#b36b48", "#6495ad"].map((color) => sharp(Buffer.from(picture(color))).png().toBuffer()));
  await page.route("**/*", (route) => new URL(route.request().url()).origin === ORIGIN ? route.continue() : route.abort());
  await installStylesAssets(page);
  const feed = (route: Route) => route.fulfill({ json: {
    ok: true, status: "ready", feedVersion: "0123456789abcdef", generatedAt: preset.publishedAt,
    total: 1, families: [{ family: preset.family, count: 1 }], presets: [preset], nextCursor: null,
  } });
  await page.route("**/api/presets/feed?*", feed);
  await page.route("**/api/presets/feed", feed);
  await page.route("**/api/presets/feed/thumb/*", (route) => route.fulfill({ contentType: "image/svg+xml", body: picture("#a26844") }));
  await page.route("**/generated/style-*.png", (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push({ method: "GET", path });
    return route.fulfill({ contentType: "image/png", body: results[path.includes("style-1") ? 0 : 1] });
  });
  await page.route("**/api/history?*", (route) => {
    requests.push({ method: "GET", path: "/api/history" });
    return route.fulfill({ json: { items: history, total: history.length, nextCursor: null } });
  });
  await page.route("**/api/generate", (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    requests.push({ method: "POST", path: "/api/generate", body });
    const index = history.length + 1;
    history.unshift({ filename: `style-${index}.png`, url: `/generated/style-${index}.png`, thumb: `/generated/style-${index}.png`,
      prompt: body.prompt, requestId: body.requestId, createdAt: index, provider: "oauth", format: "png",
      quality: null, size: null, usage: null, webSearchCalls: 0 });
    return route.fulfill({ status: 202, json: { ok: true, requestId: body.requestId, async: true } });
  });
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    // Exercise the device export's download branch rather than the platform share sheet.
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false });
    class TestEvents extends EventTarget {
      readyState = 1;
      constructor() {
        super();
        window.addEventListener("styles-test-done", (event) => {
          this.dispatchEvent(new MessageEvent("done", { data: JSON.stringify((event as CustomEvent).detail) }));
        });
      }
      close() { this.readyState = 2; }
    }
    Object.defineProperty(window, "EventSource", { configurable: true, value: TestEvents });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#styles");
  await page.locator("#styles-photo-input").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: photo });
  await expect(page.locator(".styles-studio__photo:not(.styles-studio__photo--add)")).toHaveCount(1);
  await expect(page.getByTestId("style-apply")).toBeVisible();
  await page.getByLabel("종횡비", { exact: true }).selectOption("16:9");

  for (let index = 1; index <= 2; index += 1) {
    await page.locator(".styles-studio__primary").click();
    await expect.poll(() => requests.filter((request) => request.path === "/api/generate").length).toBe(index);
    const body = requests.filter((request) => request.path === "/api/generate")[index - 1]!.body!;
    expect(String(body.requestId)).toMatch(/^sty_[a-f0-9]{32}_[a-f0-9-]{36}$/);
    expect(body.references).toHaveLength(1);
    expect(body.size).toBe("1824x1024");
    await page.evaluate(({ requestId, filename, index }) => window.dispatchEvent(new CustomEvent("styles-test-done", {
      detail: { requestId, image: `/generated/${filename}`, filename, provider: "oauth", quality: "high",
        size: "1024x1536", prompt: "warm portrait", createdAt: index },
    })), { requestId: body.requestId, filename: `style-${index}.png`, index });
    await expect(page.locator(".styles-studio__candidate")).toHaveCount(index);
    await expect(page.getByTestId("style-candidate")).toHaveCount(index);
    if (index === 1) {
      const firstDownload = page.waitForEvent("download");
      await page.getByRole("button", { name: "기기에 저장", exact: true }).click();
      expect((await firstDownload).suggestedFilename()).toBe("style-1.png");
    }
  }
  expect(requests.filter((request) => request.path === "/api/generate")).toHaveLength(2);
  await expect(page.locator(".styles-studio__preview .styles-studio__image")).toHaveAttribute("src", /style-2\.png/);
  await page.locator('.styles-studio__candidate:has(img[src*="style-1.png"])').click();
  await expect(page.locator(".styles-studio__preview .styles-studio__image")).toHaveAttribute("src", /style-1\.png/);
  await page.getByRole("button", { name: "후보 1과 비교" }).click();
  const primary = page.getByTestId("style-compare-primary");
  const secondary = page.getByTestId("style-compare-secondary");
  await expect(primary).toHaveAttribute("src", /style-1\.png/);
  await expect(secondary).toHaveAttribute("src", /style-2\.png/);
  await expect(page.getByTestId("style-two-candidate-compare")).toBeVisible();
  await expect(page.locator(".styles-studio__chip")).toHaveCount(0);
  for (const theme of ["light", "dark"] as const) {
    for (const width of [390, 1440]) {
      const filename = width === 390 ? `styles-compare-mobile-${theme}.png` : `styles-compare-desktop-${theme}.png`;
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      const images = [];
      for (const image of [primary, secondary]) {
        await expect(image).toBeVisible();
        images.push(await image.evaluate(async (node: HTMLImageElement) => {
          await node.decode();
          const rect = node.getBoundingClientRect();
          return { src: node.currentSrc, naturalWidth: node.naturalWidth, naturalHeight: node.naturalHeight,
            x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        }));
      }
      const path = info.outputPath(filename);
      await capture(page, path, width, theme);
      for (const [index, color] of ["#b36b48", "#6495ad"].entries()) {
        const rendered = images[index]!;
        expect(rendered.naturalWidth).toBeGreaterThan(0);
        expect(rendered.width).toBeGreaterThan(100);
        expect(rendered.height).toBeGreaterThan(100);
        const center = await sharp(path).extract({
          left: Math.floor(rendered.x + rendered.width / 2), top: Math.floor(rendered.y + rendered.height / 2), width: 1, height: 1,
        }).removeAlpha().raw().toBuffer();
        expect([...center.subarray(0, 3)]).toEqual([1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16)));
      }
      measurements.push({ width, theme, images });
    }
  }
  await writeFile(info.outputPath("styles-compare-image-measurements.json"), JSON.stringify(measurements, null, 2));
  await page.getByRole("button", { name: "후보 1과 비교" }).click();
  await expect(page.getByTestId("style-two-candidate-compare")).toHaveCount(0);
  for (const theme of ["light", "dark"] as const) {
    await page.locator(".styles-studio__chip").click();
    await expect(page.locator(".styles-studio__image")).not.toHaveAttribute("src", /style-[12]\.png/);
    await page.locator(".styles-studio__image").evaluate(async (node: HTMLImageElement) => { await node.decode(); });
    await capture(page, info.outputPath(`styles-original-mobile-${theme}.png`), 390, theme);
    await capture(page, info.outputPath(`styles-original-desktop-${theme}.png`), 1440, theme);
    await page.locator(".styles-studio__chip").click();
    await expect(page.locator(".styles-studio__chip")).toHaveAttribute("aria-pressed", "false");
    await capture(page, info.outputPath(`styles-two-mobile-${theme}.png`), 390, theme);
    await capture(page, info.outputPath(`styles-two-desktop-${theme}.png`), 1440, theme);
  }
  expect(requests.filter((request) => request.path === "/api/generate")).toHaveLength(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("style-apply")).toBeInViewport();
  await expect(page.getByRole("button", { name: "기기에 저장", exact: true })).toBeInViewport();
  await page.locator(".styles-studio__controls").evaluate((node) => { node.scrollTop = node.scrollHeight; });
  const scrollOwners = await page.evaluate(() => [...document.querySelectorAll("*")]
    .filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)
    .map((el) => el.id ? `#${el.id}` : el.tagName.toLowerCase() + (el.getAttribute("class") ? `.${el.getAttribute("class")!.trim().split(/\s+/).join(".")}` : ""))
    .concat(document.scrollingElement!.scrollHeight > innerHeight ? ["document"] : []));
  await writeFile(info.outputPath("styles-scroll-owners.json"), JSON.stringify(scrollOwners, null, 2));
  for (const theme of ["light", "dark"] as const) await capture(page, info.outputPath(`styles-actions-mobile-${theme}.png`), 390, theme);
  await page.locator(".styles-studio__controls").evaluate((node) => { node.scrollTop = 0; });
  await capture(page, info.outputPath("styles-primary-rest-desktop-dark.png"), 1440, "dark");
  await page.getByTestId("style-apply").hover();
  await page.screenshot({ path: info.outputPath("styles-primary-hover-desktop-dark.png"), fullPage: true });
  await page.mouse.down();
  await page.screenshot({ path: info.outputPath("styles-primary-pressed-desktop-dark.png"), fullPage: true });
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await page.reload();
  await expect(page.locator(".styles-studio__candidate")).toHaveCount(2);
  await page.locator('.styles-studio__candidate:has(img[src*="style-1.png"])').click();
  await expect(page.locator(".styles-studio__preview .styles-studio__image")).toHaveAttribute("src", /style-1\.png/);
  await expect(page.locator(".styles-studio__saved-hint")).toBeVisible();
  await expect(page.getByRole("button", { name: "기기에 저장", exact: true })).toBeVisible();
  const deviceDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "기기에 저장", exact: true }).click();
  expect((await deviceDownload).suggestedFilename()).toBe("style-1.png");
  expect(requests.filter((request) => request.path === "/api/generate")).toHaveLength(2);

  await page.getByTestId("style-result-more").click();
  await page.getByRole("menuitem", { name: "새 워크플로로" }).click();
  await expect(page).toHaveURL(/#node/);
  navigation.push({ target: "workflow", hash: new URL(page.url()).hash, selected: "style-1.png" });
  await capture(page, info.outputPath("styles-handoff-workflow.png"), 390, "light");
  expect(requests.filter((request) => request.path === "/api/generate")).toHaveLength(2);
  await page.goto("/#styles");
  await expect(page.locator(".styles-studio__candidate")).toHaveCount(2);
  await page.locator('.styles-studio__candidate:has(img[src*="style-1.png"])').click();
  await page.getByRole("main").getByRole("button", { name: "편집", exact: true }).last().click();
  await expect(page).toHaveURL(/#photo-edit/);
  // "Edit" opens the editor on the picked result itself (an edit session), not the picker with a card to continue from.
  await expect(page.locator(".photo-edit-stage__img")).toHaveAttribute("src", /style-1\.png/);
  navigation.push({ target: "photo-edit", hash: new URL(page.url()).hash, selected: "style-1.png" });
  await capture(page, info.outputPath("styles-handoff-photo-edit.png"), 390, "light");

  await page.goto("/#styles");
  await expect(page.locator(".styles-studio__candidate")).toHaveCount(2);
  await page.locator('.styles-studio__candidate:has(img[src*="style-1.png"])').click();
  await page.getByRole("button", { name: "변형", exact: true }).click();
  await expect(page).toHaveURL(/#create/);
  navigation.push({ target: "create", hash: new URL(page.url()).hash, selected: "style-1.png" });
  // On a phone the form is the sheet the create screen's bar opens (flow brief S4).
  // On a phone the handoff asks for the prompt's focus, and the create screen opens its prompt sheet by itself for that.
  if ((page.viewportSize()?.width ?? 1440) <= 800) await expect(page.getByTestId("create-prompt-sheet")).toBeVisible();
  const createPrompt = page.locator(".create-workspace__inputs .composer__textarea");
  await expect(createPrompt).toHaveValue(/warm portrait/);
  await expect(page.locator(".composer__tray-slot:not(.composer__tray-slot--add)")).toHaveCount(1);
  await capture(page, info.outputPath("styles-handoff-create.png"), 390, "light");
  expect(requests.filter((request) => request.path === "/api/generate")).toHaveLength(2);
  expect(requests.some((request) => request.path === "/generated/style-1.png" && request.method === "GET")).toBe(true);
  await writeFile(info.outputPath("styles-requests-navigation.json"), JSON.stringify({ requests, navigation }, null, 2));
  await page.goto("/#styles");
  await page.getByRole("main").getByRole("button", { name: "편집", exact: true }).first().click();
  await page.getByRole("button", { name: "내 사진 1 빼기" }).click();
  await page.getByRole("alertdialog", { name: "내 사진에서 뺄까요?" }).getByRole("button", { name: "내 사진에서 빼기", exact: true }).click();
  await expect(page.locator(".styles-studio__photo:not(.styles-studio__photo--add)")).toHaveCount(0);
});
