import { test, expect, type Page } from "@playwright/test";
import { holdFinger, serveLibraryResults, shot } from "./libraryFixture";
import { E2E_ORIGIN } from "./_origin";

/**
 * The library on a phone (800px and narrower): the results grid is a wall of squares, three to a row (four from 600px, so a 768px tablet) and 3px apart, with nothing laid
 * over a tile; a long press picks a tile (ring and check), a tap opens the viewer, and the browser's Back closes the viewer and
 * lands on the same tile instead of leaving the app. Desktop keeps its grid. Nothing may send a generation request.
 */

const PHONES = [
  { name: "375", width: 375, height: 812 },
  { name: "390", width: 390, height: 844 },
  { name: "768", width: 768, height: 1024 },
];
const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;
const GAP = 3;
/** Three squares a row on a phone, four from 600px (a tablet; plan section 9 item 28). */
const columnsAt = (width: number) => (width >= 600 ? 4 : 3);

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

interface Box { readonly x: number; readonly y: number; readonly w: number; readonly h: number }

/** The boxes of the first `count` elements matching `selector`, in document order. */
function boxesOf(page: Page, selector: string, count: number): Promise<Box[]> {
  return page.locator(selector).evaluateAll((nodes, n) => nodes.slice(0, n).map((node) => {
    const r = node.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }), count);
}

/** Three (tablet: four) squares a row, edge to edge, GAP apart, and a row of them under the first row. */
function expectWall(boxes: readonly Box[], width: number, label: string) {
  const columns = columnsAt(width);
  const side = (width - GAP * (columns - 1)) / columns;
  expect(boxes[0]!.x, `${label}: edge to edge`).toBeCloseTo(0, 0);
  for (const [i, box] of boxes.entries()) {
    expect(box.w, `${label}: tile ${i} width`).toBeCloseTo(side, 0);
    expect(box.h, `${label}: tile ${i} is square`).toBeCloseTo(side, 0);
  }
  expect(boxes[1]!.x - (boxes[0]!.x + boxes[0]!.w), `${label}: gap`).toBeCloseTo(GAP, 0);
  expect(boxes[columns - 1]!.y, `${label}: ${columns} to a row`).toBeCloseTo(boxes[0]!.y, 0);
  expect(boxes[columns]!.y - (boxes[0]!.y + boxes[0]!.h), `${label}: the next row is one gap down`).toBeCloseTo(GAP, 0);
  expect(boxes[columns]!.x).toBeCloseTo(0, 0);
}

for (const phone of PHONES) {
  test.describe(`${phone.name}px phone`, () => {
    test.use({ hasTouch: true, viewport: { width: phone.width, height: phone.height } });

    test("the results grid is a wall of squares (three a row, four on a tablet) with no controls over the tiles, in every language", async ({ page }) => {
      const fixture = await serveLibraryResults(page, 40);
      for (const locale of LOCALES) {
        await page.addInitScript((loc) => localStorage.setItem("imggen2.locale", loc), locale);
        await page.goto("/#library");
        await page.reload();
        await expect(tiles(page).first()).toBeVisible();
        expectWall(await boxesOf(page, ".gallery__tile", 9), phone.width, `${locale} results`);
        await expect(page.locator(".gallery__group-header").first(), `${locale}: date headers stay`).toBeVisible();
      }
      await page.addInitScript(() => localStorage.setItem("imggen2.locale", "ko"));
      await page.reload();
      await expect(tiles(page).first()).toBeVisible();
      expect(await tiles(page).first().locator("img").evaluate((img) => getComputedStyle(img).objectFit), "pictures fill the square").toBe("cover");
      expect(await page.locator(".gallery__delete").count(), "the controls are there to be hidden, not missing").toBeGreaterThan(0);
      for (const control of [".gallery__delete", ".favorite-star", ".gallery__chain-overlay", ".gallery__tile-wrap .provenance-chip", ".gallery__caption"]) {
        await expect(page.locator(`${control}:visible`), `${control} is not on a tile`).toHaveCount(0);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "no sideways scroll").toBe(true);
      await shot(page, `phone${phone.name}-1-grid.png`);
      expect(fixture.generations).toEqual([]);
    });

    test("a long press picks a tile with a ring and a check, a tap opens the viewer, and Back closes it onto the same tile", async ({ page }) => {
      const fixture = await serveLibraryResults(page, 12);
      await page.goto("/#library");
      await expect(tiles(page).first()).toBeVisible();
      await expect(page.locator(".gallery__tile--picked"), "nothing is picked until the user picks").toHaveCount(0);
      const lift = await holdFinger(page, tiles(page).nth(4));
      const picked = tiles(page).nth(4);
      await expect(picked, "held long enough: picked").toHaveClass(/gallery__tile--picked/);
      expect(await picked.evaluate((node) => getComputedStyle(node, "::after").borderTopWidth), "a ring").toBe("3px");
      await expect(picked.locator(".library-tile-check"), "and a check mark").toBeVisible();
      await shot(page, `phone${phone.name}-2-longpress-picked.png`);
      await lift();
      await expect(page.locator(".library-viewer"), "letting go is not a tap").toHaveCount(0);
      await picked.tap();
      await expect(positionText(page)).toHaveText("5 / 12");
      await expect(page.locator(".library-viewer__media"), "the picture is in before the capture").toHaveJSProperty("complete", true);
      await shot(page, `phone${phone.name}-3-viewer.png`);
      await page.goBack();
      await expect(page.locator(".library-viewer"), "Back closes the viewer").toHaveCount(0);
      await expect(page, "and stays on the screen").toHaveURL(/#library$/);
      await expect(page.locator(".gallery__tile--active"), "on the tile that was up").toBeFocused();
      await expect(page.locator(".gallery__tile--active")).toBeInViewport();
      await shot(page, `phone${phone.name}-4-after-back.png`);
      expect(fixture.generations).toEqual([]);
    });
  });
}

test.describe("phone interactions", () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 812 } });
  test("closing the viewer inside the app leaves no entry behind, and Forward brings the viewer back", async ({ page }) => {
    await serveLibraryResults(page, 12);
    await page.goto("/#library");
    await tiles(page).nth(2).tap();
    await expect(positionText(page)).toHaveText("3 / 12");
    await page.getByRole("button", { name: "그리드", exact: true }).click();
    await expect(page.locator(".library-viewer")).toHaveCount(0);
    await expect(page.locator(".gallery__tile--active"), "the grid centres the tile that was up").toBeInViewport();
    await tiles(page).nth(6).tap();
    await expect(positionText(page)).toHaveText("7 / 12");
    await page.goBack();
    await expect(page.locator(".library-viewer")).toHaveCount(0);
    await page.goForward();
    await expect(positionText(page), "Forward reopens the viewer on the same result").toHaveText("7 / 12");
    await page.keyboard.press("Escape");
    await expect(page.locator(".library-viewer")).toHaveCount(0);
    await page.goBack();
    await expect(page, "with the viewer closed, Back is the browser's again: it leaves the app").toHaveURL("about:blank");
  });
  test("switching tabs with the viewer open keeps the tab", async ({ page }) => {
    const fixture = await serveLibraryResults(page, 12);
    await page.goto("/#library");
    await tiles(page).nth(1).tap();
    await expect(positionText(page)).toHaveText("2 / 12");
    await page.getByRole("tab", { name: "휴지통", exact: true }).click();
    await expect(page.locator(".library-viewer")).toHaveCount(0);
    await expect(page, "the tab change was not undone").toHaveURL(/#library\/trash$/);
    await page.getByRole("tab", { name: "생성 결과", exact: true }).click();
    await expect(tiles(page).first()).toBeVisible();
    await expect(page.locator(".library-viewer")).toHaveCount(0);
    expect(fixture.generations).toEqual([]);
  });
  test("the keyboard moves from tile to tile with nothing between them, and a focused tile shows a ring inside it", async ({ page }) => {
    await serveLibraryResults(page, 12);
    await page.goto("/#library");
    await expect(tiles(page).first()).toBeVisible();
    await tiles(page).first().focus();
    await page.keyboard.press("Tab");
    await expect(tiles(page).nth(1), "no hidden control takes a tab stop").toBeFocused();
    const ring = await tiles(page).nth(1).evaluate((node) => { const s = getComputedStyle(node); return `${s.outlineStyle} ${s.outlineWidth}`; });
    expect(ring).toBe("solid 3px");
    await shot(page, "phone375-6-focus-ring.png");
  });
  test("a result's actions are in the viewer and its details, not on the tile", async ({ page }) => {
    await serveLibraryResults(page, 12);
    await page.goto("/#library");
    await tiles(page).nth(2).tap();
    await expect(positionText(page)).toHaveText("3 / 12");
    await expect(page.locator(".favorite-star--result"), "the favourite star is on the viewer's picture").toBeVisible();
    await page.getByRole("button", { name: "정보", exact: true }).click();
    const info = page.locator(".library-info");
    await expect(info).toBeVisible();
    await expect(info.getByRole("button", { name: "기기에 저장", exact: true }), "download is in the details").toBeVisible();
    await expect(info.getByRole("button", { name: "변형", exact: true }), "vary is in the details").toBeVisible();
    await expect(info.getByRole("button", { name: "편집", exact: true }), "edit is in the details").toBeVisible();
    await info.getByRole("button", { name: "더보기", exact: true }).click();
    // On a phone the menu is a sheet of buttons, named "more", above the details.
    const sheet = page.getByRole("group", { name: "더보기", exact: true });
    await expect(sheet.getByRole("button", { name: "휴지통", exact: true }), "trash is in the details menu").toBeVisible();
    await shot(page, "phone375-5-viewer-details.png");
    await expect(page.getByRole("dialog", { name: "정보", exact: true }), "the phone's details are a modal sheet").toBeVisible();
    // The first Escape closes the menu that is on top; the second closes the details.
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(info).toHaveCount(0);
    await expect(page.getByRole("button", { name: "정보", exact: true })).toBeFocused();
  });
  test("a long list keeps to a window of thumbnails on a phone", async ({ page }) => {
    const fixture = await serveLibraryResults(page, 1500);
    await page.goto("/#library");
    await expect(tiles(page).nth(8).locator("img")).toHaveJSProperty("complete", true);
    expect(await page.locator(".gallery__tile-wrap").count(), "only the rows near the view are drawn").toBeLessThan(90);
    expect(fixture.thumbnails.length, "and only their thumbnails are fetched").toBeLessThan(100);
    await page.locator(".gallery__scroll").evaluate((node) => { node.scrollTop = node.scrollHeight; });
    await expect(page.locator('.gallery__tile img[src*="thumb-lib-1499"]')).toHaveJSProperty("complete", true);
    expect(await page.locator(".gallery__tile-wrap").count(), "still only a window after the jump to the end").toBeLessThan(90);
    expect(fixture.thumbnails.length, "the two windows together stay a small part of 1500").toBeLessThan(200);
    expect(fixture.generations).toEqual([]);
  });
});

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("1280px keeps the auto-fill grid, the borders and the controls the tiles had", async ({ page }) => {
    const fixture = await serveLibraryResults(page, 24);
    await page.goto("/#library");
    await expect(tiles(page).first()).toBeVisible();
    const boxes = await boxesOf(page, ".gallery__tile", 4);
    expect(boxes[0]!.w, "tiles are at least 170px").toBeGreaterThanOrEqual(169);
    expect(boxes[1]!.x - (boxes[0]!.x + boxes[0]!.w), "10px apart").toBeCloseTo(10, 0);
    expect(await tiles(page).first().evaluate((node) => getComputedStyle(node).borderTopWidth)).toBe("2px");
    await tiles(page).nth(1).hover();
    await expect(page.locator(".gallery__tile-wrap").nth(1).locator(".favorite-star"), "the star appears on hover").toBeVisible();
    await tiles(page).nth(1).click();
    await expect(page.locator(".gallery__tile--picked .library-tile-check"), "a chosen tile is marked by its border, not by the phone's check").toBeHidden();
    await shot(page, "desktop1280-grid.png");
    expect(fixture.generations).toEqual([]);
  });
});
