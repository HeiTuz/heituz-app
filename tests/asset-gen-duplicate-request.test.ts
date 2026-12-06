import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { build } from "../ui/node_modules/esbuild/lib/main.js";
import { chromium, expect, type Page } from "../ui/node_modules/@playwright/test/index.mjs";

const UI = join(import.meta.dirname, "..", "ui");
const ORIGIN = "http://127.0.0.1:49153";

async function bundle() {
  const output = await build({
    stdin: { resolveDir: UI, loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import { AssetGenGenerateButton } from "./src/components/assetgen/AssetGenGenerateButton";
      import { useAppStore } from "./src/store/useAppStore";
      const releases = [];
      window.calls = 0;
      window.finish = (index) => releases[index]();
      window.patch = (patch) => useAppStore.setState(patch);
      useAppStore.setState({
        locale: "ko", assetGenPrompt: "portrait", assetGenKind: "image",
        assetGenProvider: "oauth", imageModel: "gpt-6.1-sol", assetGenVideoDuration: 5,
        generateAssetGen: () => {
          window.calls++;
          return new Promise(resolve => releases.push(resolve));
        },
      });
      const root = createRoot(document.getElementById("root"));
      window.mount = (show) => root.render(show ? <AssetGenGenerateButton canGenerate /> : null);
      window.mount(true);
    ` },
    bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"DEV":false,"PROD":true}' },
    loader: { ".wasm": "empty" }, logLevel: "silent",
  });
  return output.outputFiles[0].text;
}

async function checkVideoInputs(page: Page) {
  const button = page.locator(".assetgen-generate");
  await page.evaluate('window.patch({ assetGenKind: "video" })');
  await button.click();
  await expect(button).toBeDisabled();
  await page.evaluate('window.patch({ quality: "low" })');
  await expect(button).toBeDisabled();
  await page.evaluate('window.patch({ assetGenVideoDuration: 8 })');
  await expect(button).toBeEnabled();
  await page.evaluate("window.finish(2)");
  await page.evaluate('window.patch({ assetGenVideoDuration: 5 })');
  await expect(button).toBeEnabled();
}

test("에셋 동일 입력만 잠그고 입력 변경·복귀·재마운트·완료를 추적한다 (#14)", async () => {
  const script = await bundle();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
        body: '<!doctype html><html lang="ko"><body><div id="root"></div><script src="/component.js"></script></body></html>' });
      if (url.pathname === "/component.js") return route.fulfill({ contentType: "text/javascript", body: script });
      return route.fulfill({ json: {} });
    });
    await page.goto(ORIGIN);
    const button = page.locator(".assetgen-generate");
    await button.click();
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute("aria-busy", "true");
    // Two calls in the same task also exercise the synchronous admission guard.
    await button.evaluate((element) => { element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    assert.equal(await page.evaluate("window.calls"), 1);
    await page.evaluate('window.patch({ assetGenPrompt: "landscape" })');
    await expect(button).toBeEnabled();
    await button.click();
    await expect(button).toBeDisabled();
    assert.equal(await page.evaluate("window.calls"), 2);
    await page.evaluate('window.patch({ assetGenPrompt: "  portrait  " })');
    await expect(button).toBeDisabled();
    await page.evaluate("window.mount(false)");
    await expect(button).toHaveCount(0);
    await page.evaluate("window.mount(true)");
    await expect(button).toBeDisabled();
    await page.evaluate("window.finish(0)");
    await expect(button).toBeEnabled();
    await page.evaluate('window.patch({ assetGenPrompt: "landscape" })');
    await expect(button).toBeDisabled();
    await page.evaluate("window.finish(1)");
    await expect(button).toBeEnabled();
    await checkVideoInputs(page);
  } finally {
    await browser.close();
  }
});
