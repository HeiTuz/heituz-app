import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { build } from "../ui/node_modules/esbuild/lib/main.js";
import { chromium, expect, type Page, type Route } from "../ui/node_modules/@playwright/test/index.mjs";

const UI = join(import.meta.dirname, "..", "ui");
const ORIGIN = "http://127.0.0.1:49153";
const look = { id: "look", title: "Look", family: "portrait", prompt: "portrait", aspect: "1:1",
  cover: "/cover.svg", images: [], date: "2026-11-04", slot: "lunch", publishedAt: "2026-11-04T00:00:00Z",
  modelLabel: "GPT Image", source: { kind: "threads" } };

async function bundle() {
  const output = await build({
    stdin: { resolveDir: UI, loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import { StylesWorkspace } from "./src/components/styles/StylesWorkspace";
      import { useAppStore } from "./src/store/useAppStore";
      useAppStore.setState({ locale: "ko", provider: "oauth", referenceLimit: 16 });
      createRoot(document.getElementById("root")).render(<StylesWorkspace />);
    ` },
    bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"DEV":false,"PROD":true}' },
    loader: { ".wasm": "empty", ".css": "empty" }, logLevel: "silent",
  });
  return output.outputFiles[0].text;
}

async function open(page: Page, script: string) {
  const history: Route[] = [];
  let releaseAssets = () => {};
  const assets = new Promise<void>((resolve) => { releaseAssets = resolve; });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script src="/component.js"></script></body></html>' });
    if (url.pathname === "/component.js") return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname === "/api/presets/feed") return route.fulfill({ json: {
      status: "ready", presets: [look], families: [], total: 1, nextCursor: null,
    } });
    if (url.pathname === "/api/assets") {
      await assets;
      return route.fulfill({ json: { assets: ["a", "b"].map((id) => ({
        id, kind: "image", name: id, filePath: `${id}.png`, tags: ["my-photo"], createdAt: 1, updatedAt: 1,
      })), nextCursor: null } });
    }
    if (url.pathname === "/api/history") { history.push(route); return; }
    if (url.pathname === "/cover.svg" || url.pathname.startsWith("/generated/")) {
      return route.fulfill({ contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="200"><rect width="160" height="200" fill="#896b53"/></svg>' });
    }
    return route.fulfill({ json: {} });
  });
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.stylesStudio", JSON.stringify({ defaultPhotoId: "a", styleId: "feed:look", companionIds: [] }));
    localStorage.setItem("imggen2.locale", "ko");
  });
  await page.goto(ORIGIN);
  return { history, releaseAssets };
}

async function complete(page: Page, route: Route | undefined, failed: boolean) {
  assert.ok(route, "candidate request must be pending");
  const response = page.waitForResponse((value) => value.url() === route.request().url());
  await route.fulfill({ status: failed ? 500 : 200,
    json: failed ? { error: "history unavailable" } : { items: [], nextCursor: null, total: 0 } });
  await (await response).finished();
  // Flush the fetch continuation and React commit before checking the stale response.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function exercise(page: Page, script: string, staleFailure: boolean) {
  const fixture = await open(page, script);
  const row = page.locator(".styles-studio__row");
  const status = row.getByRole("status");
  const failure = row.locator(".styles-studio__error[role=status]");
  await expect(page.locator('[data-style-id="feed:look"]')).toBeVisible();
  await expect(status).toHaveCount(0);
  fixture.releaseAssets();
  await expect.poll(() => fixture.history.length).toBe(1);
  await expect(status).toHaveCount(1);
  await expect(failure).toHaveCount(0);
  await page.locator('.styles-studio__photo img[src="/generated/b.png"]').click();
  await expect.poll(() => fixture.history.length).toBe(2);
  await complete(page, fixture.history[0], staleFailure);
  await expect(status).toHaveCount(1);
  await expect(failure).toHaveCount(0);
  await expect(page.getByTestId("style-candidate")).toHaveCount(0);
  await complete(page, fixture.history[1], !staleFailure);
  await expect(status).toHaveCount(staleFailure ? 0 : 1);
  await expect(failure).toHaveCount(staleFailure ? 0 : 1);
  await page.locator('.styles-studio__photo img[src="/generated/a.png"]').click();
  await expect.poll(() => fixture.history.length).toBe(3);
  await expect(status).toHaveCount(1);
  await expect(failure).toHaveCount(0);
  await complete(page, fixture.history[2], false);
  await expect(status).toHaveCount(0);
}

test("후보 조회 전·진행·실패·0건을 구분하고 이전 선택의 성공·실패가 현재 로딩을 끝내지 않는다 (#36)", async () => {
  const script = await bundle();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    for (const staleFailure of [false, true]) {
      const page = await browser.newPage();
      try { await exercise(page, script, staleFailure); }
      finally { await page.close(); }
    }
  } finally { await browser.close(); }
});
