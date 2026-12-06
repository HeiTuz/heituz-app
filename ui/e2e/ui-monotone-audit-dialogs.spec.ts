import { expect, test, type Locator, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { startFlow } from "./_flowSteps";
import { applyButton, editorStep, panel } from "./_photoEditHarness";
import { chromaticPaint, printable, SIZES, THEMES, themeFromAddress } from "./_monotone";
import { laneRow } from "./fixtures/modelPicker";
import { FLOW_SCENARIOS, prepareFlowPage, serveCreditPlan, serveImageAccounts, servePaymentLink, serveRunPlans, type FlowScenario } from "./fixtures/flow";
import { serveLibraryResults, solidPng } from "./libraryFixture";

/**
 * The runtime half of the monochrome contract, on four dialogs: the work-defaults dialog, the credit confirmation (the one that has to read as
 * a price and a clear yes or no, in a short and an affordable state), the metadata restore dialog and the unsaved-retouch question. Same rules
 * as ui-monotone-audit.spec.ts: both themes, a desktop and a phone width where the dialog exists there, nothing chromatic painted. Offline preview only.
 */

test.use({ reducedMotion: "reduce" });

type Open = (page: Page, address: string) => Promise<Locator>;

async function audit(page: Page, open: Open, sizes: readonly { width: number; height: number }[] = SIZES): Promise<void> {
  const found: string[] = [];
  for (const theme of THEMES) {
    for (const size of sizes) {
      await page.setViewportSize(size);
      await page.goto("about:blank"); // the same address again would only be a hash change: the previous dialog would stay open
      await open(page, `/?mode=${theme}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      found.push(...printable(await chromaticPaint(page)).map((line) => `[${theme} ${size.width}] ${line}`));
    }
  }
  expect(found, "chromatic paint with the dialog open").toEqual([]);
}

const settingsDialog: Open = async (page, address) => {
  await page.goto(`${address}#settings`);
  await page.getByRole("button", { name: "작업 기본 설정 열기", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "작업 기본 설정" });
  await expect(dialog).toBeVisible();
  return dialog;
};

test("the work defaults dialog paints nothing chromatic", async ({ page }) => {
  await themeFromAddress(page);
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, "signedOut");
  await audit(page, settingsDialog);
});

async function serveRunPlanApp(page: Page, scenario: FlowScenario): Promise<void> {
  await themeFromAddress(page);
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  await servePaymentLink(page);
  await serveCreditPlan(page, scenario.credit, scenario.balance);
  await serveRunPlans(page, scenario.plan, scenario.options);
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { lanes?: Record<string, { status: string; creditHints?: unknown }> };
    for (const id of ["oauth", "fal"]) if (body.lanes?.[id]) body.lanes[id].status = "ready";
    if (body.lanes?.fal) body.lanes.fal.creditHints = { "gpt-image-2-5-flare": { amount: 6, basis: "firm" } };
    await route.fulfill({ response, json: body });
  });
}

const runPlanDialog: Open = async (page, address) => {
  const flow = startFlow(page);
  await page.goto(`${address}#create`);
  if ((page.viewportSize()?.width ?? 1440) <= 800) await page.getByTestId("create-bar").getByRole("button").click();
  await expect(laneRow(page, /크레딧 모델/)).toHaveCount(1);
  await flow.select(page.getByRole("combobox", { name: "생성 프로바이더", exact: true }), /크레딧 모델/);
  await flow.select(page.getByRole("combobox", { name: "생성 모델", exact: true }), "GPT Image 2.5 Flare");
  await flow.fill(page.getByRole("textbox", { name: /원하는 이미지를 설명/ }), "a lighthouse at dusk");
  await flow.click(page.getByRole("button", { name: "생성", exact: true }));
  const dialog = page.getByTestId("run-plan-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
};

for (const [name, scenario] of [["affordable", FLOW_SCENARIOS.firm], ["short of credits", FLOW_SCENARIOS.shortfall]] as const) {
  test(`the credit confirmation, ${name}, paints nothing chromatic`, async ({ page }) => {
    await serveRunPlanApp(page, scenario);
    await audit(page, runPlanDialog);
  });
}

const metadataDialog: Open = async (page, address) => {
  await page.goto(`${address}#create`);
  if ((page.viewportSize()?.width ?? 1440) <= 800) await page.getByTestId("create-bar").getByRole("button").click();
  const more = page.getByRole("button", { name: "더 보기", exact: true });
  if (await more.count() && (await more.first().getAttribute("aria-expanded")) === "false") await more.first().click();
  await page.locator('input[type="file"]').first().setInputFiles({ name: "metadata-fixture.png", mimeType: "image/png", buffer: solidPng(320, 240, [90, 120, 150]) });
  const dialog = page.locator(".metadata-restore");
  await expect(dialog).toBeVisible();
  return dialog;
};

test("the metadata restore dialog paints nothing chromatic", async ({ page }) => {
  await themeFromAddress(page);
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, "signedOut");
  await page.route("**/api/metadata/read", (route) => route.fulfill({ json: {
    source: "xmp",
    metadata: { userPrompt: "비 오는 밤의 좁은 골목, 젖은 아스팔트에 비치는 네온 간판", size: "1024x1024", quality: "high", model: "gpt-6-luna" },
  } }));
  await audit(page, metadataDialog);
});

// The question that opens when a shell button would throw an unapplied retouch away. The shell's account button is the desktop rail's, so desktop only.
const unsavedRetouchDialog: Open = async (page, address) => {
  await page.goto(`${address}#photo-edit`);
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await page.getByLabel("색온도", { exact: true }).fill("30");
  await expect(applyButton(page)).toBeEnabled();
  await expect(panel(page)).toBeVisible();
  await page.locator(".nav-rail:not(.nav-rail--mobile)").getByTestId("rail-account").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  return dialog;
};

test("the unsaved retouch question paints nothing chromatic", async ({ page }) => {
  await themeFromAddress(page);
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, "signedOut");
  await serveLibraryResults(page, 3);
  await audit(page, unsavedRetouchDialog, [SIZES[0]]);
});
