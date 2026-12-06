import { expect, test, type Page } from "@playwright/test";
import { startFlow } from "./_flowSteps";
import { prepareFlowPage, serveImageAccounts } from "./fixtures/flow";
import { serveLibraryResults } from "./libraryFixture";

/**
 * Two results side by side (B4, plan v2 1.1 F10). In the library's grid a Ctrl, Cmd or Shift click on a tile starts selecting with that tile and the
 * one that was up already picked, so the comparison is two actions: that click and "compare". The same thing through the "select" switch takes a click
 * more for each tile. Looking never sends a request: the library fixture refuses every generation and records the attempt.
 */

const tile = (page: Page, index: number) => page.locator(".gallery__tile-wrap").filter({ has: page.locator(`img[src*="lib-${index}"]`) }).first().locator(".gallery__tile");
const bar = (page: Page) => page.getByRole("toolbar", { name: "선택한 이미지 작업" });

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
});

test("F10: a Shift-click on a second tile picks both, and 'compare' shows the two side by side: two actions", async ({ page }) => {
  const library = await serveLibraryResults(page, 4);
  await page.goto("/#library");
  await expect(tile(page, 2)).toBeVisible();

  const flow = startFlow(page);
  // The modifier is held while the tile is pressed: one gesture, one action.
  await page.keyboard.down("Shift");
  await flow.click(tile(page, 2));
  await page.keyboard.up("Shift");
  await expect(bar(page)).toBeVisible();
  await expect(bar(page).getByText("2장 선택됨")).toBeVisible();
  await flow.click(bar(page).getByRole("button", { name: "비교", exact: true }));
  expect(flow.count()).toBe(2);

  const dialog = page.getByRole("dialog", { name: "두 결과 비교" });
  await expect(dialog).toBeVisible();
  const images = dialog.locator("img");
  await expect(images).toHaveCount(2);
  const [first, second] = [(await images.nth(0).boundingBox())!, (await images.nth(1).boundingBox())!];
  expect(Math.abs(first.y - second.y), "side by side: the same top edge").toBeLessThan(2);
  expect(second.x, "the second one is to the right of the first").toBeGreaterThan(first.x + first.width - 2);
  expect(Math.abs(first.width - second.width), "at the same width").toBeLessThan(2);
  await expect(images.nth(0)).toHaveAttribute("src", /lib-0\.png/);
  await expect(images.nth(1)).toHaveAttribute("src", /lib-2\.png/);
  expect(library.generations).toEqual([]);

  // Closing it leaves the library as it was: still selecting, the same two picked, and the focus is back on the bar's button.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(bar(page).getByText("2장 선택됨")).toBeVisible();
  await expect(bar(page).getByRole("button", { name: "비교", exact: true })).toBeFocused();
});

test("F10: through the select switch: the bar's compare waits for exactly two", async ({ page }) => {
  await serveLibraryResults(page, 4);
  await page.goto("/#library");
  await page.getByRole("button", { name: "선택", exact: true }).click();
  const compare = bar(page).getByRole("button", { name: "비교", exact: true });
  await expect(compare).toHaveAttribute("aria-disabled", "true");
  // Why it waits is written in the bar (a hint is nothing on a phone), and the button is described by those words.
  const why = bar(page).getByText("두 장을 골라야 비교할 수 있어요");
  await expect(why).toBeVisible();
  await expect(compare).toHaveAccessibleDescription(/두 장을 골라야 비교할 수 있어요/);
  await tile(page, 0).click();
  await expect(compare).toHaveAttribute("aria-disabled", "true");
  await tile(page, 1).click();
  await expect(compare).not.toHaveAttribute("aria-disabled", "true");
  await expect(why).toHaveCount(0);
  await tile(page, 3).click();
  await expect(compare, "three picked: not a comparison").toHaveAttribute("aria-disabled", "true");
});

test("F10: the way every pointer and every phone has, with no modifier key, is four actions: the select switch, two tiles, 'compare'; the modifier click above is the shortcut", async ({ page }) => {
  await serveLibraryResults(page, 4);
  await page.goto("/#library");
  await expect(tile(page, 1)).toBeVisible();
  const flow = startFlow(page);
  await flow.click(page.getByRole("button", { name: "선택", exact: true }));
  await flow.click(tile(page, 0));
  await flow.click(tile(page, 1));
  await flow.click(bar(page).getByRole("button", { name: "비교", exact: true }));
  expect(flow.count(), "four: written down so the shortcut is not mistaken for the only way").toBe(4);
  await expect(page.getByRole("dialog", { name: "두 결과 비교" })).toBeVisible();
});

test("bulk: the bar names the same actions as a result does (save, new workflow), and favourite, select all, trash and cancel", async ({ page }) => {
  await serveLibraryResults(page, 3);
  await page.goto("/#library");
  await page.getByRole("button", { name: "선택", exact: true }).click();
  for (const name of ["모두 선택", "비교", "즐겨찾기", "기기에 저장", "새 워크플로로", "휴지통으로 이동", "선택 취소"]) {
    await expect(bar(page).getByRole("button", { name, exact: true })).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
});

/** The originals plus two saved versions of the first one: the grid lists the originals, and says how many edited versions an original has. */
async function serveWithEditedVersions(page: Page) {
  const library = await serveLibraryResults(page, 3);
  const now = Date.now();
  const original = (i: number) => ({ filename: `lib-${i}.png`, url: `/generated/lib-${i}.png`, thumb: `/generated/thumb-lib-${i}.png`, prompt: `라이브러리 결과 ${i}`,
    userPrompt: `라이브러리 결과 ${i}`, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", createdAt: now - i * 60_000 });
  const version = (n: number) => ({ ...original(0), filename: `lib-0-v${n}.png`, url: `/generated/lib-0-v${n}.png`, thumb: `/generated/thumb-lib-0.png`, prompt: `편집본 ${n}`,
    canvasVersion: true, canvasSourceFilename: "lib-0.png", createdAt: now + n });
  await page.route("**/api/history?*", (route) => route.fulfill({ json: { items: [version(1), version(2), original(0), original(1), original(2)] } }));
  return library;
}

test("C.4: an original says how many edited versions it has, and the 'edited' filter lists those versions apart from the originals", async ({ page }) => {
  const library = await serveWithEditedVersions(page);
  await page.goto("/#library");
  await expect(page.locator(".gallery__tile")).toHaveCount(3);
  const chip = page.locator(".gallery__edited-chip");
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveText("편집본 2");
  await expect(page.locator(".gallery__tile-wrap").filter({ has: chip }).locator('img[src*="thumb-lib-0"]')).toHaveCount(1);

  const filter = page.getByRole("combobox", { name: "편집본 필터", exact: true });
  await filter.selectOption({ label: "편집본만" });
  await expect(page.locator(".gallery__tile")).toHaveCount(2);
  await expect(page.locator(".gallery__edited-chip")).toHaveCount(0);
  await filter.selectOption({ label: "전체" });
  await expect(page.locator(".gallery__tile")).toHaveCount(3);
  expect(library.generations).toEqual([]);
});

test("E.2: a result picked in the library is offered as the work target elsewhere; nothing takes it until the user says so", async ({ page }) => {
  await serveLibraryResults(page, 4);
  await page.goto("/#library");
  await tile(page, 2).click();
  await page.locator(".nav-rail").getByRole("button", { name: "만들기", exact: true }).click();
  // The shell asks (its chip), and the create screen still shows what it showed.
  const chip = page.locator(".shell-chip--continue");
  await expect(chip).toBeVisible();
  await expect(chip).toContainText("라이브러리 결과 2");
  await expect(page.locator(".result-preview-frame .result-img"), "the offer did not put the result on the screen by itself").toHaveCount(0);
  await chip.getByRole("button", { name: "계속", exact: true }).click();
  await expect(page.locator(".result-preview-frame .result-img")).toHaveAttribute("src", /lib-2\.png/);
});
