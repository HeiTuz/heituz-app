import { test, expect, type Page } from "@playwright/test";
import { serveLibraryResults, showViewer } from "./libraryFixture";
import { E2E_ORIGIN } from "./_origin";

/**
 * The library's viewer view: the picture over a thumbnail strip, reached from the grid the library opens on (library-open.spec.ts
 * has the gestures that open it), the two tabs, the phone layout, the focus and keys, and what a running request does when the
 * panels fold. None of it may send a generation request; the fixture refuses and records those.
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
const bigPicture = (page: Page) => page.locator(".library-viewer img.library-viewer__media");

test("library opens on a grid, a double click brings up a viewer over a thumbnail strip that pages by key, wheel and click", async ({ page }, testInfo) => {
  const fixture = await serveLibraryResults(page, 1500);
  await page.goto("/#library");
  await expect(page.locator(".gallery__tile").first()).toBeVisible();
  await expect(page.locator(".library-viewer"), "thumbnails first: no picture until one is opened").toHaveCount(0);
  await expect(page.locator(".library-info"), "the details start open on a laptop and follow the selected thumbnail").toContainText("라이브러리 결과 0");
  await expect.poll(() => fixture.thumbnails.length).toBeGreaterThan(5);
  const inGrid = fixture.thumbnails.length;
  expect(inGrid, "the grid draws and fetches what is near the view, not the fifteen hundred").toBeLessThan(100);
  await page.locator(".gallery__tile").first().dblclick();
  await expect(bigPicture(page)).toHaveAttribute("src", /\/lib-0\.png/);
  await expect(positionText(page)).toHaveText("1 / 1500");
  await expect(page.locator(".gallery__scroll")).toHaveCount(0);
  await expect(page.locator(".library-info")).toContainText("라이브러리 결과 0");
  await page.locator("#library-viewer").focus();
  const drawn = await page.locator(".library-strip__thumb").count();
  expect(drawn, "only the thumbnails near the view are drawn").toBeLessThan(30);
  await expect.poll(() => fixture.thumbnails.length).toBeGreaterThan(5);
  expect(fixture.thumbnails.length - inGrid, "the strip fetches none of the thousand-odd items out of view").toBeLessThan(40);
  expect(fixture.thumbnails.length, "and the two together stay a window of the list").toBeLessThan(100);
  await page.screenshot({ path: testInfo.outputPath("library-viewer-desktop.png") });
  await page.keyboard.press("ArrowRight");
  await expect(positionText(page)).toHaveText("2 / 1500");
  await expect(bigPicture(page)).toHaveAttribute("src", /\/lib-1\.png/);
  await page.keyboard.press("End");
  await expect(positionText(page)).toHaveText("1500 / 1500");
  await expect(page.locator(".library-strip__thumb.is-current")).toBeInViewport();
  expect(await page.locator(".library-strip__thumb").count(), "still only a window of the strip after the jump to the end").toBeLessThan(30);
  await page.keyboard.press("Home");
  await expect(positionText(page)).toHaveText("1 / 1500");
  await page.locator(".library-strip__scroll").hover();
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.locator(".library-strip__scroll").evaluate(node => node.scrollLeft)).toBeGreaterThan(100);
  await page.locator(".library-strip__thumb").nth(8).click();
  await expect(positionText(page)).not.toHaveText("1 / 1500");
  await expect(page.locator(".library-strip__thumb.is-current")).toBeFocused();
  const before = await positionText(page).innerText();
  await page.keyboard.press("ArrowRight");
  await expect(positionText(page)).not.toHaveText(before);
  await expect(page.locator(".library-strip__thumb.is-current"), "the focus follows the key onto the next thumbnail").toBeFocused();
  expect(fixture.generations).toEqual([]);
});

test("library grid is where the library opens: a double click on a tile brings the viewer up, and the view is not remembered", async ({ page }) => {
  const fixture = await serveLibraryResults(page, 12);
  await page.goto("/#library");
  await expect(page.locator(".gallery__tile").first()).toBeVisible();
  await expect(page.locator(".library-viewer")).toHaveCount(0);
  await page.locator(".gallery__tile").nth(2).dblclick();
  await expect(page.locator(".library-viewer")).toBeVisible();
  await page.reload();
  await expect(page.locator(".gallery__tile").first(), "a reload opens on the grid, not on the view that was left").toBeVisible();
  await expect(page.locator(".library-viewer")).toHaveCount(0);
  await page.locator(".gallery__tile").nth(2).dblclick();
  await expect(page.locator(".library-viewer")).toBeVisible();
  await expect(positionText(page)).toHaveText("3 / 12");
  await expect(bigPicture(page)).toHaveAttribute("src", /\/lib-2\.png/);
  await page.route("**/api/history/lib-2.png?to=app", route => route.fulfill({ json: { ok: true } }));
  await page.locator(".library-info").getByRole("button", { name: "더보기", exact: true }).click();
  await page.getByRole("menuitem", { name: "휴지통", exact: true }).click();
  await expect(positionText(page), "a deleted item gives way to the one now at its place").toHaveText("3 / 11");
  await expect(bigPicture(page)).toHaveAttribute("src", /\/lib-3\.png/);
  await page.getByRole("button", { name: "정보", exact: true }).click();
  await expect(page.locator(".library-info")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "보관함", exact: true }), "the shelf tab is retired").toHaveCount(0);
  expect(fixture.generations).toEqual([]);
});

test("the details show the pixels the file really has, and the requested size only when it differs", async ({ page }, testInfo) => {
  await serveLibraryResults(page, 2, { pixels: (i) => (i === 0 ? { width: 1254, height: 1254 } : { width: 1024, height: 1024 }) });
  await page.goto("/#library");
  const facts = page.locator(".library-info__facts");
  await expect(facts, "a file of another size than asked for names both").toContainText("1254×1254 · 요청 1024×1024");
  await page.screenshot({ path: testInfo.outputPath("library-info-dims-mismatch.png") });
  await page.locator(".gallery__tile").nth(1).click();
  await expect(facts, "a file of the requested size says it once").toContainText("1024×1024");
  await expect(facts).not.toContainText("요청 1024×1024");
});

for (const height of [812, 667]) {
  test(`library viewer keeps a big picture over a shorter strip on a ${height}px phone, without sideways scroll`, async ({ page }, testInfo) => {
    const fixture = await serveLibraryResults(page, 30);
    await page.setViewportSize({ width: 375, height });
    await page.goto("/#library");
    // A tap opens a thumbnail on a phone: the viewer is one tap from the grid.
    await page.locator(".gallery__tile").first().click();
    await expect(bigPicture(page)).toHaveAttribute("src", /\/lib-0\.png/);
    await page.screenshot({ path: testInfo.outputPath(`library-results-phone-${height}.png`) });
    const viewer = (await page.locator(".library-viewer").boundingBox())!;
    const strip = (await page.locator(".library-strip").boundingBox())!;
    const banner = await page.locator(".offline-preview-banner").boundingBox();
    expect(viewer.y + viewer.height).toBeLessThanOrEqual(strip.y + 1);
    expect(banner, "the offline preview's notice is on screen in this server").not.toBeNull();
    expect(strip.y + strip.height, "the notice does not cover the strip of thumbnails").toBeLessThanOrEqual(banner!.y + 1);
    expect(strip.height).toBeLessThan(110);
    expect(viewer.height, "the picture's room").toBeGreaterThan(height === 812 ? 300 : 240);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    // What was folded for the picture opens again from the header, and folds again.
    await page.getByRole("button", { name: "탐색", exact: true }).click();
    await expect(page.locator(".library__nav-body")).toBeVisible();
    await page.getByRole("button", { name: "탐색", exact: true }).click();
    await expect(page.locator(".library__nav-body")).toBeHidden();
    await page.getByRole("button", { name: "그리드", exact: true }).click();
    await page.locator(".gallery__tile").first().click();
    await page.getByRole("button", { name: "다음 항목", exact: true }).click();
    await expect(positionText(page)).toHaveText("2 / 30");
    expect(fixture.generations).toEqual([]);
  });
}

test("library gives the picture the room: both panels start open from 1280px, below that the details start folded and one panel holds the room", async ({ page }) => {
  await serveLibraryResults(page, 12);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/#library");
  await expect(page.locator(".library-info"), "a 1280px laptop opens the details beside the grid").toBeVisible();
  await showViewer(page);
  await expect(bigPicture(page)).toHaveAttribute("src", /\/lib-0\.png/);
  await expect(page.locator(".library-info"), "and keeps them with the picture").toBeVisible();
  await expect(page.locator("#library-nav"), "and the navigation beside them").toBeVisible();
  const laptop = (await page.locator(".library-viewer").boundingBox())!;
  expect(laptop.width, "with both panels open the picture's stage still keeps 600px on a 1280px laptop").toBeGreaterThan(600);
  await page.getByRole("button", { name: "정보", exact: true }).click();
  await expect(page.locator(".library-info")).toHaveCount(0);
  await page.setViewportSize({ width: 1279, height: 720 });
  await page.reload();
  await showViewer(page);
  await expect(bigPicture(page)).toHaveAttribute("src", /\/lib-0\.png/);
  await expect(page.locator(".library-info"), "one pixel under 1280 starts the details folded").toHaveCount(0);
  const folded = (await page.locator(".library-viewer").boundingBox())!;
  expect(folded.width, "the picture takes the room the details leave").toBeGreaterThan(laptop.width);
  await page.getByRole("button", { name: "정보", exact: true }).click();
  await expect(page.locator(".library-info")).toBeVisible();
  await expect(page.locator("#library-nav"), "below 1280px the details fold the navigation").toBeHidden();
  const stage = (await page.locator(".library-viewer").boundingBox())!;
  expect(stage.width, "and the stage keeps the room the folded navigation leaves").toBeGreaterThan(560);
  await page.getByRole("button", { name: "탐색", exact: true }).click();
  await expect(page.locator(".library-info")).toHaveCount(0);
  await expect(page.locator("#library-nav")).toBeVisible();
  await page.setViewportSize({ width: 1700, height: 900 });
  await page.reload();
  await expect(page.locator(".library-info")).toBeVisible();
  await expect(page.locator("#library-nav")).toBeVisible();
});

test("library opened from the rail shows the grid; the picture a thumbnail opens takes the keyboard, and the view switches keep their focus", async ({ page }) => {
  const fixture = await serveLibraryResults(page, 12);
  await page.goto("/#home");
  const rail = page.locator(".nav-rail").getByRole("button", { name: "라이브러리", exact: true });
  await rail.click();
  await expect(page.locator(".gallery__tile").first()).toBeVisible();
  await expect(page.locator(".library-viewer")).toHaveCount(0);
  await page.locator(".gallery__tile").first().focus();
  await page.keyboard.press("Enter");
  await expect(positionText(page)).toHaveText("1 / 12");
  await expect(page.locator("#library-viewer"), "the picture has the keyboard once a thumbnail has opened it").toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(positionText(page)).toHaveText("2 / 12");
  const grid = page.getByRole("button", { name: "그리드", exact: true });
  await grid.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".gallery__tile").first()).toBeVisible();
  await expect(grid, "the switch that was pressed is the same element afterwards").toBeFocused();
  const viewerSwitch = page.getByRole("button", { name: "뷰어", exact: true });
  await viewerSwitch.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".library-viewer")).toBeVisible();
  await expect(viewerSwitch).toBeFocused();
  await page.getByRole("button", { name: "그리드", exact: true }).click();
  await page.locator(".gallery__tile").nth(4).dblclick();
  await expect(positionText(page)).toHaveText("5 / 12");
  await expect(page.locator("#library-viewer"), "a grid tile hands the keyboard to the picture it brought up").toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(positionText(page)).toHaveText("4 / 12");
  expect(fixture.generations).toEqual([]);
});

test("library opens on the newest result, follows a result picked in the studio, and keeps its own place otherwise", async ({ page }) => {
  await serveLibraryResults(page, 40);
  // The studio restores this result at launch; that is not a pick (the create screen does not even draw it), so the library still opens on the newest one.
  await page.addInitScript(() => localStorage.setItem("imggen2.selectedFilename", "lib-5.png"));
  await page.goto("/#create");
  await expect(page.locator(".history-thumb img").first()).toBeVisible();
  await expect(page.locator(".canvas img")).toHaveCount(0);
  const toLibrary = async () => {
    await page.locator(".nav-rail").getByRole("button", { name: "라이브러리", exact: true }).click();
    await expect(page.locator(".gallery__tile").first()).toBeVisible();
    await showViewer(page);
  };
  await toLibrary();
  await expect(positionText(page), "the restored studio result does not pull the library off the newest").toHaveText("1 / 40");
  await expect(bigPicture(page)).toHaveAttribute("src", /\/lib-0\.png/);
  await page.keyboard.press("End");
  await expect(positionText(page)).toHaveText("40 / 40");
  await page.getByRole("button", { name: "홈", exact: true }).click();
  await toLibrary();
  await expect(positionText(page), "the studio still shows the same result, so the library stays where it was").toHaveText("40 / 40");
  await page.getByRole("button", { name: "만들기", exact: true }).click();
  await page.locator('.history-thumb img[src*="thumb-lib-3.png"]').click();
  await expect(page.locator(".canvas img").first()).toHaveAttribute("src", /lib-3\.png/);
  await toLibrary();
  await expect(positionText(page), "a result picked in the studio since the last visit is the one the library opens on").toHaveText("4 / 40");
  await expect(bigPicture(page)).toHaveAttribute("src", /\/lib-3\.png/);
});

test("deleting from a by-session list takes the result out of the picture and the strip", async ({ page }) => {
  const fixture = await serveLibraryResults(page, 12, { sessionSize: 8 });
  await page.goto("/#library");
  await page.locator(".gallery__group-toggle select").selectOption("session");
  await showViewer(page);
  await expect(positionText(page)).toHaveText("1 / 12");
  await page.keyboard.press("ArrowRight");
  await expect(bigPicture(page)).toHaveAttribute("src", /\/lib-1\.png/);
  await page.route("**/api/history/lib-1.png?to=app", route => route.fulfill({ json: { ok: true } }));
  await page.locator(".library-info").getByRole("button", { name: "더보기", exact: true }).click();
  await page.getByRole("menuitem", { name: "휴지통", exact: true }).click();
  await expect(positionText(page), "the session list gives the deleted result up").toHaveText("2 / 11");
  await expect(bigPicture(page)).toHaveAttribute("src", /\/lib-2\.png/);
  await expect(page.locator('.library-strip__thumb[aria-label*="lib-1"]')).toHaveCount(0);
  expect(fixture.generations).toEqual([]);
});

/** Serves the library with one clip and starts a video extension on it from the details panel; returns the cancel requests seen. */
async function startExtensionInLibrary(page: Page) {
  const fixture = await serveLibraryResults(page, 6, { videos: [0] });
  const cancels: string[] = [];
  await page.route("**/api/video/extend", route => {
    const { requestId, sourceVideoId } = route.request().postDataJSON() as { requestId: string; sourceVideoId: string };
    return route.fulfill({ status: 202, json: { requestId, sourceVideoId, workflow: "last-frame-i2v" } });
  });
  await page.route("**/api/inflight/*", route => {
    if (route.request().method() !== "DELETE") return route.fallback();
    cancels.push(route.request().url());
    return route.fulfill({ json: { requestId: "x", active: false, aborted: true } });
  });
  await page.setViewportSize({ width: 1700, height: 900 });
  await page.goto("/#library");
  await expect(page.locator(".library-info")).toBeVisible();
  await page.locator(".library-info").getByRole("button", { name: "더보기", exact: true }).click();
  await page.getByRole("menuitem", { name: "비디오 이어가기", exact: true }).click();
  await expect(page.locator(".result-actions__pending")).toBeVisible();
  return { fixture, cancels };
}

test("a running video extension survives folding the details, the grid and the other tab, and ends when the library is left", async ({ page }) => {
  const { fixture, cancels } = await startExtensionInLibrary(page);
  const pending = page.locator(".result-actions__pending");
  await page.getByRole("button", { name: "정보", exact: true }).click();
  await expect(page.locator(".library-info")).toHaveCount(0);
  await page.getByRole("button", { name: "그리드", exact: true }).click();
  await page.getByRole("tab", { name: "휴지통", exact: true }).click();
  await page.getByRole("tab", { name: "생성 결과", exact: true }).click();
  await showViewer(page);
  await page.getByRole("button", { name: "정보", exact: true }).click();
  await expect(pending, "the request is still running when the panel is back").toBeVisible();
  expect(cancels, "folding and switching inside the library cancels nothing").toEqual([]);
  await page.getByRole("button", { name: "홈", exact: true }).click();
  await expect.poll(() => cancels.length, "leaving the library ends the view's request, as it always did").toBe(1);
  expect(fixture.generations).toEqual([]);
});

test("a running video extension also ends when the library is left with the details folded or the grid up", async ({ page }) => {
  const { fixture, cancels } = await startExtensionInLibrary(page);
  await page.getByRole("button", { name: "정보", exact: true }).click();
  await expect(page.locator(".library-info")).toHaveCount(0);
  await page.getByRole("button", { name: "그리드", exact: true }).click();
  await expect(page.locator(".gallery__tile").first()).toBeVisible();
  expect(cancels, "nothing ends while the library is still up").toEqual([]);
  await page.getByRole("button", { name: "홈", exact: true }).click();
  await expect.poll(() => cancels.length, "no result actions are mounted on the way out, and the request still ends").toBe(1);
  expect(fixture.generations).toEqual([]);
});
