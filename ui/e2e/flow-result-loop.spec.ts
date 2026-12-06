import { expect, test, type Page } from "@playwright/test";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { startFlow } from "./_flowSteps";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts, type CreditState } from "./fixtures/flow";
import { expectRowSelected, laneRow } from "./fixtures/modelPicker";
import { serveLibraryResults, shot } from "./libraryFixture";

/**
 * The result loop (B4), driven the way a user does and counted with `flow.*` only (plan v2 1.1).
 *   F3  a result becomes the start of the next one: "vary", change the prompt, generate. Three actions, and the reference the form holds is that result.
 *   F4  one cell of a sequence is picked, then saved or varied: two actions.
 * The result row is the dictionary's on every surface: "vary" and "edit" first, "save" beside them, the rest under "more". Nothing leaves the offline
 * preview server: the library fixture refuses every generation and records the attempt.
 */

const results = (page: Page) => page.locator(".result-actions").first();
const recent = (page: Page, index: number) => page.getByRole("button", { name: `최근 결과 열기: 라이브러리 결과 ${index}`, exact: true });
// The tray also holds a dashed "attach" slot with the same class; a reference is a slot named "@tag, n/limit".
const references = (page: Page) => page.locator('.composer__tray-slot[aria-label^="@"]');

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
});

test("F3: vary, change the prompt, generate: three actions, and the reference is the result that was varied", async ({ page }) => {
  const library = await serveLibraryResults(page, 3);
  await page.goto("/#create");
  await recent(page, 2).click();
  await expect(page.locator(".result-preview-frame .result-img")).toHaveAttribute("src", /lib-2\.png/);
  const row = results(page);
  // The same names, in the dictionary's order: vary and edit, then save, then the menu.
  const names = ["변형", "편집", "기기에 저장", "더보기"];
  await expect(row.getByRole("button")).toHaveCount(names.length);
  for (const [index, name] of names.entries()) await expect(row.getByRole("button").nth(index)).toHaveAccessibleName(name);
  await shot(page, "b4-result-row.png");

  const flow = startFlow(page);
  await flow.click(row.getByRole("button", { name: "변형", exact: true }));
  await expect(references(page)).toHaveCount(1);
  // The chip names the file it came from: the button that opens the origin leads back to exactly that result.
  const origin = page.getByRole("button", { name: /결과에서/ });
  await expect(origin).toHaveCount(1);
  // F3 "the reference chip's file name = the target": the basis chip and the tray slot both carry the varied result's file name.
  await expect(page.getByRole("list", { name: "기준 이미지" })).toContainText("lib-2.png");
  await expect(references(page).first()).toHaveAccessibleName(/lib-2\.png/);
  await flow.fill(page.locator(".composer__textarea:visible"), "같은 구도로 한 장 더");
  await shot(page, "b4-vary-tray.png");
  await flow.click(page.locator(".generate-btn:visible"));
  await expect.poll(() => library.generations.length).toBeGreaterThan(0);
  expect(flow.count()).toBeLessThanOrEqual(3);

  // The origin chip points at the target: pressing it shows lib-2 again, not the newest result.
  await recent(page, 0).click();
  await expect(page.locator(".result-preview-frame .result-img")).toHaveAttribute("src", /lib-0\.png/);
  await origin.click();
  await expect(page.locator(".result-preview-frame .result-img")).toHaveAttribute("src", /lib-2\.png/);
});

test("F3: the result's own 'more' menu closes on Escape and on a press outside, and keeps its items out of the page until opened", async ({ page }) => {
  await serveLibraryResults(page, 2);
  await page.goto("/#create");
  await recent(page, 0).click();
  const more = results(page).getByRole("button", { name: "더보기", exact: true });
  await expect(page.getByRole("menuitem")).toHaveCount(0);
  await more.click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  for (const name of ["같은 설정으로 다시", "설정만 가져오기", "참조로 추가", "영상으로", "새 워크플로로", "영역 편집", "복사", "정보", "휴지통"]) {
    await expect(menu.getByRole("menuitem", { name, exact: true })).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await more.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.locator(".composer__textarea:visible").click();
  await expect(page.getByRole("menu")).toHaveCount(0);
});

/** What the form language asks of a button (plan v2 V1, V2): the kit's button, 32px high with the control corner; on a phone a 44px target. */
async function measureRow(page: Page) {
  return page.locator(".result-actions").first().evaluate((row) => [...row.querySelectorAll("button")].map((button) => {
    const style = getComputedStyle(button);
    return { height: Math.round(button.getBoundingClientRect().height), radius: Math.round(Number.parseFloat(style.borderTopLeftRadius)), astryx: [button, ...button.querySelectorAll("*")].some((node) => [...node.classList].some((name) => name.startsWith("astryx-"))) };
  }));
}

test("the result row is the kit's: 32px buttons with the control corner on a desktop, 44px targets on a phone", async ({ page }) => {
  await serveLibraryResults(page, 2);
  await page.goto("/#create");
  await recent(page, 0).click();
  await expect(results(page)).toBeVisible();
  const desktop = await measureRow(page);
  expect(desktop.length).toBe(4);
  for (const button of desktop) expect(button).toEqual({ height: 32, radius: 10, astryx: true });

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(results(page)).toBeVisible();
  const phone = await measureRow(page);
  expect(phone.length).toBe(4);
  for (const button of phone) expect(button.height).toBeGreaterThanOrEqual(44);
});

/** A sequence of three cells: the create screen shows them as a grid; a picked cell shows its picture large with the same row. */
async function openSequence(page: Page) {
  const library = await serveLibraryResults(page, 3);
  const now = Date.now();
  const cells = [0, 1, 2].map((i) => ({ filename: `lib-${i}.png`, url: `/generated/lib-${i}.png`, thumb: `/generated/thumb-lib-${i}.png`, prompt: `라이브러리 결과 ${i}`,
    userPrompt: `라이브러리 결과 ${i}`, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", createdAt: now - i * 1000,
    sequenceId: "seq-fixture", sequenceIndex: i, sequenceTotalRequested: 3, sequenceStatus: "complete" }));
  await page.route("**/api/history?*", (route) => route.fulfill({ json: { items: cells } }));
  await page.goto("/#create");
  await page.getByRole("button", { name: "이미지 3장 묶음", exact: true }).click();
  const grid = page.locator(".multimode-sequence__slot.done");
  await expect(grid).toHaveCount(3);
  return { library, grid };
}

test("F4: one cell of a sequence is picked and saved: two actions", async ({ page }) => {
  const { library, grid } = await openSequence(page);
  const flow = startFlow(page);
  const downloaded = page.waitForEvent("download");
  await flow.click(grid.nth(1));
  const row = page.getByTestId("sequence-cell-actions");
  await expect(row.locator(".sequence-cell__preview")).toHaveAttribute("src", /lib-1\.png/);
  await flow.click(row.getByRole("button", { name: "기기에 저장", exact: true }));
  expect((await downloaded).suggestedFilename()).toBe("lib-1.png");
  expect(flow.count()).toBe(2);
  expect(library.generations).toEqual([]);
});

test("F4: one cell of a sequence is picked and varied: two actions, and the cell is the reference", async ({ page }) => {
  const { library, grid } = await openSequence(page);
  const flow = startFlow(page);
  await flow.click(grid.nth(2));
  const row = page.getByTestId("sequence-cell-actions");
  await expect(row.locator(".sequence-cell__preview")).toHaveAttribute("src", /lib-2\.png/);
  await flow.click(row.getByRole("button", { name: "변형", exact: true }));
  await expect(references(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: /결과에서/ })).toHaveCount(1);
  expect(flow.count()).toBe(2);
  expect(library.generations).toEqual([]);
});

test("F4: a sequence cell has the same menu as any result: run again, add to a workflow, info and the rest", async ({ page }) => {
  const { grid } = await openSequence(page);
  await grid.nth(0).click();
  const row = page.getByTestId("sequence-cell-actions");
  await row.getByRole("button", { name: "더보기", exact: true }).click();
  const menu = page.getByRole("menu");
  for (const name of ["같은 설정으로 다시", "설정만 가져오기", "참조로 추가", "새 워크플로로", "지금 워크플로에 추가", "정보", "휴지통"]) {
    await expect(menu.getByRole("menuitem", { name: new RegExp(name) })).toBeVisible();
  }
});

/**
 * S8: under a result made on the user's own account, one quiet offer to make it again with a credit model, "about N credits". It is shown only to
 * someone who can run it (the credit read is ready, or ready for the beta, and the balance covers the price), never as a main button, and pressing it
 * moves the settings to the create form and stops at the generate button: nothing is sent, the run still goes through its plan dialog.
 */
async function serveCreditOffer(page: Page, credit: CreditState, available: number, priced = true) {
  await serveCreditPlan(page, credit, { available });
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { lanes?: Record<string, { status: string; creditHints?: unknown }> };
    for (const id of ["oauth", "fal"]) if (body.lanes?.[id]) body.lanes[id].status = "ready";
    if (body.lanes?.fal && priced) body.lanes.fal.creditHints = { "gpt-image-2-5-flare": { amount: 6, basis: "firm" }, "gpt-image-2-5-sunburst": { amount: 9, basis: "provisional" } };
    await route.fulfill({ response, json: body });
  });
  const sends: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && /\/api\/(runs|generate|edit)(?:$|[/?])/.test(request.url()) && !/dry/i.test(request.postData() ?? "")) sends.push(request.url()); });
  return sends;
}

const offer = (page: Page) => page.getByRole("button", { name: /다른 모델로 다시 만들기/ });

test("S8: a result made on an account lane offers a credit model with its price; pressing it moves the settings and stops at the generate button, sending nothing", async ({ page }) => {
  const library = await serveLibraryResults(page, 2);
  const sends = await serveCreditOffer(page, "readyBeta", 70);
  await page.goto("/#create");
  await recent(page, 1).click();
  await expect(page.locator(".result-preview-frame .result-img")).toHaveAttribute("src", /lib-1\.png/);
  await expect(offer(page)).toHaveCount(1);
  await expect(offer(page)).toContainText("약 6 크레딧");
  await expect(offer(page), "firm price: not a start").not.toContainText("부터");
  // Not a main button: it sits outside the row, and the row keeps its own four.
  await expect(results(page).getByRole("button")).toHaveCount(4);
  await shot(page, "b4-credit-offer.png");

  await offer(page).click();
  await expectRowSelected(laneRow(page, /크레딧 모델/));
  await expect(page.getByRole("button", { name: "생성", exact: true })).toBeFocused();
  // The result's own settings came along: its prompt is in the form.
  await expect(page.locator(".composer__textarea:visible")).toHaveValue("라이브러리 결과 1");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(sends, "pressing it sends nothing").toEqual([]);
  expect(library.generations).toEqual([]);
});

test("S8: a draft the user is writing is asked about before it is replaced, and cancelling leaves the form and the model as they were", async ({ page }) => {
  await serveLibraryResults(page, 2);
  const sends = await serveCreditOffer(page, "readyBeta", 70);
  await page.goto("/#create");
  await recent(page, 1).click();
  await expect(offer(page)).toHaveCount(1);
  const prompt = page.locator(".composer__textarea:visible");
  await prompt.fill("다음 생성을 위해 쓰던 프롬프트");
  await offer(page).click();
  const question = page.getByRole("dialog", { name: "이 결과로 새로 시작" });
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "취소" }).click();
  await expect(question).toHaveCount(0);
  await expect(prompt).toHaveValue("다음 생성을 위해 쓰던 프롬프트");
  await expectRowSelected(laneRow(page, "GPT"));
  // Answering yes does what the offer says: the result's prompt, the credit model, the focus on the generate button.
  await offer(page).click();
  await page.getByRole("dialog", { name: "이 결과로 새로 시작" }).getByRole("button", { name: "바꾸기" }).click();
  await expectRowSelected(laneRow(page, /크레딧 모델/));
  await expect(prompt).toHaveValue("라이브러리 결과 1");
  await expect(page.getByRole("button", { name: "생성", exact: true })).toBeFocused();
  expect(sends).toEqual([]);
});

test("S8 on a phone: the offer opens the prompt sheet with the credit model chosen and the focus on its generate button, sending nothing", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 375, height: 812 });
  await serveLibraryResults(page, 2);
  const sends = await serveCreditOffer(page, "readyBeta", 70);
  await page.goto("/#create");
  await recent(page, 1).click();
  await expect(offer(page)).toHaveCount(1);
  await expect(page.locator("#create-inputs")).toHaveCount(0);
  await offer(page).click();
  const sheet = page.getByRole("dialog", { name: "프롬프트 고치기", exact: true });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("button", { name: "생성", exact: true })).toBeFocused();
  await expect(sheet.locator(".composer__textarea")).toHaveValue("라이브러리 결과 1");
  expect(sends, "pressing it sends nothing").toEqual([]);
});

for (const [who, credit, available] of [["signed out", "signedOut", 70], ["with fewer credits than the model's price", "readyBeta", 3], ["without a credit plan", "unavailable", 70]] as const) {
  test(`S8: the credit model is not offered to someone ${who}`, async ({ page }) => {
    await serveLibraryResults(page, 2);
    await serveCreditOffer(page, credit, available);
    await page.goto("/#create");
    await recent(page, 0).click();
    await expect(results(page)).toBeVisible();
    await expect(offer(page)).toHaveCount(0);
  });
}

test("S8: the credit model is not offered where no credit model has a price", async ({ page }) => {
  await serveLibraryResults(page, 2);
  await serveCreditOffer(page, "readyBeta", 70, false);
  await page.goto("/#create");
  await recent(page, 0).click();
  await expect(results(page)).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
});
