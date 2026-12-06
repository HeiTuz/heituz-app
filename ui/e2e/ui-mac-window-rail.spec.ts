import { expect, test, type Page } from "@playwright/test";
import { fixture as openAgent, TALK } from "./_agentFixture";
import { afterLayout, asMacWindow, headWithAndWithoutMacClass, measureClearance } from "./_macWindow";
import { serveNodeScreen } from "./_studioNodeHarness";
import { serveLibraryResults } from "./libraryFixture";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts } from "./fixtures/flow";

/**
 * The collapsed rail is 48px in the macOS window as it is in the browser. The traffic lights and the strip's toggle then reach past the rail into the
 * top-left corner of the screen, and every screen's head has to start clear of that corner (ui-shell.css: --chrome-head-inset, --chrome-head-drop).
 * The browser has no macOS window, so the macOS mode is switched on the way the app switches it on (the desktop bridge's platform, _macWindow.ts) and
 * everything is judged on computed rectangles: nothing drawn or pressed may sit under the lights or under a strip button, nothing pressed may sit under
 * the strip's drag region (a drag region swallows the press), and the rail's first item starts under the strip's row. Offline preview only.
 */
test.use({ reducedMotion: "reduce" });

// 1280x800 is last: the layout of a screen that measures itself (the library) has settled at it by the time the rail-open parity is read.
const SIZES = [{ width: 1440, height: 900 }, { width: 960, height: 600 }, { width: 1280, height: 800 }];
const WINDOW = SIZES[2];
const RAIL_STRIP = 48;
const RAIL_OPEN = 232;

interface Screen { name: string; open: (page: Page) => Promise<void>; }

const plain = (hash: string, ready: string): Screen["open"] => async (page) => {
  await page.goto(`/#${hash}`);
  await expect(page.locator(ready).first()).toBeVisible();
};

const SCREENS: Screen[] = [
  { name: "home", open: plain("home", ".home-workspace") },
  { name: "create", open: plain("create", ".create-workspace") },
  { name: "styles", open: plain("styles", ".styles-studio") },
  { name: "asset generation", open: plain("asset-gen", ".assetgen-form") },
  { name: "settings", open: plain("settings", ".settings-workspace") },
  {
    name: "workflow",
    open: async (page) => {
      await serveNodeScreen(page, [{ id: "head", title: "head", updatedAt: 1, nodes: [{ id: "n1", x: 300, y: 200, data: { prompt: "a node", status: "empty" } }] }]);
      await page.goto("/#node");
      await expect(page.locator(".node-canvas .react-flow__node").first()).toBeVisible();
    },
  },
  {
    name: "agent",
    open: async (page) => { await openAgent(page, "ready", TALK); },
  },
  {
    name: "library",
    open: async (page) => {
      await serveLibraryResults(page, 6);
      await page.goto("/#library");
      await expect(page.locator(".library")).toBeVisible();
    },
  },
  {
    name: "edit: picking a photo",
    open: async (page) => {
      await serveLibraryResults(page, 6);
      await page.goto("/#photo-edit");
      await expect(page.locator(".photo-edit-picker")).toBeVisible();
    },
  },
  {
    name: "edit: the editor",
    open: async (page) => {
      await serveLibraryResults(page, 6);
      await page.goto("/#photo-edit");
      await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
      await expect(page.locator('[data-photo-edit-step="editor"]')).toBeVisible();
    },
  },
];

async function prepare(page: Page, mac: boolean, withUpdate = false, platform: "darwin" | "win32" = "darwin"): Promise<void> {
  if (mac) await asMacWindow(page, { withUpdate, platform });
  // The agent fixture isolates the network and seeds the preferences itself; every other screen starts from the flow page.
  await prepareFlowPage(page);
  await serveCreditPlan(page, "signedOut");
  await serveImageAccounts(page, "chatgpt");
}

const rail = (page: Page) => page.locator(".nav-rail:not(.nav-rail--mobile)");

async function expectClear(page: Page, railWidth: number, label = "", lights = true): Promise<void> {
  await afterLayout(page);
  await expect(rail(page)).toHaveCount(1);
  await expect(rail(page)).toHaveCSS("width", `${railWidth}px`);
  const seen = await measureClearance(page, lights);
  expect(seen.railCount).toBe(1);
  expect(seen.railWidth).toBe(railWidth);
  expect(seen.violations, label).toEqual([]);
  expect(seen.railFirstTop, `${label}: the rail's first item starts under the strip's row`).toBeGreaterThanOrEqual(seen.rowBottom);
  // The strip is still the window's drag handle over the lights and the toggle, and it reaches the corner.
  expect(seen.stripLeft).toBeLessThanOrEqual(0.5);
  expect(seen.stripRight).toBeGreaterThanOrEqual(seen.buttonsRight);
  // The strip lays its buttons out 2px apart whatever width the screen gives it (create reserves the strip's width for the drag region).
  expect(seen.buttonGaps, `${label}: the strip's buttons are 2px apart`).toEqual(seen.buttonGaps.map(() => 2));
}

/** What the strip is in each window: the update button widens it past the rail, the lights widen it more. */
const WINDOWS = [
  { name: "macOS", platform: "darwin", update: false },
  { name: "macOS with the update button", platform: "darwin", update: true },
  { name: "Windows with the update button", platform: "win32", update: true },
] as const;
const ZOOMS = [1, 0.8];
const setZoom = (page: Page, zoom: number) => page.evaluate((value) => document.documentElement.style.setProperty("--chrome-zoom", String(value)), zoom);

for (const screen of SCREENS) {
  test(`${screen.name}: in the macOS window the rail is 48px and the head clears the lights and the toggle, closed and open`, async ({ page }) => {
    await prepare(page, true);
    await screen.open(page);
    await expect(page.locator(".app")).toHaveClass(/app--macos/);
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await expectClear(page, RAIL_STRIP, `closed ${size.width}x${size.height}`);
    }
    // The window's page zoom scales the page and not the lights: the row and the inset divide by --chrome-zoom (syncDesktopChromeZoom), so the
    // lights' rectangle is judged in the page's own pixels at each zoom.
    for (const zoom of [0.8, 1.25]) {
      await setZoom(page, zoom);
      await expectClear(page, RAIL_STRIP, `closed, zoom ${zoom}`);
    }
    await setZoom(page, 1);
    await page.getByRole("button", { name: "사이드바 펼치기" }).click();
    await expect(page.locator(".app")).toHaveClass(/app--rail-open/);
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await expectClear(page, RAIL_OPEN, `open ${size.width}x${size.height}`);
    }
    // With the rail open the strip is inside the rail: the macOS window lays the head out as the browser does (the same page with the macOS class off).
    const heads = await headWithAndWithoutMacClass(page);
    expect(heads.inWindow).toEqual(heads.inBrowser);
  });
}

for (const screen of SCREENS) {
  test(`${screen.name}: with the update button in the strip the head still clears the strip`, async ({ page }) => {
    await prepare(page, true, true);
    await page.setViewportSize(WINDOW);
    await screen.open(page);
    await expect(page.locator(".sidebar-top button")).toHaveCount(2);
    await expectClear(page, RAIL_STRIP);
  });
}

for (const shell of WINDOWS.filter((one) => one.update)) {
  test(`${shell.name}: a screen's head moves only as far as the strip reaches (the update button alone does not push a page down)`, async ({ page }) => {
    await prepare(page, true, shell.update, shell.platform);
    await page.setViewportSize(WINDOW);
    await plain("home", ".home-workspace")(page);
    await expect(page.locator(".sidebar-top button")).toHaveCount(2);
    // Only the traffic lights ask a page that starts under the strip's row to start lower (--chrome-head-drop); the update button's 22px is cleared by the page's own padding.
    const lights = shell.platform === "darwin";
    const top = await page.locator(".home-workspace").evaluate((element) => parseFloat(getComputedStyle(element).paddingTop));
    if (lights) expect(top).toBeGreaterThan(24);
    else expect(top).toBe(24);
    await expectClear(page, RAIL_STRIP, shell.name, lights);
  });
}

// States of a screen the first-state tests above do not reach: the canvas tool of the create screen and the workflow's opened sidebar panel start
// past the rail and have their own head, so each reads the same tokens. Judged in every window, with and without the update button, at two zooms.
for (const shell of WINDOWS) {
  test(`${shell.name}: the canvas tool's head clears the strip`, async ({ page }) => {
    await prepare(page, true, shell.update, shell.platform);
    await page.setViewportSize(WINDOW);
    await serveLibraryResults(page, 3);
    await page.goto("/#create");
    await page.getByRole("button", { name: "최근 결과 열기: 라이브러리 결과 0", exact: true }).click();
    await page.locator(".result-preview-frame .result-img").dblclick();
    await expect(page.locator(".canvas--mode-open")).toBeVisible();
    await expect(page.locator(".canvas-mode-topbar__head .tool-header__title")).toBeVisible();
    for (const zoom of ZOOMS) {
      await setZoom(page, zoom);
      await expectClear(page, RAIL_STRIP, `canvas tool, zoom ${zoom}`, shell.platform === "darwin");
    }
  });

  test(`${shell.name}: the workflow's opened sidebar panel clears the strip, whichever tab is open`, async ({ page }) => {
    await prepare(page, true, shell.update, shell.platform);
    await page.setViewportSize(WINDOW);
    await SCREENS[5].open(page);
    const tabs = page.locator(".node-studio-sidebar__tab:not(:disabled)");
    const count = await tabs.count();
    expect(count).toBeGreaterThan(1);
    for (let index = 0; index < count; index += 1) {
      await tabs.nth(index).click();
      await expect(page.locator(".node-studio-sidebar__panel")).toBeVisible();
      for (const zoom of ZOOMS) {
        await setZoom(page, zoom);
        await expectClear(page, RAIL_STRIP, `sidebar tab ${index}, zoom ${zoom}`, shell.platform === "darwin");
      }
    }
  });
}

test("macOS: home and photo picker content clears the toggle and drag region after scrolling", async ({ page }) => {
  await prepare(page, true);
  await page.setViewportSize(WINDOW);
  await serveLibraryResults(page, 24);
  for (const [hash, selector] of [["home", ".home-workspace"], ["photo-edit", ".photo-edit-picker"]] as const) {
    await plain(hash, selector)(page);
    await expect(page.locator(`${selector} .home-recent-card`).first()).toBeVisible();
    const scroller = page.locator(selector);
    // Move a real heading through the floating row, then move later content through it.
    for (const heading of [".page-header__title", "h2"]) {
      const scrollTop = await scroller.evaluate((element, target) => {
        const title = element.querySelector(target);
        if (!title) throw new Error(`Missing scroll target: ${target}`);
        element.scrollTop += title.getBoundingClientRect().top - element.getBoundingClientRect().top - 16;
        return element.scrollTop;
      }, heading);
      expect(scrollTop, `${hash}: ${heading} really scrolls`).toBeGreaterThan(0);
      await afterLayout(page);
      const seen = await measureClearance(page);
      expect(seen.violations, `${hash}: ${heading} after scrolling`).toEqual([]);
    }
    await scroller.evaluate((element) => { element.scrollTop = 0; });
  }
});
