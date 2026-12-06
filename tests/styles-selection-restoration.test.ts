import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { build } from "../ui/node_modules/esbuild/lib/main.js";
import { chromium, expect, type Browser, type Page } from "../ui/node_modules/@playwright/test/index.mjs";

const UI = join(import.meta.dirname, "..", "ui");
const ORIGIN = "http://127.0.0.1:49152";
const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="200"><rect width="160" height="200" fill="#896b53"/></svg>';
const look = (id: string, aspect = "1:1") => ({ id, title: id, family: "portrait", prompt: `${id} portrait`, aspect,
  cover: "/cover.svg", images: [], date: "2026-11-04", slot: "lunch", publishedAt: "2026-11-04T00:00:00Z",
  modelLabel: "GPT Image", source: { kind: "threads" } });
let browser: Browser;
let script: string;

before(async () => {
  const output = await build({
    stdin: { resolveDir: UI, loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import { StylesWorkspace } from "./src/components/styles/StylesWorkspace";
      import { useAppStore } from "./src/store/useAppStore";
      import { useStyleRun } from "./src/components/styles/styleRunStore";
      import { feedPhotoStyle, promptForPhotos } from "./src/lib/photoStyles";
      import { styleInputPrefix } from "./src/lib/styleCandidates";
      useAppStore.setState({ locale: "ko", provider: "oauth", referenceLimit: 16 });
      let root = createRoot(document.getElementById("root"));
      window.r2Styles = {
        remount() { root.unmount(); root = createRoot(document.getElementById("root")); root.render(<StylesWorkspace />); },
        provider(provider) { useAppStore.setState({ provider }); },
        lane(provider, imageModel) { useAppStore.setState({ provider, imageModel }); },
        running() { useStyleRun.setState({ state: { kind: "running", photoId: "run-photo", styleId: "feed:old" } }); },
        async done() {
          const style = feedPhotoStyle(${JSON.stringify(look("old"))});
          const requestId = await styleInputPrefix(["run-photo"], style.id, promptForPhotos(style, 1)) + "attempt";
          const item = { filename: "result.png", image: "/generated/result.png", requestId, createdAt: 1 };
          useStyleRun.setState({ state: { kind: "done", photoId: "run-photo", styleId: style.id,
            image: item.image, filename: item.filename, requestId }, items: [item] });
        }
      };
      root.render(<StylesWorkspace />);
    ` },
    bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"DEV":false,"PROD":true}' },
    loader: { ".wasm": "empty", ".css": "empty" }, logLevel: "silent",
  });
  script = output.outputFiles[0].text;
  browser = await chromium.launch({ channel: "chrome", headless: true });
});
after(async () => { await browser?.close(); });

async function open(page: Page, paged = true, aspect = "1:1") {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script src="/component.js"></script></body></html>' });
    if (url.pathname === "/component.js") return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname === "/api/presets/feed") return route.fulfill({ json: {
      status: "ready", presets: paged && !url.searchParams.has("cursor") ? [look("new")] : [look("old", aspect)],
      families: [], total: paged ? 2 : 1, nextCursor: paged && !url.searchParams.has("cursor") ? "older" : null,
    } });
    if (url.pathname === "/api/assets") return route.fulfill({ json: { assets: ["default", "run-photo"].map((id) => ({
      id, kind: "image", name: id, filePath: `${id}.png`, tags: ["my-photo"], createdAt: 1, updatedAt: 1,
    })), nextCursor: null } });
    if (url.pathname === "/api/history") return route.fulfill({ json: { items: [], nextCursor: null, total: 0 } });
    if (url.pathname === "/cover.svg" || url.pathname.startsWith("/generated/")) {
      return route.fulfill({ contentType: "image/svg+xml", body: picture });
    }
    return route.fulfill({ json: {} });
  });
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.stylesStudio", JSON.stringify({ defaultPhotoId: "default", styleId: "feed:old", companionIds: [] }));
    localStorage.setItem("imggen2.locale", "ko");
  });
  await page.goto(ORIGIN);
  await expect(page.locator(".styles-studio__photo:not(.styles-studio__photo--add)")).toHaveCount(2);
}

describe("스타일 선택 복귀", () => {
  it("첫 페이지 밖의 저장 스타일을 읽은 뒤에도 같은 선택을 유지한다", async () => {
    const page = await browser.newPage();
    try {
      await open(page);
      await expect(page.locator('[data-style-id="feed:old"]')).toHaveAttribute("aria-pressed", "true");
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("imggen2.stylesStudio") ?? "{}").styleId), "feed:old");
    } finally { await page.close(); }
  });

  for (const state of ["running", "done"] as const) {
    it(`${state} 실행으로 복귀하면 기본 사진 대신 실행 사진과 후보를 보여준다`, async () => {
      const page = await browser.newPage();
      try {
        await open(page, false);
        await page.evaluate(`window.r2Styles.${state}()`);
        await page.evaluate("window.r2Styles.remount()");
        await expect(page.locator('.styles-studio__photo.is-selected img')).toHaveAttribute("src", "/generated/run-photo.png");
        if (state === "running") await expect(page.locator(".styles-studio__busy")).toBeVisible();
        else await expect(page.getByTestId("style-candidate")).toHaveCount(1);
      } finally { await page.close(); }
    });
  }

  it("사진을 참조할 수 없는 모델을 선택하면 실행을 비활성화한다", async () => {
    const page = await browser.newPage();
    try {
      await open(page, false);
      await expect(page.getByTestId("style-apply")).toBeEnabled();
      await page.evaluate('window.r2Styles.provider("nai")');
      await expect(page.getByTestId("style-apply")).toBeDisabled();
      await page.evaluate('window.r2Styles.provider("oauth")');
      await expect(page.getByTestId("style-apply")).toBeEnabled();
    } finally { await page.close(); }
  });

  it("4:5를 받지 않는 레인에서는 종횡비 선택지에 4:5가 없고, 4:5 스타일은 가장 가까운 비율이 선택돼 보인다", async () => {
    const page = await browser.newPage();
    try {
      await open(page, false, "4:5");
      const ratio = page.locator(".styles-studio__footer select").first();
      await expect(ratio).toHaveValue("4:5");
      await page.evaluate('window.r2Styles.lane("grok", "grok-imagine-image-2.0")');
      await expect(ratio.locator('option[value="4:5"]')).toHaveCount(0);
      await expect(ratio.locator('option[value="3:4"]')).toHaveCount(1);
      await expect(ratio).toHaveValue("3:4");
      await page.evaluate('window.r2Styles.lane("oauth", "gpt-6.1-sol")');
      await expect(ratio).toHaveValue("4:5");
    } finally { await page.close(); }
  });
});
