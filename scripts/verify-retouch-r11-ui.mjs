import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import { chromium } from "../ui/node_modules/playwright/index.mjs";
import { expect } from "../ui/node_modules/@playwright/test/index.mjs";

const [base = "http://127.0.0.1:34617", output = "output/retouch-r11-ui", source] = process.argv.slice(2);
if (!source) throw new Error("source photo required");
const out = resolve(output); await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const report = { captures: [], generationRequests: [], pageErrors: [], saves: [] };
try {
  for (const [width, height] of [[1280, 800], [960, 600], [375, 812]]) for (const theme of ["dark", "light"]) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, isMobile: width < 500, hasTouch: width < 500 });
    await context.addInitScript((theme) => {
      const storage = globalThis.localStorage;
      storage.setItem("imggen2.locale", "ko"); storage.setItem("imggen2.onboardingDismissed", "1");
      storage.setItem("imggen2.workSettingsSeen.v1", "1"); storage.setItem("imggen2.themeMode", theme);
      const draw = globalThis.WebGL2RenderingContext.prototype.drawArrays;
      globalThis.WebGL2RenderingContext.prototype.drawArrays = function (...args) {
        const result = draw.apply(this, args); globalThis.dispatchEvent(new globalThis.Event("r11-draw")); return result;
      };
    }, theme);
    const page = await context.newPage();
    page.on("pageerror", (error) => report.pageErrors.push(error.message));
    page.on("request", (request) => { if (request.method() === "POST" && /\/(generate|edit|login|runs|mpw\/prepare)(?:$|[/?])/.test(request.url())) report.generationRequests.push(request.url()); });
    await page.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin !== base) return route.abort();
      if (route.request().resourceType() !== "document") return route.continue();
      const response = await route.fetch();
      return route.fulfill({ response, body: (await response.text()).replace(/<div role="status" class="offline-preview-banner"[^>]*>[^<]*<\/div>/, "") });
    });
    await page.goto(`${base}/#photo-edit`);
    const imported = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/api/history/import-local"));
    await page.locator('.photo-edit-picker input[type="file"]').setInputFiles(source); assert.equal((await imported).ok(), true);
    const body = page.locator('.canvas-retouch__body');
    await expect(body).not.toHaveAttribute("inert", "");
    const sheet = page.locator(".photo-edit-editor__sheet-toggle");
    if (await sheet.isVisible() && await sheet.getAttribute("aria-expanded") === "false") await sheet.click();
    for (const button of await page.getByRole("button", { name: "알림 닫기", exact: true }).all()) await button.click();
    const panel = page.locator(".canvas-retouch");
    await panel.getByRole("tab", { name: "얼굴", exact: true }).click();
    const capture = async (state) => {
      const file = resolve(out, `${width}-${height}-${theme}-${state}.png`); await page.screenshot({ path: file });
      const overflow = await page.evaluate(() => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth);
      assert.equal(overflow, false); report.captures.push({ width, height, theme, state, file });
    };
    const change = async (label, value) => {
      const slider = panel.getByRole("slider", { name: label, exact: true });
      await expect(slider).toBeEnabled({ timeout: 60000 });
      await page.evaluate(() => { globalThis.r11Draw = new Promise((done) => globalThis.addEventListener("r11-draw", () => done(true), { once: true })); });
      await slider.fill(String(value)); await page.evaluate(() => globalThis.r11Draw);
    };
    await panel.getByRole("button", { name: "목 좌우", exact: true }).click();
    await change("왼쪽 목 폭", 50); await change("오른쪽 목 폭", -50); await capture("neck");
    await panel.getByRole("button", { name: "목 좌우", exact: true }).click();
    await panel.getByRole("button", { name: "볼륨·윤곽·빛", exact: true }).click();
    for (const [label, value] of [["이중턱 정리", 60], ["볼 볼륨", 50], ["이마 볼륨", 50], ["머리 크기", -35], ["얼굴 하이라이트", 50]]) await change(label, value);
    await capture("portrait");
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight; }); await capture("portrait-end");
    await panel.getByRole("button", { name: "볼륨·윤곽·빛", exact: true }).click();
    await panel.getByRole("button", { name: "입", exact: true }).click();
    await change("미소(입꼬리)", 50); await capture("smile");
    if (width === 1280 && theme === "dark") {
      const responseReady = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/canvas-versions/.test(r.url()));
      await panel.getByRole("button", { name: "적용", exact: true }).click();
      const response = await responseReady; assert.equal(response.ok(), true);
      const data = await response.json(); report.saves.push(data);
      const savedResponse = await page.request.get(new URL(data.item.url, base).href); assert.equal(savedResponse.ok(), true);
      const bytes = await savedResponse.body(); await writeFile(resolve(out, "applied.png"), bytes);
      const saved = await sharp(bytes).metadata(), original = await sharp(source).metadata();
      assert.equal(saved.width, original.width); assert.equal(saved.height, original.height);
      report.savedImage = { width: saved.width, height: saved.height, sha256: createHash("sha256").update(bytes).digest("hex"), filename: data.item.filename };
    }
    await context.close();
  }
  assert.equal(report.saves.length, 1); assert.deepEqual(report.generationRequests, []); assert.deepEqual(report.pageErrors, []);
} finally { await writeFile(resolve(out, "ui.json"), JSON.stringify(report, null, 2)); await browser.close(); }
console.log(JSON.stringify({ captures: report.captures.length, saves: report.saves.length, generationRequests: report.generationRequests.length, pageErrors: report.pageErrors.length, savedImage: report.savedImage }));
