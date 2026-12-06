import { type Locator, type Page, type TestInfo } from "@playwright/test";
import { test, expect } from "./fixtures/appServer";
import { preflightJ6, PROVIDER_TRIGGER, selectOption, withJ6, type J6Seed } from "./fixtures/j6Selection";
import { assertComposerGeometry, assertGeometryMutations, composerEvidence, composerGeometry, inspectPanes,
  paneSelectors, reveal, scrollGrid, trialControls, type ComposerSurface } from "./fixtures/composerGeometry";
import { assertContrasts, contrastMutations, inspectContrast } from "./fixtures/composerContrast";

type Scenario = { name: string; surface: ComposerSurface; viewport: { width: number; height: number }; locale?: "ko" | "zh-Hans" | "zh-Hant" };
const CASES: Scenario[] = [
  { name: "j7-s1-sidebar", surface: "sidebar", viewport: { width: 1157, height: 826 } },
  { name: "j7-s2-bottom", surface: "bottom", viewport: { width: 1440, height: 1000 } },
  { name: "sidebar-1024", surface: "sidebar", viewport: { width: 1024, height: 800 } },
  { name: "wp09-sidebar-short", surface: "sidebar", viewport: { width: 1024, height: 600 } },
  { name: "wp09-bottom-short", surface: "bottom", viewport: { width: 1440, height: 600 } },
  { name: "wp09-sidebar-zh-Hans", surface: "sidebar", viewport: { width: 1024, height: 800 }, locale: "zh-Hans" },
];

async function openComposer(page: Page, origin: string, scenario: Scenario) {
  await page.goto(origin);
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "classic");
  const selector = { sidebar: ".sidebar__scroll > .composer--sidebar", bottom: ".composer--bottom",
    mobile: ".composer:visible" }[scenario.surface];
  const root = page.locator(selector);
  await expect(root).toBeVisible();
  await expect(root.locator(".negative-prompt__textarea")).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });
  if (scenario.viewport.width <= 800) {
    const alpha = await page.locator(".nav-rail--mobile").evaluate((element) => {
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d")!;
      context.fillStyle = getComputedStyle(element).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[3] / 255;
    });
    expect(alpha, "Fixed navigation must not bleed underlying roster text").toBe(1);
  }
  return root;
}

async function observeGeometry(page: Page, info: TestInfo, root: Locator, scenario: Scenario, long: boolean) {
  const suffix = `${scenario.name}-${long ? "long" : "short"}`;
  const panes = await inspectPanes(root, long, scenario.name.startsWith("wp09-"));
  const gridScroll = await scrollGrid(root, scenario.surface);
  const geometry = await composerGeometry(root);
  // Capture independent metrics before asserting so a failed floor remains reviewable.
  await composerEvidence(page, info, suffix, { geometry, panes, gridScroll });
  assertComposerGeometry(geometry, scenario.surface);
  return geometry;
}

async function providerRoundTrip(page: Page, root: Locator, scenario: Scenario) {
  const selectors = paneSelectors();
  const positive = root.locator(selectors[0].input), negative = root.locator(selectors[1].input);
  const prompt = "Preserve positive draft / 포지티브 초안", undesired = "low quality, @literal / 제외할 요소";
  await positive.fill(prompt); await negative.fill(undesired);
  await expect(page.locator(".element-mention-menu")).toHaveCount(0);
  const wrapper = root.locator(".composer__prompt-panes");
  await selectOption(page, PROVIDER_TRIGGER, "MiniMax");
  await expect(negative).toHaveCount(0); await expect(positive).toHaveValue(prompt);
  await expect(wrapper).toHaveCSS("display", "contents");
  await expect(root.locator(selectors[0].pane)).toHaveCSS("display", "contents");
  const single = await positive.evaluate((element) => ({ height: element.getBoundingClientRect().height,
    minHeight: getComputedStyle(element).minHeight, padding: getComputedStyle(element.parentElement!).padding }));
  expect(single.minHeight).toBe("0px");
  await selectOption(page, PROVIDER_TRIGGER, "NovelAI");
  await expect(wrapper).toHaveCSS("display", "grid");
  await expect(positive).toHaveValue(prompt); await expect(negative).toHaveValue(undesired);
  return { single, positiveDraft: await positive.inputValue(), negativeDraft: await negative.inputValue() };
}

async function finishControls(page: Page, root: Locator, scenario: Scenario) {
  await root.locator(paneSelectors()[0].input).fill("Save enabled / 저장할 프롬프트");
  const controls = await trialControls(root);
  return { controls };
}

async function exerciseScenario(page: Page, info: TestInfo, origin: string, scenario: Scenario, theme: "dark" | "light") {
  const root = await openComposer(page, origin, scenario);
  try {
    expect(await page.evaluate(() => document.documentElement.dataset.theme ?? "dark")).toBe(theme);
    await observeGeometry(page, info, root, scenario, false);
    const contrast = await inspectContrast(root, info, `${scenario.name}-${theme}`);
    await composerEvidence(page, info, `${scenario.name}-${theme}-contrast`, contrast);
    assertContrasts(contrast);
    if (scenario.name === "j7-s1-sidebar") {
      const mutations = await contrastMutations(page, root);
      await composerEvidence(page, info, `${scenario.name}-${theme}-contrast-mutations`, mutations);
    }
    if (scenario.name === "j7-s1-sidebar" && theme === "dark") {
      const mutations = await assertGeometryMutations(page, root);
      await composerEvidence(page, info, `${scenario.name}-geometry-mutations`, mutations);
    }
    if (scenario.surface === "sidebar") {
      const drafts = await providerRoundTrip(page, root, scenario);
      await composerEvidence(page, info, `${scenario.name}-provider-toggle`, drafts);
    }
    await observeGeometry(page, info, root, scenario, true);
    const controls = await finishControls(page, root, scenario);
    await composerEvidence(page, info, `${scenario.name}-${theme}-controls`, controls);
  } finally {
    // Retain a PNG on failure without replacing the actual failing assertion.
    await page.screenshot({ path: info.outputPath(`wp08-${scenario.name}-${theme}-final.png`) }).catch(() => {});
  }
}

test.describe("WP08 J7 non-generating composer geometry", () => {
  test.beforeEach(async ({}, info) => { await preflightJ6(info, "wp08"); });
  // Bounded coverage, not a Cartesian viewport/provider matrix. Both themes at
  // each host, with the original 1157 sidebar and the five required widths.
  for (const scenario of CASES) for (const theme of ["dark", "light"] as const) {
    test(`${scenario.name} ${theme}: floors, labels, scrolling, contrast and controls`, async ({ browser }, info) => {
      const seed: J6Seed = { provider: "nai", imageModel: "nai-diffusion-5-full", viewport: scenario.viewport,
        profile: scenario.surface === "bottom" ? "prompt-studio" : "default", uiMode: "classic",
        theme, locale: scenario.locale, evidencePrefix: "wp08", nonGenerating: true, expectedSubmissions: 0 };
      await withJ6(browser, info, seed, async (page, _capture, origin) => exerciseScenario(page, info, origin, scenario, theme));
    });
  }
});
