import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import { chromium } from "../ui/node_modules/playwright/index.mjs";

const base = process.argv[2] ?? "http://127.0.0.1:34617";
const out = resolve(process.argv[3] ?? "output/retouch-ui");
await mkdir(out, { recursive: true });
const source = resolve(out, "source.png");
const width = 900, height = 700;
const raw = Buffer.alloc(width * height * 3);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const i = (y * width + x) * 3;
  raw[i] = Math.round(x / (width - 1) * 255);
  raw[i + 1] = Math.round(y / (height - 1) * 255);
  raw[i + 2] = Math.round((1 - x / (width - 1)) * (1 - y / (height - 1)) * 255);
}
await sharp(raw, { raw: { width, height, channels: 3 } }).png().toFile(source);
const cube = resolve(out, "axis-filter.cube");
const rows = ['TITLE "Axis swap test"', 'LUT_3D_SIZE 64'];
for (let b = 0; b < 64; b++) for (let g = 0; g < 64; g++) for (let r = 0; r < 64; r++) rows.push(`${b / 63} ${r / 63} ${g / 63}`);
await writeFile(cube, rows.join("\n"));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const report = { captureMode: "제품 UI 검증: 테스트 서버가 주입하는 offline-preview-banner만 제외, CSP/API 안전장치는 유지", captures: [], saves: [], generationRequests: [], errors: [], imported: [], filterPreviews: [] };
try {
  for (const [w, h] of [[1280, 800], [960, 600], [375, 812]]) for (const theme of ["dark", "light"]) {
    const context = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, isMobile: w < 500, hasTouch: w < 500 });
    await context.addInitScript((theme) => {
      const localStorage = globalThis.localStorage;
      localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1");
      localStorage.setItem("imggen2.workSettingsSeen.v1", "1"); localStorage.setItem("imggen2.themeMode", theme);
      const originalUpload = globalThis.WebGL2RenderingContext.prototype.texImage3D;
      globalThis.WebGL2RenderingContext.prototype.texImage3D = function (...args) {
        const result = originalUpload.apply(this, args);
        globalThis.dispatchEvent(new globalThis.Event("retouch-lut-upload"));
        return result;
      };
    }, theme);
    const page = await context.newPage();
    page.on("pageerror", (error) => report.errors.push(error.message));
    page.on("request", (request) => {
      if (request.method() === "POST" && /\/(generate|edit|login|runs|mpw\/prepare)(?:$|[/?])/.test(request.url())) report.generationRequests.push(request.url());
    });
    await page.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin !== base) return route.abort();
      if (route.request().resourceType() !== "document") return route.continue();
      const response = await route.fetch();
      const html = (await response.text()).replace(/<div role="status" class="offline-preview-banner"[^>]*>[^<]*<\/div>/, "");
      return route.fulfill({ response, body: html });
    });
    await page.goto(`${base}/#photo-edit`);
    const imported = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/api/history/import-local"));
    await page.locator('.photo-edit-picker input[type="file"]').setInputFiles(source);
    const response = await imported; assert.equal(response.ok(), true); report.imported.push(await response.json());
    for (const close of await page.getByRole("button", { name: "알림 닫기", exact: true }).all()) await close.click();
    await page.locator('.canvas-retouch__body:not([inert])').waitFor({ state: "attached" });
    const sheet = page.locator(".photo-edit-editor__sheet-toggle");
    if (await sheet.isVisible() && await sheet.getAttribute("aria-expanded") === "false") await sheet.click();
    await page.locator('.canvas-retouch__body:not([inert])').waitFor({ state: "visible" });
    const panel = page.locator(".canvas-retouch");
    const body = panel.locator(".canvas-retouch__body");
    const watchUpload = () => page.evaluate(() => {
      globalThis.__retouchUpload = new Promise((done) => globalThis.addEventListener("retouch-lut-upload", () => done(true), { once: true }));
    });
    const uploaded = () => page.evaluate(() => globalThis.__retouchUpload);
    const capture = async (name) => {
      const file = resolve(out, `${w}-${h}-${theme}-${name}.png`);
      await page.screenshot({ path: file });
      const geometry = await page.evaluate(() => ({
        viewport: [globalThis.innerWidth, globalThis.innerHeight], overflow: globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
        theme: globalThis.document.documentElement.dataset.theme,
      }));
      assert.equal(geometry.overflow, false, `${name} viewport overflow`);
      report.captures.push({ name, w, h, theme, file, geometry });
    };
    await panel.getByRole("tab", { name: "전체 색감", exact: true }).click();
    const names = ["HSL 색상", "4-way 컬러 그레이딩", "선택 색상(CMYK)", "캘리브레이션", "토닝"];
    for (const [index, name] of names.entries()) {
      if (index === 3) await panel.getByRole("button", { name: "색상 보정", exact: true }).click();
      const target = panel.getByRole("button", { name, exact: true });
      if (await target.getAttribute("aria-expanded") !== "true") await target.click();
      const group = target.locator("../..");
      const slider = group.locator('input[type="range"]').first();
      await watchUpload();
      await slider.fill(index === 4 ? "45" : "35");
      await uploaded();
      await capture(`grade-${index}`);
      if (index === 0) {
        await group.getByRole("button", { name: "범위 보기", exact: true }).click(); await capture("range");
        await group.getByRole("button", { name: "범위 보기", exact: true }).click();
      }
      if (index === 4) { await body.evaluate((el) => { el.scrollTop = el.scrollHeight; }); await capture("grade-end"); }
    }
    await panel.getByRole("tab", { name: "마스킹", exact: true }).click();
    await panel.getByRole("button", { name: "커스텀", exact: true }).click();
    for (const [kind, name] of [["linear", "선형 추가"], ["radial", "방사형 추가"], ["brush", "브러시 추가"]]) {
      await panel.getByRole("button", { name, exact: true }).click();
      await panel.locator("#retouch-locals-panel").getByRole("slider", { name: "노출", exact: true }).fill("0.7");
      if (kind === "linear") {
        const handle = page.getByRole("button", { name: "시작점", exact: true });
        await handle.focus(); await handle.press("ArrowRight");
      }
      if (kind === "brush") {
        const canvas = page.locator(".canvas-retouch-layer");
        const box = await canvas.boundingBox(); assert.ok(box);
        await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.3);
        await page.mouse.down(); await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.5, { steps: 6 }); await page.mouse.up();
        const undo = panel.getByRole("button", { name: "스트로크 취소", exact: true });
        assert.equal(await undo.isEnabled(), true); await undo.click(); assert.equal(await undo.isEnabled(), false);
      }
      await body.evaluate((el) => { el.scrollTop = 0; }); await capture(`local-${kind}`);
    }
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight; }); await capture("local-end");
    await panel.getByRole("tab", { name: "전체 색감", exact: true }).click();
    await panel.getByRole("button", { name: "필터", exact: true }).click();
    assert.equal(await panel.locator("select option:disabled").count(), 49);
    await watchUpload();
    await panel.locator('input[type="file"]').setInputFiles(cube);
    await panel.locator('select option[value="axis-filter"]').waitFor({ state: "attached" });
    await uploaded();
    assert.equal(await panel.getByLabel("필터", { exact: true }).inputValue(), "axis-filter");
    await watchUpload();
    await panel.getByLabel("필터 강도", { exact: true }).fill("37");
    await uploaded();
    await panel.getByRole("tab", { name: "마스킹", exact: true }).click();
    await panel.getByRole("tab", { name: "전체 색감", exact: true }).click();
    assert.equal(await panel.getByLabel("필터 강도", { exact: true }).inputValue(), "37");
    await capture("filters");
    const filterImage = await page.locator(".canvas-retouch-layer").screenshot();
    await writeFile(resolve(out, `${w}-${h}-${theme}-filter-pixels.png`), filterImage);
    const normalized = await sharp(filterImage).resize(100, 100).removeAlpha().raw().toBuffer();
    report.filterPreviews.push({ w, theme, sha256: createHash("sha256").update(normalized).digest("hex") });
    if (w === 1280 && theme === "dark") {
      const responseReady = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/canvas-versions/.test(r.url()));
      await panel.getByRole("button", { name: "적용", exact: true }).click();
      const savedResponse = await responseReady; assert.equal(savedResponse.ok(), true);
      const saved = await savedResponse.json(); report.saves.push(saved);
      const image = await page.request.get(new URL(saved.item.url, base).href); assert.equal(image.ok(), true);
      const bytes = await image.body(); await writeFile(resolve(out, "applied.png"), bytes);
      const info = await sharp(bytes).metadata(); assert.equal(info.width, width); assert.equal(info.height, height);
      assert.notEqual(createHash("sha256").update(bytes).digest("hex"), createHash("sha256").update(await readFile(source)).digest("hex"));
      report.savedImage = { width: info.width, height: info.height, sha256: createHash("sha256").update(bytes).digest("hex"), filename: saved.item.filename };
    }
    await context.close();
  }
  assert.deepEqual(report.generationRequests, []); assert.deepEqual(report.errors, []); assert.equal(report.saves.length, 1);
} finally {
  await writeFile(resolve(out, "ui.json"), JSON.stringify(report, null, 2));
  await browser.close();
}
console.log(JSON.stringify({ captures: report.captures.length, saves: report.saves.length, generationRequests: report.generationRequests.length, pageErrors: report.errors.length, savedImage: report.savedImage }));
