import { test, expect, type Page } from "@playwright/test";
import { holdFinger, serveLibraryResults, showViewer } from "./libraryFixture";
import { E2E_ORIGIN } from "./_origin";

/**
 * How the library's viewer is reached: the library opens on a grid of thumbnails, a click only selects, a double click or Enter
 * (a tap on a phone) opens the viewer, and Esc or the back button return to the same thumbnail with the keyboard focus on it.
 * Long presses and drags are timed by the browser, so the movement and release rules are unit-tested (library-open-gesture.test.ts);
 * what is checked here is that a real long press selects without opening. Nothing may send a generation request.
 */

test.beforeEach(async ({ page }) => {
  // Never connect to providers, and use fresh browser preferences for each test.
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== E2E_ORIGIN) return route.abort();
    return route.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  const health = await page.request.get("/api/health");
  expect((await health.json()).offlinePreview).toBe(true);
});

const positionText = (page: Page) => page.locator(".library-strip__position");
const tiles = (page: Page) => page.locator(".gallery__tile");
const activeTile = (page: Page) => page.locator(".gallery__tile--active");

test("a click selects a thumbnail, a double click opens the viewer, and Esc or the back button return to the same thumbnail", async ({ page }, testInfo) => {
  const fixture = await serveLibraryResults(page, 60);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#library");
  await expect(tiles(page).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("library-open-grid.png") });
  await tiles(page).nth(3).click();
  await expect(tiles(page).nth(3), "one click selects").toHaveClass(/gallery__tile--active/);
  await expect(page.locator(".library-viewer"), "and does not open the viewer").toHaveCount(0);
  await expect(page.locator(".library-info"), "the details show the selected thumbnail").toContainText("라이브러리 결과 3");
  await tiles(page).nth(5).dblclick();
  await expect(positionText(page)).toHaveText("6 / 60");
  await expect(page, "the address names the screen, not the view").toHaveURL(/#library$/);
  await page.screenshot({ path: testInfo.outputPath("library-open-viewer.png") });
  await page.keyboard.press("End");
  await expect(positionText(page)).toHaveText("60 / 60");
  await page.keyboard.press("Escape");
  await expect(page.locator(".library-viewer")).toHaveCount(0);
  await expect(activeTile(page), "Esc lands on the thumbnail that was up").toBeFocused();
  await expect(activeTile(page), "scrolled into view").toBeInViewport();
  await expect(page.locator(".library-info")).toContainText("라이브러리 결과 59");
  await page.keyboard.press("Enter");
  await expect(positionText(page), "Enter on the focused thumbnail opens it").toHaveText("60 / 60");
  await expect(page.locator(".library-viewer").getByRole("button", { name: "그리드로" }), "the viewer has no back button of its own").toHaveCount(0);
  const gridSwitch = page.getByRole("button", { name: "그리드", exact: true });
  await gridSwitch.click();
  await expect(page.locator(".library-viewer"), "the header's grid switch closes the viewer").toHaveCount(0);
  await expect(gridSwitch, "and keeps the focus it was pressed with").toBeFocused();
  await expect(activeTile(page), "the grid centres the tile that was up").toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("library-open-back.png") });
  await page.keyboard.press("Escape");
  await expect(page.locator(".library-viewer"), "Esc in the grid opens nothing").toHaveCount(0);
  expect(fixture.generations).toEqual([]);
});

test("the header's viewer switch opens the selected thumbnail, or the first one when nothing was picked", async ({ page }) => {
  const fixture = await serveLibraryResults(page, 12);
  await page.goto("/#library");
  await expect(tiles(page).first()).toBeVisible();
  await showViewer(page);
  await expect(positionText(page)).toHaveText("1 / 12");
  await page.getByRole("button", { name: "그리드", exact: true }).click();
  await tiles(page).nth(4).click();
  await showViewer(page);
  await expect(positionText(page)).toHaveText("5 / 12");
  expect(fixture.generations).toEqual([]);
});

test("the library opens on the grid whatever an older build stored, and the stored view is removed", async ({ page }) => {
  await serveLibraryResults(page, 12);
  await page.addInitScript(() => localStorage.setItem("imggen2.libraryView", "viewer"));
  await page.goto("/#library");
  await expect(tiles(page).first()).toBeVisible();
  await expect(page.locator(".library-viewer")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("imggen2.libraryView"))).toBeNull();
});

test("each tab opens on its grid, and the viewer a tab had up does not follow into the other tab", async ({ page }) => {
  const fixture = await serveLibraryResults(page, 12);
  await page.goto("/#library");
  await tiles(page).nth(2).dblclick();
  await expect(positionText(page)).toHaveText("3 / 12");
  await page.getByRole("tab", { name: "휴지통", exact: true }).click();
  await expect(page.locator(".library-viewer")).toHaveCount(0);
  await expect(page, "the address names the tab").toHaveURL(/#library\/trash$/);
  await page.getByRole("tab", { name: "생성 결과", exact: true }).click();
  await expect(tiles(page).first()).toBeVisible();
  await expect(page.locator(".library-viewer")).toHaveCount(0);
  expect(fixture.generations).toEqual([]);
});

test.describe("with a finger", () => {
  test.use({ hasTouch: true, viewport: { width: 1280, height: 800 } });

  test("one tap opens the viewer where a mouse click would only select", async ({ page }) => {
    const fixture = await serveLibraryResults(page, 12);
    await page.goto("/#library");
    await expect(tiles(page).first()).toBeVisible();
    await tiles(page).nth(3).tap();
    await expect(positionText(page)).toHaveText("4 / 12");
    expect(fixture.generations).toEqual([]);
  });

  test("a long press selects the thumbnail, lifting the finger does not open it, and the next tap does", async ({ page }) => {
    const fixture = await serveLibraryResults(page, 12);
    await page.goto("/#library");
    await expect(tiles(page).first()).toBeVisible();
    const lift = await holdFinger(page, tiles(page).nth(4));
    await expect(tiles(page).nth(4), "held long enough: selected").toHaveClass(/gallery__tile--active/);
    await expect(page.locator(".library-info")).toContainText("라이브러리 결과 4");
    await lift();
    await expect(page.locator(".library-viewer"), "letting go is not a tap").toHaveCount(0);
    await tiles(page).nth(4).tap();
    await expect(positionText(page)).toHaveText("5 / 12");
    expect(fixture.generations).toEqual([]);
  });
});
