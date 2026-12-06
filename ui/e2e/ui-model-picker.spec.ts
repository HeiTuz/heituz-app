import { expect, test, type Locator, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts, serveRunPlans, type CreditState } from "./fixtures/flow";
import { serveLibraryResults } from "./libraryFixture";
import { measureAll, type FormLanguageProbe } from "./fixtures/form-language/_probe";
import { chooseLane, chooseModel, expectRowSelected, laneRow, laneRows, laneTrigger, modelRow, modelRows, modelTrigger, pickedLabel } from "./fixtures/modelPicker";

/**
 * The model picker (plan v2 B3a, C1) and the create form's option chips. The lane and the model select are the astryx Selector: a trigger that opens a
 * list of rows, in two sections ("my account", "credit models"), each row with the same four slots (name, billing badge, a value line, a price or state
 * line), and under the model a line of chips (size, quality, count) and the footer summary that jump to the control they name. Nothing is generated: the
 * credit read, the lane catalog and the run plans are fixtures, and every request that spends is refused at the network.
 */

const ACCOUNT_ROW = "GPT";
const CREDIT_ROW = /크레딧 모델/;
const FLARE = "GPT Image 2.5 Flare";
const SUNBURST = "GPT Image 2.5 Sunburst";
const NO_CREDITS = "크레딧은 쓰지 않아요";

/** What the user of a ChatGPT account sees: the credit read answers `state`, the credit lane is ready, and the server states a price for two credit models. */
async function serve(page: Page, state: CreditState = "ready"): Promise<void> {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, state);
  await serveRunPlans(page, "firm");
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { lanes?: Record<string, { status: string; creditHints?: unknown }> };
    for (const id of ["oauth", "fal"]) if (body.lanes?.[id]) body.lanes[id].status = "ready";
    if (body.lanes?.fal) body.lanes.fal.creditHints = { "gpt-image-2-5-flare": { amount: 6, basis: "firm" }, "gpt-image-2-5-sunburst": { amount: 9, basis: "provisional" } };
    await route.fulfill({ response, json: body });
  });
}

/**
 * Opens the create screen. `afterAResult`: a result was made before, so the form is laid out in full (the chips under the model and the footer summary);
 * before a first result it shows the model, the prompt, attach and generate and folds the rest. On a phone the form is the sheet the bar under the result opens.
 */
async function openCreate(page: Page, state: CreditState = "ready", afterAResult = false): Promise<void> {
  // Registered first, so the fixtures below answer before the library's catch-all does.
  if (afterAResult) await serveLibraryResults(page, 2);
  await serve(page, state);
  await page.goto("/#create");
  if ((page.viewportSize()?.width ?? 1440) <= 800) await page.getByTestId("create-bar").getByRole("button").click();
  // The lane list answers from the fixture after the page loads: the credit lane's row is waited for.
  await expect(laneRow(page, CREDIT_ROW)).toHaveCount(1);
}

const slot = (row: Locator, name: "name" | "badge" | "value" | "price"): Locator => row.locator(`[data-row-slot="${name}"]`);
const slotCount = (row: Locator): Promise<number> => row.locator("[data-row-slot]").count();

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });

  test("the lane list has two sections, and a row of either has the same four slots", async ({ page }) => {
    await openCreate(page);
    await laneTrigger(page).click();
    const list = page.getByRole("listbox", { name: "생성 프로바이더", exact: true });
    await expect(list.getByRole("group", { name: "내 계정" })).toBeVisible();
    await expect(list.getByRole("group", { name: "크레딧 모델" })).toBeVisible();
    // The account lanes are under "my account", the credit lane under "credit models"; the default selection is the account one.
    await expect(list.getByRole("group", { name: "내 계정" }).getByRole("option")).toHaveCount(2);
    await expect(list.getByRole("group", { name: "크레딧 모델" }).getByRole("option")).toHaveCount(1);
    await expectRowSelected(laneRow(page, ACCOUNT_ROW));
    const account = laneRow(page, ACCOUNT_ROW);
    const credit = laneRow(page, CREDIT_ROW);
    expect(await slotCount(account)).toBe(4);
    expect(await slotCount(credit)).toBe(4);
    await expect(slot(account, "badge")).toHaveText("내 계정");
    await expect(slot(credit, "badge")).toHaveText("크레딧");
    await expect(slot(account, "price")).toContainText(NO_CREDITS);
  });

  test("C1: every credit row the server states a price for says each or from, and every account row says it uses no credits", async ({ page }) => {
    await openCreate(page);
    await chooseLane(page, CREDIT_ROW);
    await expect(modelRow(page, FLARE)).toHaveCount(1);
    await expect(slot(modelRow(page, FLARE), "price")).toHaveText("약 6 크레딧/장");
    await expect(slot(modelRow(page, SUNBURST), "price")).toHaveText("약 9 크레딧부터");
    // Every row of the list has its slots, and none states a price the server did not state.
    const rows = modelRows(page);
    const count = await rows.count();
    expect(count).toBeGreaterThan(2);
    for (let index = 0; index < count; index += 1) {
      const row = rows.nth(index);
      expect(await slotCount(row), `row ${index}`).toBe(4);
      await expect(slot(row, "badge")).toHaveText("크레딧");
      const price = (await slot(row, "price").textContent()) ?? "";
      expect(price, `row ${index}`).toMatch(/^(약 \d+ 크레딧(\/장|부터)|크레딧 사용)$/);
    }
    await chooseLane(page, ACCOUNT_ROW);
    const accountRows = modelRows(page);
    const accountCount = await accountRows.count();
    expect(accountCount).toBeGreaterThan(0);
    for (let index = 0; index < accountCount; index += 1) {
      await expect(slot(accountRows.nth(index), "price")).toContainText(NO_CREDITS);
      await expect(slot(accountRows.nth(index), "badge")).toHaveText("내 계정");
    }
  });

  test("a row of the credit section is as high as a row of the account section, in both lists", async ({ page }) => {
    await openCreate(page);
    await laneTrigger(page).click();
    const heights = async (rows: Locator) => Promise.all((await rows.all()).map(async (row) => Math.round((await row.boundingBox())?.height ?? 0)));
    const visible = (page: Page) => page.getByRole("listbox", { name: "생성 프로바이더", exact: true }).getByRole("option");
    const laneHeights = await heights(visible(page));
    expect(laneHeights.length).toBe(3);
    expect(Math.max(...laneHeights) - Math.min(...laneHeights)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await chooseLane(page, CREDIT_ROW);
    await modelTrigger(page).click();
    const modelHeights = await heights(page.getByRole("listbox", { name: "생성 모델", exact: true }).getByRole("option"));
    expect(modelHeights.length).toBeGreaterThan(2);
    // A credit model row with a price and one without are the same height as the account lane row above.
    expect(Math.max(...modelHeights) - Math.min(...modelHeights)).toBeLessThanOrEqual(1);
    expect(Math.abs((modelHeights[0] ?? 0) - (laneHeights[0] ?? 0))).toBeLessThanOrEqual(1);
  });

  test("a row is chosen by pointer, and by keyboard: Enter opens, the arrows move, Enter chooses, Escape closes, focus stays on the trigger", async ({ page }) => {
    await openCreate(page);
    await chooseLane(page, CREDIT_ROW);
    await expectRowSelected(laneRow(page, CREDIT_ROW));
    await expect(laneTrigger(page)).toBeFocused();
    await expect(laneTrigger(page)).toContainText("크레딧 모델");
    // The model of the lane: chosen with the keyboard from its trigger.
    await modelTrigger(page).focus();
    await page.keyboard.press("Enter");
    const list = page.getByRole("listbox", { name: "생성 모델", exact: true });
    await expect(list).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(list).toBeHidden();
    await expect(modelTrigger(page)).toBeFocused();
    // Escape closes an open list and leaves the choice as it was.
    const before = await pickedLabel(modelTrigger(page)).textContent();
    await page.keyboard.press("Enter");
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(modelTrigger(page)).toBeFocused();
    await expect(pickedLabel(modelTrigger(page))).toHaveText(before ?? "");
  });

  test("the state of a credit row is in its price line, and only an unavailable row is off", async ({ page }) => {
    await openCreate(page, "signedOut");
    await expect(slot(laneRow(page, CREDIT_ROW), "price")).toHaveText("HeiTuz 로그인 필요");
    await expect(laneRow(page, CREDIT_ROW)).not.toHaveAttribute("aria-disabled", "true");
    // The row can be chosen before the sign-in (C3), and the choice is kept.
    await chooseLane(page, CREDIT_ROW);
    await expectRowSelected(laneRow(page, CREDIT_ROW));
    await expect(laneRows(page)).toHaveCount(3);
  });

  test("a chip under the model names an option and its value, and moves focus to its control; the footer summary does the same", async ({ page }) => {
    await openCreate(page, "ready", true);
    await page.setViewportSize({ width: 1280, height: 800 });
    const chips = page.getByRole("group", { name: "자주 바꾸는 옵션" });
    await expect(chips.getByRole("button")).toHaveCount(3);
    // The chips are the kit's small toggle buttons with the control corner.
    for (const one of await measureAll(page, { id: "chip", hash: "#create", selector: ".option-chips .option-chip", count: "all" })) {
      expect(one.height).toBe(28);
      expect(one.radius).toBe(10);
      expect(one.astryx).toBe(true);
    }
    await expect(chips.getByRole("button", { name: /^크기 / })).toBeVisible();
    await expect(chips.getByRole("button", { name: /^품질 / })).toBeVisible();
    await expect(chips.getByRole("button", { name: /^개수 / })).toBeVisible();
    // Pressing a chip moves focus to the control below, and the chip of the control that has focus is the pressed one; nothing is changed.
    await chips.getByRole("button", { name: /^품질 / }).click();
    await expect(page.getByRole("combobox", { name: "품질", exact: true })).toBeFocused();
    await expect(chips.getByRole("button", { name: /^품질 / })).toHaveAttribute("aria-pressed", "true");
    await expect(chips.getByRole("button", { name: /^크기 / })).toHaveAttribute("aria-pressed", "false");
    await chips.getByRole("button", { name: /^개수 / }).click();
    await expect(page.getByRole("combobox", { name: "개수", exact: true })).toBeFocused();
    // The footer summary: the model, the references, the size and the count are buttons that move focus.
    const summary = page.getByLabel("생성 설정 요약");
    await summary.getByRole("button", { name: /^모델:/ }).click();
    await expect(modelTrigger(page)).toBeFocused();
    await summary.getByRole("button", { name: /^장수:/ }).click();
    await expect(page.getByRole("combobox", { name: "개수", exact: true })).toBeFocused();
    await summary.getByRole("button", { name: /^참조:/ }).click();
    await expect(page.getByRole("button", { name: "참조 이미지 첨부", exact: true })).toBeFocused();
  });

  test("the chips are the ones of the selected model: a lane that makes one image shows its count locked, and the reason is in words", async ({ page }) => {
    await openCreate(page, "ready", true);
    await chooseLane(page, CREDIT_ROW);
    const chips = page.getByRole("group", { name: "자주 바꾸는 옵션" });
    await expect(chips.getByRole("button", { name: /^개수 1장/ })).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByText("이 모델은 한 번에 1장씩 만듭니다").first()).toBeVisible();
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });

  test("on a touch phone the list opens as a sheet and a row is chosen with a tap; the closed control is a 44px target", async ({ page }) => {
    await openCreate(page, "ready", true);
    const box = await laneTrigger(page).boundingBox();
    // The trigger is the button inside the 44px control box.
    const control = await laneTrigger(page).evaluate((element) => element.closest(".model-picker__control")?.getBoundingClientRect().height ?? 0);
    expect(Math.round(control)).toBeGreaterThanOrEqual(44);
    expect(box).not.toBeNull();
    await laneTrigger(page).tap();
    // The list's sheet opens over the prompt sheet: it is the one named like the list.
    const dialog = page.getByRole("dialog", { name: "생성 프로바이더", exact: true });
    await expect(dialog).toBeVisible();
    const list = dialog.getByRole("listbox", { name: "생성 프로바이더", exact: true });
    await expect(list).toBeVisible();
    // A sheet is as wide as the screen: nothing is cut off, and the two sections are there.
    const width = await dialog.evaluate((element) => Math.round(element.getBoundingClientRect().width));
    expect(width).toBeGreaterThanOrEqual(370);
    await expect(list.getByRole("group", { name: "내 계정" })).toBeVisible();
    await expect(list.getByRole("group", { name: "크레딧 모델" })).toBeVisible();
    await list.getByRole("option").filter({ has: page.locator('[data-row-slot="name"]', { hasText: CREDIT_ROW }) }).tap();
    await expect(dialog).toBeHidden();
    await expectRowSelected(laneRow(page, CREDIT_ROW));
    // No horizontal scroll.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  });

  test("in the prompt sheet the footer summary's items are 44px targets and one moves focus to its control", async ({ page }) => {
    await openCreate(page, "ready", true);
    const summary = page.getByLabel("생성 설정 요약");
    await summary.getByRole("button", { name: /^모델:/ }).click();
    await expect(modelTrigger(page)).toBeFocused();
    const height = await summary.getByRole("button", { name: /^장수:/ }).evaluate((element) => Math.round(element.getBoundingClientRect().height));
    expect(height).toBeGreaterThanOrEqual(44);
  });

  test("the sizes of what the form draws: the chips are the kit's toggle buttons, the selector box and the summary items are 44px targets", async ({ page }) => {
    await openCreate(page, "ready", true);
    const probes: ReadonlyArray<readonly [FormLanguageProbe, { height: number; astryx?: boolean }]> = [
      [{ id: "selector", hash: "#create", selector: ".gen-provider-model .model-picker__control", count: "all" }, { height: 44, astryx: true }],
      [{ id: "chip", hash: "#create", selector: ".option-chips .option-chip", count: "all" }, { height: 44, astryx: true }],
      [{ id: "summary", hash: "#create", selector: ".generation-summary__item", count: "all" }, { height: 44 }],
    ];
    for (const [probe, expected] of probes) {
      const measured = await measureAll(page, probe);
      expect(measured.length, `${probe.id} matches`).toBeGreaterThan(0);
      for (const one of measured) {
        expect(one.height, `${probe.id} height`).toBeGreaterThanOrEqual(expected.height);
        if (expected.astryx) expect(one.astryx, `${probe.id} is drawn by astryx`).toBe(true);
      }
    }
  });
});
