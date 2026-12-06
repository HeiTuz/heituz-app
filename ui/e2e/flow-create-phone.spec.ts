import { expect, test, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { startFlow } from "./_flowSteps";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts } from "./fixtures/flow";
import { serveLibraryResults, solidPng } from "./libraryFixture";

/**
 * The create screen on a phone and the way back from a result to a changed prompt (plan v2 F3, flow brief B.1, B.4, S4). On a phone the result is the
 * screen and the form is the "edit the prompt" sheet: a variation opens the sheet, the prompt is changed there and the generate press is the third
 * action; looking at the result and at the form never scrolls the page. The @ menu works inside that sheet. Where a variation leaves its source as a
 * base, the form says so in a chip that can be taken off. Nothing is generated: the library fixture refuses every generation, edit and run, and records
 * the attempt.
 */

const PHONE = { width: 375, height: 812 };
const NAME = "라이브러리 결과";
/** Three results of one sequence, so the create screen shows a grid and a cell's own row (the variation button among them). */
const cellsOf = (count: number) => Array.from({ length: count }, (_, i) => ({ filename: `lib-${i}.png`, url: `/generated/lib-${i}.png`, thumb: `/generated/thumb-lib-${i}.png`,
  prompt: `${NAME} ${i}`, userPrompt: `${NAME} ${i}`, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", createdAt: Date.now() - i * 1000,
  sequenceId: "seq-fixture", sequenceIndex: i, sequenceTotalRequested: count, sequenceStatus: "complete" }));

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, "unavailable");
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  // The sheet slides up; what is measured below is measured once it is in place.
  await page.emulateMedia({ reducedMotion: "reduce" });
});

/** The create screen with a sequence of three, and the second cell picked: its picture is large and its action row is up. */
async function openCell(page: Page): Promise<{ generations: string[] }> {
  const library = await serveLibraryResults(page, 3);
  await page.route("**/api/history?*", (route) => route.fulfill({ json: { items: cellsOf(3) } }));
  await page.goto("/#create");
  await page.getByRole("button", { name: "이미지 3장 묶음", exact: true }).click();
  const grid = page.locator(".multimode-sequence__slot.done");
  await expect(grid).toHaveCount(3);
  await grid.nth(1).click();
  await expect(page.getByTestId("sequence-cell-actions")).toBeVisible();
  return library;
}
const scrollOf = (page: Page) => page.evaluate(() => ({ top: document.scrollingElement?.scrollTop ?? 0, height: document.scrollingElement?.scrollHeight ?? 0, width: document.documentElement.scrollWidth <= innerWidth }));

test("F3 on a phone: a variation opens the prompt sheet; change the prompt and generate, three actions", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const library = await openCell(page);
  // The result is the screen: the form is not in the page until the sheet opens.
  await expect(page.locator("#create-inputs")).toHaveCount(0);

  const flow = startFlow(page);
  await flow.click(page.getByTestId("sequence-cell-actions").getByRole("button", { name: "변형", exact: true })); // 1
  const sheet = page.getByRole("dialog", { name: "프롬프트 고치기", exact: true });
  await expect(sheet).toBeVisible();
  const prompt = sheet.getByRole("textbox", { name: /첨부한 이미지로|원하는 이미지/ });
  await expect(prompt).toBeFocused();
  // The variation changed what the result shows; from here the page must stay where it is while the prompt is changed and generated.
  const before = await scrollOf(page);
  await flow.fill(prompt, "다른 구도로 한 장 더"); // 2
  await flow.click(sheet.getByRole("button", { name: "생성", exact: true })); // 3
  await expect.poll(() => library.generations.length).toBeGreaterThan(0);
  expect(flow.count()).toBe(3);
  // Changing the prompt and pressing generate did not move the page.
  const after = await scrollOf(page);
  expect(after.top).toBe(before.top);
  expect(after.width, "no sideways scroll").toBe(true);
});

test("the result and the form are never on the screen together, and switching between them scrolls the page not at all", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await openCell(page);
  const bar = page.getByTestId("create-bar");
  const before = await scrollOf(page);
  await bar.getByRole("button", { name: "프롬프트 고치기", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "프롬프트 고치기", exact: true });
  await expect(sheet.locator("#create-inputs")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "생성", exact: true })).toBeVisible();
  // The footer (cost and generate) stays inside the sheet's view.
  const box = (await sheet.getByRole("button", { name: "생성", exact: true }).boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height);
  expect((await scrollOf(page)).top).toBe(before.top);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.locator("#create-inputs")).toHaveCount(0);
  const after = await scrollOf(page);
  expect(after).toEqual(before);
  // The bar is above the tab bar and 44px high.
  const open = (await bar.getByRole("button").boundingBox())!;
  expect(open.height).toBeGreaterThanOrEqual(44);
});

test("the @ menu works inside the sheet: it is above it and a choice goes into the prompt", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const element = { id: "el_hero", kind: "element", name: "Hero", filePath: null, folderId: null, notes: null, metadata: { elementKind: "character", refs: ["hero.png"] }, tags: ["lead"], createdAt: 1, updatedAt: 1 };
  await page.route(/\/api\/assets(?:\?.*)?$/, (route) => route.request().method() === "GET" ? route.fulfill({ json: { assets: [element], nextCursor: null } }) : route.fallback());
  await openCell(page);
  await page.getByTestId("create-bar").getByRole("button", { name: "프롬프트 고치기", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "프롬프트 고치기", exact: true });
  const prompt = sheet.getByRole("textbox", { name: /첨부한 이미지로|원하는 이미지/ });
  await prompt.fill("");
  await prompt.pressSequentially("@");
  const menu = page.getByRole("listbox");
  await expect(menu).toBeVisible();
  // Drawn inside the sheet's dialog as a top-layer popover, so the page's inert state does not reach it and nothing covers it.
  expect(await menu.evaluate((node) => ({ inDialog: Boolean(node.closest("dialog")), popover: node.parentElement?.matches(":popover-open") ?? false }))).toEqual({ inDialog: true, popover: true });
  const box = (await menu.boundingBox())!;
  const covered = await page.evaluate(({ x, y }) => { const top = document.elementFromPoint(x, y); return Boolean(top?.closest("[role=listbox]")); }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  expect(covered, "the menu is what is under its own middle").toBe(true);
  await page.getByRole("option", { name: /Hero/ }).click();
  await expect(prompt).toHaveValue(/@Hero/);
  // Escape closes the menu first and leaves the sheet open.
  await prompt.pressSequentially(" @");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(sheet).toBeVisible();
});

test("B.1: a result added as a base is a chip above the form, and the cross takes that attachment off and no other", async ({ page }) => {
  const library = await openCell(page);
  const inputs = page.locator("#create-inputs");
  await expect(inputs.getByRole("list", { name: "기준 이미지" })).toHaveCount(0);
  // A picture of the user's own, attached first, and then the picked result as a base ("add as reference" on the result's row).
  await page.locator('#create-inputs input[type="file"]').setInputFiles({ name: "mine.png", mimeType: "image/png", buffer: solidPng(32, 32, [90, 40, 200]) });
  const slots = page.locator('.composer__tray-slot[aria-label^="@"]');
  await expect(slots).toHaveCount(1);
  await page.getByTestId("sequence-cell-actions").getByRole("button", { name: "더보기", exact: true }).click();
  await page.getByRole("menuitem", { name: "참조로 추가", exact: true }).click();
  const chips = inputs.getByRole("list", { name: "기준 이미지" });
  await expect(chips.getByText("lib-1.png 이미지 기준")).toBeVisible();
  await expect(slots).toHaveCount(2);
  const cross = chips.getByRole("button");
  await cross.click();
  await expect(chips).toHaveCount(0);
  // The cross left with its chip: the focus goes to the prompt, never to the page's body.
  await expect(inputs.locator(".composer__textarea")).toBeFocused();
  await expect(slots).toHaveCount(1);
  await expect(slots.first()).toHaveAccessibleName(/^@Image_1/);
  expect(library.generations, "taking a base off generates nothing").toEqual([]);
});

test("first run on a phone: the screen has one 'write the prompt' button, the bar's, and the empty stage draws none of its own", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.route("**/api/history?*", (route) => route.fulfill({ json: { items: [] } }));
  await page.goto("/#create");
  await expect(page.locator(".create-empty")).toBeVisible();
  await expect(page.getByRole("button", { name: "프롬프트 쓰기", exact: true })).toHaveCount(1);
  await expect(page.getByTestId("create-bar").getByRole("button", { name: "프롬프트 쓰기", exact: true })).toBeVisible();
});

test("B.1 on a phone: the cross of a base chip is a 44px target, and taking it off leaves the focus in the prompt", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await openCell(page);
  await page.getByTestId("sequence-cell-actions").getByRole("button", { name: "더보기", exact: true }).click();
  await page.getByRole("menuitem", { name: "참조로 추가", exact: true }).click();
  await page.getByTestId("create-bar").getByRole("button").click();
  const sheet = page.getByRole("dialog", { name: "프롬프트 고치기", exact: true });
  const chips = sheet.getByRole("list", { name: "기준 이미지" });
  const cross = chips.getByRole("button");
  const size = (await cross.boundingBox())!;
  expect(size.width, "the cross is a 44px target").toBeGreaterThanOrEqual(44);
  expect(size.height).toBeGreaterThanOrEqual(44);
  expect((await chips.locator("li").first().boundingBox())!.height, "and so is the chip's row").toBeGreaterThanOrEqual(44);
  await cross.click();
  await expect(chips).toHaveCount(0);
  await expect(sheet.locator(".composer__textarea")).toBeFocused();
});
