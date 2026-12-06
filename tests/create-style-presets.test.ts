import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { join } from "node:path";
import { build } from "../ui/node_modules/esbuild/lib/main.js";
import { chromium, expect, type Browser, type Page } from "../ui/node_modules/@playwright/test/index.mjs";
import { chromeLaunchOptions } from "./_chromeLaunch.ts";

const UI = join(import.meta.dirname, "..", "ui");
// Nothing listens here: every request is answered by the route below.
const ORIGIN = "http://127.0.0.1:49154";
/** The confirm of the plan dialog (a Modal): the button that is not cancel, which has the first focus. */
const CONFIRM = ".run-plan__actions button:not([data-modal-initial-focus])";

const preset = (id: string) => ({ id, title: `Look ${id}`, family: "portrait", prompt: `prompt of ${id}`, aspect: "1:1",
  cover: "/cover.svg", images: ["/cover.svg"], date: "2026-11-04", slot: "lunch", publishedAt: "2026-11-04T00:00:00Z",
  modelLabel: "GPT Image", source: { kind: "threads" } });
const feedOf = (presets: unknown[]) => ({ ok: true, status: presets.length > 0 ? "ready" : "none", presets, families: [], total: presets.length, nextCursor: null });

interface Seen { uiMode: string; homeView: string; prompt: string; detail: string | null; hash: string }

let browser: Browser;
let script: string;
let styles: string;

before(async () => {
  const output = await build({
    stdin: { resolveDir: UI, loader: "tsx", contents: `
      // The app's entry loads this sheet before the create screen's own (App.tsx); it holds the screen's layout and its card columns.
      import "./src/styles/create-workspace.css";
      import { createRoot } from "react-dom/client";
      import { CreateWorkspace } from "./src/components/classic/CreateWorkspace";
      import { HomeStylePresets } from "./src/components/home/HomeStylePresets";
      import { PresetsScreen } from "./src/components/presets/PresetsScreen";
      import { ConfirmHost } from "./src/components/run-plan/ConfirmHost";
      import { usePresetDetail } from "./src/store/presetScreenStore";
      import { useAppStore } from "./src/store/useAppStore";
      useAppStore.setState({ locale: "ko", uiMode: "classic" });
      Object.assign(window, { seen: () => {
        const app = useAppStore.getState();
        return { uiMode: app.uiMode, homeView: app.homeView, prompt: app.prompt, detail: usePresetDetail.getState().preset?.id ?? null, hash: location.hash };
      }, countRequests: (count) => useAppStore.setState({ activeGenerations: count }),
        // A submit that stays open and sends nothing, for the steps that need one waiting to start.
        holdGenerate: () => useAppStore.setState({ generate: () => new Promise(() => {}) }) });
      createRoot(document.getElementById("root")).render(location.search === "?home" ? <HomeStylePresets />
        : location.search === "?presets" ? <PresetsScreen /> : <><CreateWorkspace /><ConfirmHost /></>);
    ` },
    bundle: true, write: false, outdir: "out", platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"DEV":false,"PROD":true}' },
    loader: { ".wasm": "empty" }, logLevel: "silent",
  });
  script = output.outputFiles.find((file) => file.path.endsWith(".js")).text;
  // The components' own style sheets, in the order their imports give: which rule wins between two files depends on it.
  styles = output.outputFiles.find((file) => file.path.endsWith(".css")).text;
  browser = await chromium.launch({ ...chromeLaunchOptions(), headless: true });
});
after(async () => { await browser?.close(); });

/** Opens the bundle with `feed` as the answer of the feed route; `writes` collects every request that is not a read. */
async function open(path: string, feed: unknown): Promise<{ page: Page; writes: string[] }> {
  const page = await browser.newPage();
  const writes: string[] = [];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (route.request().method() !== "GET") writes.push(`${route.request().method()} ${url.pathname}`);
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html",
      body: '<!doctype html><html lang="ko"><head><link rel="stylesheet" href="/component.css"></head><body><div id="root"></div><script src="/component.js"></script></body></html>' });
    if (url.pathname === "/component.js") return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname === "/component.css") return route.fulfill({ contentType: "text/css", body: styles });
    if (url.pathname === "/api/presets/feed") return route.fulfill({ json: feed });
    if (url.pathname === "/cover.svg") return route.fulfill({ contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="200"><rect width="160" height="200" fill="#896b53"/></svg>' });
    return route.fulfill({ json: {} });
  });
  await page.addInitScript(() => { localStorage.setItem("imggen2.locale", "ko"); });
  await page.goto(ORIGIN + path);
  return { page, writes };
}

const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: () => Seen }).seen());
/** Lets a focus move that a closing dialog left for the next frame happen before the focus is read. */
const frames = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

test("만들기 화면의 스타일은 피드 카드이고, 카드는 화면을 떠나지 않고 상세를 열며 적용만 폼을 채운다", async () => {
  const { page, writes } = await open("/", feedOf([preset("a"), preset("b")]));
  try {
    const stage = page.locator(".create-workspace__stage");
    const cards = stage.locator(".home-preset--feed");
    const detail = page.getByTestId("preset-detail");
    const prompt = page.locator(".create-workspace__inputs textarea.composer__textarea");
    await expect(cards).toHaveCount(2);
    await expect(stage.locator(".home-preset:not(.home-preset--feed)")).toHaveCount(0);
    // The card's own rules come after the base card's: a cover starts at the top of its card, whatever the height of its row.
    await expect(cards.first()).toHaveCSS("display", "flex");

    await cards.first().click();
    await expect(detail).toBeVisible();
    assert.deepEqual(await seen(page), { uiMode: "classic", homeView: "start", prompt: "", detail: null, hash: "" });

    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
    await frames(page);
    await expect(cards.first()).toBeFocused();

    await cards.first().click();
    await detail.getByRole("button", { name: "적용", exact: true }).click();
    await expect(detail).toHaveCount(0);
    await frames(page);
    await expect(prompt).toHaveValue("prompt of a");
    await expect(prompt).toBeFocused();

    // A prompt already in the form is replaced only through the confirmation.
    await cards.nth(1).click();
    await detail.getByRole("button", { name: "적용", exact: true }).click();
    await page.locator(".run-plan[role=dialog]").locator(CONFIRM).click();
    await expect(detail).toHaveCount(0);
    await frames(page);
    await expect(prompt).toHaveValue("prompt of b");
    await expect(prompt).toBeFocused();
    assert.equal((await seen(page)).uiMode, "classic");
    assert.deepEqual(writes, []);

    await stage.locator(".home-presets__more").click();
    await expect.poll(() => seen(page)).toMatchObject({ uiMode: "home", homeView: "presets" });
    assert.deepEqual(writes, []);
  } finally { await page.close(); }
});

test("읽던 상세는 요청이 집계되어 결과가 무대를 차지해도 남고, 닫으면 포커스가 무대로 간다", async () => {
  const { page } = await open("/", feedOf([preset("a")]));
  try {
    const stage = page.locator(".create-workspace__stage");
    const detail = page.getByTestId("preset-detail");
    await stage.locator(".home-preset--feed").click();
    await expect(detail).toBeVisible();
    // What a run started by another client does to this screen: the store counts it and the canvas replaces the cards.
    await page.evaluate(() => (window as unknown as { countRequests: (count: number) => void }).countRequests(1));
    await expect(stage.locator(".home-presets")).toHaveCount(0);
    await expect(detail).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
    await frames(page);
    await expect(stage).toBeFocused();
  } finally { await page.close(); }
});

test("휴대폰 폭에서 제출이 시작돼도 열려 있는 상세가 포커스를 지킨다", async () => {
  const { page } = await open("/", feedOf([preset("a")]));
  try {
    await page.setViewportSize({ width: 390, height: 800 });
    const detail = page.getByTestId("preset-detail");
    await page.evaluate(() => (window as unknown as { holdGenerate: () => void }).holdGenerate());
    // The form is the sheet on a phone: the draft is written and submitted there, then the sheet is put away and a style's details are read.
    await page.getByTestId("create-bar").getByRole("button").click();
    const sheet = page.getByTestId("create-prompt-sheet");
    const prompt = sheet.locator("textarea.composer__textarea");
    await prompt.fill("draft");
    await prompt.press("Control+Enter");
    await sheet.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await page.locator(".create-workspace__stage .home-preset--feed").click();
    await expect(detail.locator("[data-modal-initial-focus]")).toBeFocused();
    // The submit is counted while the details are open: the screen would otherwise move the focus to the output behind them.
    await page.evaluate(() => (window as unknown as { countRequests: (count: number) => void }).countRequests(1));
    await expect(page.locator(".create-workspace__stage .home-presets")).toHaveCount(0);
    await frames(page);
    await expect(detail.locator("[data-modal-initial-focus]")).toBeFocused();
  } finally { await page.close(); }
});

test("휴대폰 폭에서 스타일을 적용하면 프롬프트 시트가 열리고 커서가 프롬프트에 놓인다", async () => {
  const { page } = await open("/", feedOf([preset("a")]));
  try {
    await page.setViewportSize({ width: 390, height: 800 });
    const detail = page.getByTestId("preset-detail");
    await page.locator(".create-workspace__stage .home-preset--feed").click();
    await detail.getByRole("button", { name: "적용", exact: true }).click();
    await expect(detail).toHaveCount(0);
    const prompt = page.getByTestId("create-prompt-sheet").locator("textarea.composer__textarea");
    await expect(prompt).toHaveValue("prompt of a");
    await expect(prompt).toBeFocused();
  } finally { await page.close(); }
});

// Only the columns: this bundle has the screen's sheets but not the app's base ones, so whether the window overflows is measured on the built app (create-workspace-ui.test.ts).
test("만들기 화면의 피드 카드는 홈처럼 창 폭에 따라 정해진 수의 열로 놓인다", async () => {
  const { page } = await open("/", feedOf(["a", "b", "c", "d", "e", "f", "g", "h"].map(preset)));
  try {
    const cards = page.locator(".create-workspace__stage .home-preset--feed");
    await expect(cards).toHaveCount(8);
    for (const [width, columns] of [[1440, 4], [1280, 3], [1000, 2], [390, 2]] as const) {
      await page.setViewportSize({ width, height: 900 });
      const tops = await cards.evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().top)));
      assert.equal(tops.filter((top) => top === tops[0]).length, columns, `columns at ${width}px`);
    }
  } finally { await page.close(); }
});

test("피드가 없으면 만들기 화면은 아직 없다고 말하고, 읽히지 않으면 알리고 다시 시도를 내놓는다", async () => {
  for (const [feed, failed] of [[feedOf([]), false], [{ ok: true }, true]] as const) {
    const { page } = await open("/", feed);
    try {
      const section = page.locator(".create-workspace__stage .home-presets");
      await expect(section).toHaveAttribute("aria-busy", "false");
      await expect(section.locator(".home-preset")).toHaveCount(0);
      await expect(section.locator("[role=status]")).toHaveCount(failed ? 0 : 1);
      await expect(section.locator("[role=alert]")).toHaveCount(failed ? 1 : 0);
      await expect(section.locator("[role=alert] button")).toHaveCount(failed ? 1 : 0);
      // With nothing to list there is no list to open; a request that failed keeps the way to it.
      await expect(section.locator(".home-presets__heading .home-presets__more")).toHaveCount(failed ? 1 : 0);
    } finally { await page.close(); }
  }
});

test("피드가 없으면 홈과 프리셋 화면도 카드 없이 그렇다고만 말하고, 프리셋 화면에는 탭 줄이 없다", async () => {
  const home = await open("/?home", feedOf([]));
  try {
    const section = home.page.locator(".home-presets");
    await expect(section.locator("[role=status]")).toBeVisible();
    await expect(section).toHaveAttribute("aria-busy", "false");
    await expect(section.locator(".home-preset")).toHaveCount(0);
    await expect(section.locator(".home-presets__more")).toHaveCount(0);
  } finally { await home.page.close(); }
  const list = await open("/?presets", feedOf([]));
  try {
    const screen = list.page.locator(".preset-screen");
    await expect(screen.locator(".preset-screen__state")).toBeVisible();
    await expect(screen.locator(".preset-screen__state button")).toHaveCount(0);
    await expect(screen.locator(".home-preset")).toHaveCount(0);
    await expect(list.page.getByRole("tablist")).toHaveCount(0);
    await expect(list.page.getByRole("tab")).toHaveCount(0);
  } finally { await list.page.close(); }
});

test("홈의 카드는 그대로 프리셋 목록 화면으로 옮기며 상세를 연다", async () => {
  const { page } = await open("/?home", feedOf([preset("a")]));
  try {
    await page.locator(".home-preset--feed").click();
    await expect.poll(() => seen(page)).toMatchObject({ uiMode: "home", homeView: "presets", detail: "a" });
  } finally { await page.close(); }
});
