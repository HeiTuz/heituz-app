import { expect, test, seedBrowser, startApp } from "./fixtures/appServer";
import { reveal } from "./fixtures/composerGeometry";
import { openCreate, selectOption, withJ6, PROVIDER_TRIGGER, MODEL_TRIGGER, j6EvidenceIdentity, type J6Seed } from "./fixtures/j6Selection";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import en from "../src/i18n/en.json" with { type: "json" };
import ko from "../src/i18n/ko.json" with { type: "json" };
import zhHans from "../src/i18n/zh-Hans.json" with { type: "json" };
import zhHant from "../src/i18n/zh-Hant.json" with { type: "json" };

const seed: J6Seed = { provider: "nai", imageModel: "nai-diffusion-5-full", nonGenerating: true,
  viewport: { width: 1280, height: 900 }, catalog: { mode: "ready" }, evidencePrefix: "wp09-j8",
  generationDefaults: { promptMode: "direct", multimode: false } };
const POSITIVE = "WP09 distinct positive draft / 초안";
const NEGATIVE = "@not-a-mention, WP09 negative draft";
const desktop = ".sidebar__scroll > .composer--sidebar";

async function drafts(root: Locator) {
  const positive = root.locator(".composer__textarea");
  const negative = root.locator(".negative-prompt__textarea");
  await expect(positive).toHaveValue(POSITIVE); await expect(negative).toHaveValue(NEGATIVE);
}
async function fillDrafts(root: Locator) {
  await root.locator(".composer__textarea").fill(POSITIVE);
  await root.locator(".negative-prompt__textarea").fill(NEGATIVE);
}
async function capture(page: Page, info: TestInfo, name: string, metrics: unknown = {}) {
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.screenshot({ path: info.outputPath(`wp09-${name}.png`) });
  await writeFile(info.outputPath(`wp09-${name}.json`), JSON.stringify({ ...j6EvidenceIdentity(), metrics }, null, 2));
}
test("T2 provider round trip and real reload preserve exact NovelAI selection and drafts", async ({ browser }, info) => {
  await withJ6(browser, info, seed, async (page, observation, origin) => {
    await openCreate(page, origin); const root = page.locator(desktop); await fillDrafts(root);
    await selectOption(page, PROVIDER_TRIGGER, "MiniMax");
    await expect(root.locator(".negative-prompt__textarea")).toHaveCount(0);
    await expect(root.locator(".composer__textarea")).toHaveValue(POSITIVE);
    await expect(page.locator(MODEL_TRIGGER)).toContainText("minimax");
    await selectOption(page, PROVIDER_TRIGGER, "NovelAI"); await drafts(root);
    await page.reload(); await drafts(root);
    await expect(page.locator(MODEL_TRIGGER)).toContainText("nai v5");
    const persisted = await page.evaluate(() => ({
      defaults: JSON.parse(localStorage.getItem("imggen2.generationDefaults") ?? "{}"), model: localStorage.getItem("imggen2.imageModel"),
    }));
    expect(persisted.defaults.provider).toBe("nai"); expect(persisted.model).toBe("nai-diffusion-5-full");
    await expect(page.locator(".element-mention-menu")).toHaveCount(0);
    await capture(page, info, "t2-reload", { provider: persisted.defaults.provider, model: persisted.model });
    expect(observation.requests).toEqual([]);
  });
});

/** Every row of the "More" sheet is a full-width target of 44px or more whose text fits; workflows and asset generation are among them. */
async function expectSheetRows(sheetBox: Locator, labels: { workflow: string; assetGen: string; home: string }) {
  const rows = await sheetBox.getByRole("button").evaluateAll((elements) => elements.map((button) => {
    const r = button.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(button.querySelector(".nav-rail__label")!);
    return { name: button.getAttribute("aria-label"), height: r.height,
      fits: Array.from(range.getClientRects()).every((t) => t.left >= r.left - 1 && t.right <= r.right + 1 && t.top >= r.top - 1 && t.bottom <= r.bottom + 1) };
  }));
  expect(rows.map((row) => row.name)).toEqual(expect.arrayContaining([labels.home, labels.workflow, labels.assetGen]));
  for (const row of rows) { expect(row.height).toBeGreaterThanOrEqual(44); expect(row.fits).toBe(true); }
}

for (const width of [320, 390]) for (const locale of ["en", "ko", "zh-Hans", "zh-Hant"] as const) {
  test(`mobile navigation ${width} ${locale}: all destinations and keyboard focus remain reachable`, async ({ browser }, info) => {
    await withJ6(browser, info, { ...seed, locale, viewport: { width, height: 844 } }, async (page, observation, origin) => {
      await page.goto(origin);
      const labels = { en, ko, "zh-Hans": zhHans, "zh-Hant": zhHant }[locale].nav;
      const nav = page.locator(".nav-rail--mobile"), buttons = nav.getByRole("button");
      const more = nav.getByRole("button", { name: labels.more, exact: true }), sheet = page.getByRole("dialog", { name: labels.more, exact: true });
      await expect(buttons).toHaveCount(6);
      const dimensions = await buttons.evaluateAll((elements) => elements.map((button) => {
        const r = button.getBoundingClientRect(), label = button.querySelector(".nav-rail__label")!;
        const range = document.createRange(); range.selectNodeContents(label);
        return { text: button.getAttribute("aria-label"), width: r.width, height: r.height,
          fits: Array.from(range.getClientRects()).every((t) => t.left >= r.left - 1 && t.right <= r.right + 1 && t.top >= r.top - 1 && t.bottom <= r.bottom + 1) };
      }));
      for (const row of dimensions) { expect(row.width).toBeGreaterThanOrEqual(44); expect(row.height).toBeGreaterThanOrEqual(44); expect(row.fits).toBe(true); }
      await buttons.first().focus();
      for (let index = 0; index < 6; index++) {
        if (index) await page.keyboard.press("Tab");
        await expect(buttons.nth(index)).toBeFocused(); await expect(buttons.nth(index)).toBeInViewport({ ratio: 0.99 });
      }
      for (let index = 4; index >= 0; index--) {
        await page.keyboard.press("Shift+Tab"); await expect(buttons.nth(index)).toBeFocused();
        await expect(buttons.nth(index)).toBeInViewport({ ratio: 0.99 });
      }
      await more.click(); await expect(sheet).toBeVisible(); await expectSheetRows(sheet, labels);
      await page.keyboard.press("Escape"); await expect(sheet).toHaveCount(0); await expect(more).toBeFocused();
      await nav.getByRole("button", { name: labels.settings, exact: true }).click();
      await expect(page.locator(".app")).toHaveClass(/app--settings-open/);
      await expect(page).toHaveURL(/#settings$/);
      await expect(nav.getByRole("button", { name: labels.settings, exact: true })).toBeInViewport({ ratio: 0.99 });
      for (const [label, mode, hash] of [[labels.styles, "styles", "styles"], [labels.create, "classic", "create"],
        [labels.workflow, "node", "node"], [labels.library, "library", "library"], [labels.home, "home", "home"], [labels.styles, "styles", "styles"]]) {
        const behindMore = label === labels.workflow || label === labels.home;
        if (behindMore) { await more.click(); await expect(sheet).toBeVisible(); }
        const button = (behindMore ? sheet : nav).getByRole("button", { name: label!, exact: true }); await button.click();
        await expect(page.locator(".app")).not.toHaveClass(/app--settings-open/);
        await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", mode!);
        await expect(page).toHaveURL(new RegExp(`#${hash}$`));
        if (behindMore) { await expect(sheet).toHaveCount(0); await expect(more).toHaveClass(/is-active/); await expect(more).toHaveAttribute("aria-current", "true"); await expect(more).toBeInViewport({ ratio: 0.99 }); }
        else { await expect(button).toHaveAttribute("aria-current", "page"); await expect(button).toBeInViewport({ ratio: 0.99 }); }
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await capture(page, info, `nav-${width}-${locale}`, { dimensions, overflow }); expect(observation.requests).toEqual([]);
    });
  });
}

for (const field of ["positive", "negative"] as const) {
  for (const modifier of ["Control", "Meta"] as const) {
    test(`T5 classic ${field} ${modifier}: mounted input blocks composition and submits once after commit`, async ({ browser }, info) => {
      await withJ6(browser, info, { ...seed, uiMode: "classic" }, async (page, observation, origin) => {
        const requests: unknown[] = [];
        await page.route("**/api/generate", async (route) => {
          if (route.request().method() === "POST") requests.push(route.request().postDataJSON());
          await route.fulfill({ status: 400, json: { error: "WP09 synthetic admission refusal", code: "INVALID_REQUEST" } });
        });
        await page.goto(origin);
        const root = page.locator(desktop);
        await fillDrafts(root);
        const input = root.locator(field === "negative" ? ".negative-prompt__textarea" : ".composer__textarea");
        await input.focus(); await input.press("End"); await input.press("Enter");
        await expect(input).toHaveValue((field === "negative" ? NEGATIVE : POSITIVE) + "\n");
        await input.evaluate((node, modifier) => {
          node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "한" }));
          node.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", code: "Enter",
            ctrlKey: modifier === "Control", metaKey: modifier === "Meta", isComposing: true }));
        }, modifier);
        await page.evaluate(async () => { await Promise.resolve(); });
        expect(requests).toEqual([]); expect(observation.requests).toEqual([]);
        await input.evaluate((node) => { node.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "한" })); });
        await page.evaluate(async () => { await Promise.resolve(); });
        await input.press(`${modifier}+Enter`);
        await expect.poll(() => requests.length).toBe(1);
        expect(requests[0]).toMatchObject({ provider: "nai", model: "nai-diffusion-5-full" });
        await expect(page.locator(".element-mention-menu")).toHaveCount(0);
        await capture(page, info, `t5-classic-${field}-${modifier}`, { requests: requests.length, upstreamRequests: observation.requests.length });
      });
    });
  }
}

test("T6 retired attachment highlight follows the mounted textarea after scroll and resize", async ({ browser }, info) => {
  await withJ6(browser, info, { ...seed, provider: "minimax", imageModel: "image-01" }, async (page, observation, origin) => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    let metadataReads = 0;
    await page.route(`${origin}/api/metadata/read`, async (route) => {
      expect(route.request().method()).toBe("POST");
      expect(route.request().postDataJSON()).toEqual({ filename: "wp09-synthetic.png", dataUrl: `data:image/png;base64,${png.toString("base64")}` });
      metadataReads++;
      await route.fulfill({ json: { ok: true, metadata: null, source: null } });
    });
    await openCreate(page, origin); const root = page.locator(desktop), input = root.locator(".composer__textarea");
    await root.locator("input[type=file]").setInputFiles({ name: "wp09-synthetic.png", mimeType: "image/png",
      buffer: png });
    await expect(root.locator(".composer__tray [role=listitem]")).toHaveCount(1);
    await expect(input).toHaveValue(/@Image_1/);
    await root.locator(".composer__tray-remove").click();
    await expect(root.locator(".composer__tray [role=listitem]")).toHaveCount(0);
    await expect(input).toHaveValue(/@Image_1/);
    await input.fill(Array.from({ length: 60 }, (_, index) => `line ${index} @Image_1`).join("\n"));
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      await input.evaluate((element: HTMLTextAreaElement) => { element.scrollTop = element.scrollHeight; element.dispatchEvent(new Event("scroll")); });
      const metrics = () => root.evaluate((element) => {
        const input = element.querySelector<HTMLTextAreaElement>(".composer__textarea")!;
        const mirror = element.querySelector<HTMLElement>(".composer__prompt-mirror")!;
        const actual = getComputedStyle(mirror), expected = getComputedStyle(input);
        /* Text-geometry keys must match exactly. Dimensional keys (width/height)
           tolerate sub-px divergence: the mirror is absolute inset:0 and resolves
           through the containing block's used height, while the textarea resolves
           its own percentage — the two paths can land one Chromium layout quantum
           (1/64px) apart after any flex redistribution, with no visual effect. */
        const keys = ["width", "height", "paddingLeft", "paddingRight", "paddingTop", "paddingBottom", "lineHeight", "fontSize"] as const;
        const DIMENSIONAL = new Set<string>(["width", "height"]);
        const marks = Array.from(mirror.querySelectorAll<HTMLElement>(".dead-tag"));
        const box = input.getBoundingClientRect();
        const visible = marks.map((mark) => mark.getBoundingClientRect()).find((r) => r.top >= box.top && r.bottom <= box.bottom);
        return { aligned: keys.every((key) => DIMENSIONAL.has(key)
          ? Math.abs(parseFloat(actual[key]) - parseFloat(expected[key])) < 0.02
          : actual[key] === expected[key]), scrollTop: input.scrollTop,
          mirrorScrollTop: mirror.scrollTop, markCount: marks.length, pointerTransparent: actual.pointerEvents === "none",
          hitTextarea: !!visible && document.elementFromPoint(visible.left + visible.width / 2, visible.top + visible.height / 2) === input };
      });
      await expect.poll(async () => { const m = await metrics(); return m.aligned && m.scrollTop === m.mirrorScrollTop && m.hitTextarea; }).toBe(true);
      const result = await metrics(); expect(result.markCount).toBe(60); expect(result.scrollTop).toBeGreaterThan(0);
      expect(result.pointerTransparent).toBe(true); await capture(page, info, `t6-mirror-${width}`, result);
    }
    expect(metadataReads).toBe(1); expect(observation.requests).toEqual([]);
  });
});

for (const width of [390, 1280]) test(`Node default and explicit fit ${width}: HUD controls remain reachable`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 }); const app = await startApp("minimax");
  try {
    await seedBrowser(page, { dismissOnboarding: true }); await page.goto(app.baseUrl);
    // On the phone bar the workflows row sits behind "More"; the desktop rail shows it directly.
    if (width < 801) await page.locator(".nav-rail--mobile").getByRole("button", { name: "More", exact: true }).click();
    await (width < 801 ? page.getByRole("dialog", { name: "More", exact: true }) : page.locator(".nav-rail")).getByRole("button", { name: "Workflows", exact: true }).click();
    await expect(page.locator(".node-canvas__loading")).toHaveCount(0);
    await page.getByRole("button", { name: /Start with a blank canvas|Start blank/i }).click();
    await expect(page.locator(".react-flow__node")).toHaveCount(1);
    await capture(page, info, `node-default-fit-${width}`);
    const fit = page.locator(".react-flow__controls-fitview"); await fit.click();
    await expect(page.locator(".react-flow__node")).toBeInViewport();
    for (const button of await page.locator(".node-run-bar button, .node-selection-toggle button, .node-studio-sidebar__tab, .node-canvas__controls button").all()) {
      if (!await button.isVisible()) continue;
      await reveal(button);
      if (await button.isEnabled()) await button.click({ trial: true });
    }
    const geometry = await page.locator(".node-canvas").evaluate((element) => {
      const selectors = [".node-run-bar", ".node-studio-sidebar__tabs", ".node-canvas__controls", ".react-flow__node"];
      return selectors.map((selector) => {
        const node = element.querySelector(selector); if (!node) throw Error("Missing node HUD anchor");
        const r = node.getBoundingClientRect(); return { selector, left: r.left, top: r.top, width: r.width, height: r.height };
      });
    });
    await capture(page, info, `node-explicit-fit-${width}`, geometry); expect(app.stub.generationRequests).toEqual([]);
  } finally { await page.close(); await app.close(); }
});

for (const [field, interruption] of [["negative", "provider"]] as const) {
  test(`composition interrupted by ${interruption}: remounted ${field} input can submit`, async ({ browser }, info) => {
    await withJ6(browser, info, seed, async (page, observation, origin) => {
      let submissions = 0;
      await page.route("**/api/generate", async (route) => {
        if (route.request().method() === "POST") submissions++;
        await route.fulfill({ status: 400, json: { error: "synthetic admission refusal", code: "INVALID_REQUEST" } });
      });
      await openCreate(page, origin); await fillDrafts(page.locator(desktop));
      const selector = ".negative-prompt__textarea";
      const original = page.locator(`${desktop} ${selector}`); await original.focus();
      await original.evaluate((node) => { node.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "한" })); });
      await selectOption(page, PROVIDER_TRIGGER, "MiniMax"); await expect(original).toHaveCount(0);
      await selectOption(page, PROVIDER_TRIGGER, "NovelAI");
      expect(submissions).toBe(0);
      const root = page.locator(desktop); await drafts(root);
      await root.locator(selector).press("Control+Enter"); await expect.poll(() => submissions).toBe(1);
      await capture(page, info, `composition-interrupt-${field}-${interruption}`, { submissions, upstreamSubmissions: observation.requests.length });
    });
  });
}
