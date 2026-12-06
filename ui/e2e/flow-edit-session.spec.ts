import { expect, test, type Page } from "@playwright/test";
import { startFlow } from "./_flowSteps";
import { prepareFlowPage, serveImageAccounts } from "./fixtures/flow";
import { solidPng, serveLibraryResults, shot } from "./libraryFixture";
import { applyButton, editorStep, panel } from "./_photoEditHarness";
import { fixture as serveAgent, TALK } from "./_agentFixture";
import { measureAll } from "./fixtures/form-language/_probe";
import { openEditScreen, probes as B8 } from "./fixtures/form-language/B8";

/**
 * The edit session (P3-B), driven the way a user does and counted with `flow.*` only (plan v2 1.1, F5 to F7, and I7).
 *   F5  a retouch is applied, the follow-up card appears, "make from this photo" puts the saved version into the create form, and the
 *       generate press is reached within five actions; applying alone attaches no reference on either edit surface.
 *   F6  one press on a result's edit button opens the editor on exactly that result (the session's target is the one that was pressed).
 *   F7  the rail's "create" is always the form; moving to another screen or pressing the rail ends the session; picking another result
 *       while the canvas is open takes the canvas along.
 *   I7  looking at results never asks the server to split an image.
 * Nothing leaves the offline preview server: the library fixture refuses every generation, edit and run, and records the attempt.
 */

const rail = (page: Page) => page.locator(".nav-rail");
// The tray also holds a dashed "attach" slot with the same class; a reference is a slot named "@tag, n/limit".
const references = (page: Page) => page.locator('.composer__tray-slot[aria-label^="@"]');
const recent = (page: Page, index: number) => page.getByRole("button", { name: `최근 결과 열기: 라이브러리 결과 ${index}`, exact: true });
/** A double click on the result in the create screen opens the canvas on it (Canvas.tsx). */
const openCanvas = (page: Page) => page.locator(".result-preview-frame .result-img");

/** Answers the canvas-version save with a fake saved version of `lib-0.png`, and records every save the page sent. */
async function fakeCanvasSave(page: Page): Promise<string[]> {
  const saves: string[] = [];
  await page.route("**/generated/lib-0-v1.png*", (route) => route.fulfill({ contentType: "image/png", body: solidPng(640, 480, [30, 120, 90]) }));
  await page.route("**/api/canvas-versions?*", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    saves.push(route.request().url());
    return route.fulfill({ json: { item: {
      filename: "lib-0-v1.png", url: "/generated/lib-0-v1.png", image: "/generated/lib-0-v1.png", canvasVersion: true,
      canvasSourceFilename: "lib-0.png", canvasMergedAt: Date.now(), createdAt: Date.now(), provider: "oauth", model: "gpt-6-luna", size: "1024x1024",
    } } });
  });
  return saves;
}

/** Counts every POST to the segment route: viewing a result must send none. */
function watchSegmentPosts(page: Page): string[] {
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/segments(?:$|\?)/.test(request.url())) posts.push(request.url());
  });
  return posts;
}

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
});

test("F5: retouch, apply, 'make from this photo', prompt, generate: five actions, and applying attaches nothing by itself", async ({ page }) => {
  const library = await serveLibraryResults(page, 3);
  const saves = await fakeCanvasSave(page);
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");

  const flow = startFlow(page);
  await flow.fill(page.getByLabel("색온도", { exact: true }), "30");
  await flow.click(applyButton(page));
  const card = page.getByTestId("edit-followup");
  await expect(card).toBeVisible();
  await shot(page, "p3b-followup-photo-edit.png");
  expect(saves).toHaveLength(1);
  for (const name of ["이 사진으로 만들기", "기기에 저장", "라이브러리에서 보기"]) await expect(card.getByRole("button", { name, exact: true })).toBeVisible();

  await flow.click(card.getByRole("button", { name: "이 사진으로 만들기", exact: true }));
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "classic");
  await expect(references(page)).toHaveCount(1);
  await flow.fill(page.locator(".composer__textarea:visible"), "같은 사진으로 한 장 더");
  await flow.click(page.locator(".generate-btn:visible"));
  await expect.poll(() => library.generations.length).toBeGreaterThan(0);
  expect(flow.count()).toBeLessThanOrEqual(5);
});

test("F5: applying on the canvas tool attaches no reference either; the same card offers the same three things", async ({ page }) => {
  await serveLibraryResults(page, 3);
  const saves = await fakeCanvasSave(page);
  // The canvas is opened where it always was: a double click on the picture of the create screen (a library tile's "edit" is the photo editor now).
  await page.goto("/#create");
  await recent(page, 0).click();
  await openCanvas(page).dblclick();
  await expect(page.locator(".canvas--mode-open")).toBeVisible();
  await page.getByRole("button", { name: "보정", exact: false }).first().click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
  await page.getByLabel("색온도", { exact: true }).fill("30");
  await applyButton(page).click();
  const card = page.getByTestId("edit-followup");
  await expect(card).toBeVisible();
  expect(saves).toHaveLength(1);
  await expect(references(page)).toHaveCount(0);
  await card.getByRole("button", { name: "이 사진으로 만들기", exact: true }).click();
  await expect(references(page)).toHaveCount(1);
});

test("F6: the edit button of the Nth library tile opens the photo editor on exactly that result, in one action", async ({ page }) => {
  await serveLibraryResults(page, 4);
  await page.goto("/#library");
  for (const index of [2, 0, 3]) {
    const tile = page.locator(".gallery__tile-wrap").filter({ has: page.locator(`img[src*="lib-${index}"]`) }).first();
    await tile.hover();
    const flow = startFlow(page);
    await flow.click(tile.getByRole("button", { name: "편집", exact: true }));
    expect(flow.count()).toBe(1);
    await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "photo-edit");
    await expect(editorStep(page)).toBeVisible();
    await expect(page.locator(".photo-edit-stage__img")).toHaveAttribute("src", new RegExp(`lib-${index}\\.png`));
    await rail(page).getByRole("button", { name: "라이브러리", exact: true }).click();
    await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "library");
  }
});

test("F6: an agent result's 'to edit' opens the photo editor on exactly that result, in one action", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await serveAgent(page, "ready", TALK);
  const thumb = page.locator(".agent-message-list .agent-result-thumb").nth(2);
  const picked = /(i\d)-drawn/.exec((await thumb.locator("img").getAttribute("src")) ?? "")?.[1];
  expect(picked).toBeTruthy();
  await thumb.click();
  // The result area's row (the dictionary's agent row) names it "edit"; the rail has a button of that name too, so it is looked for in the area.
  const toEdit = page.getByRole("region", { name: "결과", exact: true }).getByRole("button", { name: "편집", exact: true });
  await expect(toEdit).toBeVisible();
  const flow = startFlow(page);
  await flow.click(toEdit);
  expect(flow.count()).toBe(1);
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "photo-edit");
  await expect(editorStep(page)).toBeVisible();
  // The editor holds the file that was pressed, not the one the app showed before.
  await expect(page.locator(".photo-edit-stage__img")).toHaveAttribute("src", new RegExp(`${picked}-drawn`));
});

test("F7: the rail's 'create' is the form, not the canvas it was pressed from; any rail press ends the session", async ({ page }) => {
  await serveLibraryResults(page, 3);
  await page.goto("/#create");
  await recent(page, 1).click();
  await openCanvas(page).dblclick();
  await expect(page.locator(".canvas--mode-open")).toBeVisible();

  await rail(page).getByRole("button", { name: "만들기", exact: true }).click();
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "classic");
  await expect(page.locator(".canvas--mode-open")).toHaveCount(0);
  await expect(page.locator(".composer__textarea:visible")).toBeVisible();

  // Opened again, then left for another screen: back on "create" it is the form too.
  await recent(page, 1).click();
  await openCanvas(page).dblclick();
  await expect(page.locator(".canvas--mode-open")).toBeVisible();
  await rail(page).getByRole("button", { name: "홈", exact: true }).click();
  await rail(page).getByRole("button", { name: "만들기", exact: true }).click();
  await expect(page.locator(".canvas--mode-open")).toHaveCount(0);
});

test("F7: while the canvas is open, picking another result in the create screen takes the canvas to it", async ({ page }) => {
  await serveLibraryResults(page, 3);
  await page.goto("/#create");
  await recent(page, 0).click();
  await openCanvas(page).dblclick();
  await expect(page.locator(".canvas--mode-open")).toBeVisible();
  await expect(page.locator(".canvas--mode-open .result-img").first()).toHaveAttribute("src", /lib-0\.png/);
  // The history strip is folded away while the canvas is open; the viewer's arrow keys are the way to another result.
  await page.locator(".canvas--mode-open .result-container").focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".canvas--mode-open")).toBeVisible();
  await expect(page.locator(".canvas--mode-open .result-img").first()).toHaveAttribute("src", /lib-1\.png/);
});

test("sequence: a picked cell shows its picture large with its action row, and 'edit' opens the editor on that cell", async ({ page }) => {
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
  await expect(page.getByTestId("sequence-cell-actions")).toHaveCount(0);
  await grid.nth(1).click();
  const row = page.getByTestId("sequence-cell-actions");
  await expect(row).toBeVisible();
  await expect(row.locator(".sequence-cell__preview")).toHaveAttribute("src", /lib-1\.png/);
  await shot(page, "p3b-sequence-cell-actions.png");
  for (const name of ["변형", "편집", "기기에 저장", "더보기"]) await expect(row.getByRole("button", { name, exact: true })).toBeVisible();
  const flow = startFlow(page);
  await flow.click(row.getByRole("button", { name: "편집", exact: true }));
  expect(flow.count()).toBe(1);
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "photo-edit");
  await expect(editorStep(page)).toBeVisible();
  await expect(page.locator(".photo-edit-stage__img")).toHaveAttribute("src", /lib-1\.png/);
  expect(library.generations).toEqual([]);
});

test("I7: viewing results, in the create screen, the library and the editor, sends no segment request", async ({ page }) => {
  await serveLibraryResults(page, 3);
  const posts = watchSegmentPosts(page);
  await page.goto("/#create");
  await recent(page, 0).click();
  await expect(page.locator(".segments-panel")).toBeVisible();
  await recent(page, 1).click();
  await rail(page).getByRole("button", { name: "라이브러리", exact: true }).click();
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 1", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(page.locator(".segments-panel--photo")).toBeVisible();
  expect(posts).toEqual([]);
});

/** An edit that was not applied: leaving the screen (a rail press here) waits for the app's own confirmation, on the photo editor and on the canvas tool alike. */
async function expectLeaveWaitsForConfirmation(page: Page, mode: "photo-edit" | "classic", target: { rail: string; mode: string }): Promise<void> {
  await rail(page).getByRole("button", { name: target.rail, exact: true }).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toBeVisible();
  await expect(page.locator(".app"), "the screen is not left while the question is open").toHaveAttribute("data-ui-mode", mode);
  await expect(ask.getByRole("button", { name: "취소", exact: true }), "the first focus is the least destructive answer").toBeFocused();
  await page.keyboard.press("Escape");
  await expect(ask, "Escape answers no").toHaveCount(0);
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", mode);
  await expect(panel(page)).toBeVisible();
  await rail(page).getByRole("button", { name: target.rail, exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "버리고 계속", exact: true }).click();
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", target.mode);
}

test("unapplied edits on the photo editor: a rail press asks first (an alert dialog, cancel focused), no leaves the editor as it was, yes leaves", async ({ page }) => {
  await serveLibraryResults(page, 3);
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await page.getByLabel("색온도", { exact: true }).fill("30");
  await expectLeaveWaitsForConfirmation(page, "photo-edit", { rail: "홈", mode: "home" });
});

test("unapplied edits on the canvas tool: a rail press asks the same question and waits for the answer", async ({ page }) => {
  await serveLibraryResults(page, 3);
  await page.goto("/#library");
  // The canvas tool is in the result's "more" menu, in the library's viewer (a tile's hover holds vary, edit and save).
  await page.locator(".gallery__tile").first().dblclick();
  await expect(page.locator(".library-viewer")).toBeVisible();
  await page.locator(".library-info").getByRole("button", { name: "더보기", exact: true }).click();
  await page.getByRole("menuitem", { name: "영역 편집", exact: true }).click();
  await expect(page.locator(".canvas--mode-open")).toBeVisible();
  await page.getByRole("button", { name: "보정", exact: false }).first().click();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
  await page.getByLabel("색온도", { exact: true }).fill("30");
  await expectLeaveWaitsForConfirmation(page, "classic", { rail: "라이브러리", mode: "library" });
});

/** The form-language probes of the editor's and the canvas tool's rows (V1, V2): astryx buttons of the toolbar's size, with the control corner; 44px on a phone. */
for (const probe of B8) {
  test(`B8 form language ${probe.id}`, async ({ page }) => {
    await page.setViewportSize(probe.viewport ?? { width: 1280, height: 800 });
    await openEditScreen(page, probe);
    await expect(page.locator(probe.selector).first()).toBeVisible();
    const measured = await measureAll(page, probe);
    expect(measured.length, "matches").toBeGreaterThan(0);
    for (const [at, one] of measured.entries()) {
      const where = `match ${at + 1} of ${measured.length}`;
      if (probe.height !== undefined) expect(one.height, `${where} height`).toBe(probe.height);
      if (probe.radius !== undefined) expect(one.radius, `${where} radius`).toBe(probe.radius);
      if (probe.astryx !== undefined) expect(one.astryx, `${where} drawn by an astryx component`).toBe(probe.astryx);
    }
  });
}

test("the canvas tool's menu and popover take their own Escape: the press closes the open one and the canvas stays", async ({ page }) => {
  await serveLibraryResults(page, 3);
  await page.goto("/#create");
  await recent(page, 0).click();
  await openCanvas(page).dblclick();
  const canvas = page.locator(".canvas--mode-open");
  await expect(canvas).toBeVisible();
  await page.getByRole("button", { name: /^선택 \(1\)/ }).click();
  await expect(page.getByRole("menuitem", { name: /^펜/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: /^펜/ })).toHaveCount(0);
  await expect(canvas, "the tool menu's Escape does not also close the canvas").toBeVisible();
  await page.locator(".canvas-toolbar").getByRole("button", { name: "스타일", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "색상" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox", { name: "색상" })).toHaveCount(0);
  await expect(canvas, "the style popover's Escape does not also close the canvas").toBeVisible();
});
