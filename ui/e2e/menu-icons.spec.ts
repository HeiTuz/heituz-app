import { test, expect, type Locator, type Page } from "@playwright/test";
import { serveLibraryAssets, serveLibraryResults, shot, showViewer } from "./libraryFixture";

async function targets(controls: Locator, min: number): Promise<void> {
  const boxes = await controls.evaluateAll(elements => elements.filter(element => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }).map(element => {
    const rect = element.getBoundingClientRect();
    return { width: rect.width, height: rect.height, name: element.getAttribute("aria-label") || element.textContent?.trim() || element.getAttribute("title") };
  }));
  expect(boxes.length).toBeGreaterThan(0);
  for (const box of boxes) {
    expect(box.name).toBeTruthy();
    expect(box.width).toBeGreaterThanOrEqual(min);
    expect(box.height).toBeGreaterThanOrEqual(min);
  }
}

async function outlines(icons: Locator): Promise<void> {
  expect(await icons.count()).toBeGreaterThan(0);
  for (const icon of await icons.all()) {
    await expect(icon).toHaveAttribute("viewBox", "0 0 24 24");
    await expect(icon).toHaveAttribute("aria-hidden", "true");
    const style = await icon.evaluate(element => {
      const css = getComputedStyle(element), rect = element.getBoundingClientRect();
      return { stroke: css.strokeWidth, width: rect.width, height: rect.height };
    });
    expect(style.stroke).toBe("1.8px");
    expect(style.width).toBe(18);
    expect(style.height).toBe(18);
  }
}

/** The result row's "more" menu (the kit's: a popover of menu items on a desktop, a sheet of buttons on a phone). */
async function moreMenu(page: Page): Promise<void> {
  await page.locator(".result-actions").getByRole("button", { name: "더보기", exact: true }).click();
  await expect(page.getByRole("menu").or(page.getByRole("group", { name: "더보기", exact: true }))).toBeVisible();
}

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  await serveLibraryResults(page, 6, { videos: [5] });
});

for (const width of [1440, 375]) {
  const minimum = width <= 680 ? 44 : 24;
  test(`menu navigation and settings outlines at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await page.goto("/#home");
    await expect(page.locator(".home-workspace")).toBeVisible();
    const nav = page.locator(".nav-rail");
    await targets(nav.getByRole("button"), minimum);
    await outlines(nav.locator("button > svg"));
    await shot(page, `icons-after-${width}-home.png`);
    if (width <= 680) {
      const more = page.locator('.nav-rail--mobile button[aria-haspopup="dialog"]');
      await more.click();
      await expect(page.locator(".nav-more-sheet")).toBeVisible();
      await targets(page.locator(".nav-more-sheet button"), minimum);
      await outlines(page.locator(".nav-more-sheet button > svg"));
      await shot(page, `icons-after-${width}-more.png`);
      await page.keyboard.press("Escape");
      await expect(more).toBeFocused();
    }
    await page.goto("/#settings");
    await expect(page.locator(".settings-close")).toBeVisible();
    await targets(page.locator(".settings-tabbar [data-tab-value], .settings-close"), minimum);
    await outlines(page.locator(".settings-close > svg"));
    await page.locator(".settings-close").focus();
    expect(await page.locator(".settings-close").evaluate(element => getComputedStyle(element).outlineStyle)).not.toBe("none");
    await shot(page, `icons-after-${width}-settings.png`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test(`result and shelf action icons at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await serveLibraryAssets(page, 4);
    await page.goto("/#library");
    await expect(page.locator(".gallery__tile").first()).toBeVisible();
    if (width > 680) {
      await page.locator(".gallery__tile-wrap").first().hover();
      const tile = page.locator(".gallery__tile-wrap").first();
      await targets(tile.locator(".gallery__delete, .gallery__chain-btn, .favorite-star"), minimum);
      await outlines(tile.locator(".gallery__delete > svg, .gallery__chain-btn > svg, .favorite-star > svg"));
      await expect(tile.locator(".gallery__delete")).toHaveAccessibleName(/.+/);
      await shot(page, `icons-after-${width}-gallery.png`);
    } else {
      await showViewer(page);
      await targets(page.locator(".library-viewer__step, .favorite-star:visible"), minimum);
      await outlines(page.locator(".library-viewer__step > svg"));
      await page.locator(".library-controls__button").filter({ hasText: "정보" }).click();
      await expect(page.locator(".library-info")).toBeVisible();
      await targets(page.locator(".library-info__close"), minimum);
    }
    await moreMenu(page);
    await targets(page.getByRole("menuitem").or(page.getByRole("group", { name: "더보기", exact: true }).getByRole("button")), minimum);
    await shot(page, `icons-after-${width}-result-menu.png`);
    await page.keyboard.press("Escape");
    if (width <= 680) await page.locator(".library-info__close").click();
    await page.getByRole("tab", { name: "보관함", exact: true }).click();
    await expect(page.locator(".assets-tile").first()).toBeVisible();
    if (width > 680) {
      await page.locator(".assets-tile").first().hover();
      await targets(page.locator(".assets-tile").first().locator(".assets-tile__delete, .favorite-star"), minimum);
      await outlines(page.locator(".assets-tile").first().locator(".assets-tile__delete > svg, .favorite-star > svg"));
      await shot(page, `icons-after-${width}-assets.png`);
    } else {
      await expect(page.locator(".assets-tile__delete").first()).toBeHidden();
    }
  });

  test(`workflow context and session icons at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await page.goto("/#node");
    const pane = page.locator(".react-flow__pane");
    await expect(pane).toBeVisible();
    await pane.dispatchEvent("contextmenu", { clientX: width - 25, clientY: 150, button: 2, bubbles: true });
    const menu = page.locator('.node-canvas-menu[role="menu"]');
    await expect(menu).toBeVisible();
    await targets(menu.getByRole("menuitem"), minimum);
    await shot(page, `icons-after-${width}-context.png`);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await page.locator('.node-studio-sidebar__tab[aria-label="워크플로"]').click();
    await page.locator(".session-current").click();
    await expect(page.locator(".session-list")).toBeVisible();
    await targets(page.locator(".session-btn, .session-del, .session-item"), minimum);
    await outlines(page.locator(".session-btn > svg, .session-del > svg"));
    await shot(page, `icons-after-${width}-session.png`);
  });

  test(`canvas tool and export menus at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await page.goto("/#home");
    // The phone's quick-action overlay covers the middle of a recent thumbnail.
    // Open it by keyboard; this case checks the canvas menus, not thumbnail hit testing.
    await page.locator(".home-recent-card__open").first().focus();
    await page.locator(".home-recent-card__open").first().press("Enter");
    await moreMenu(page);
    await page.getByRole("menuitem", { name: "영역 편집", exact: true }).or(page.getByRole("group", { name: "더보기", exact: true }).getByRole("button", { name: "영역 편집", exact: true })).click();
    await expect(page.locator(".canvas-toolbar")).toBeVisible();
    await page.locator(".canvas-tool-picker__trigger").click();
    await targets(page.getByRole("menuitem"), minimum);
    await shot(page, `icons-after-${width}-tools.png`);
    await page.keyboard.press("Escape");
    await page.locator(".canvas-export-menu button").click();
    await targets(page.getByRole("menuitem"), minimum);
    await shot(page, `icons-after-${width}-export.png`);
  });
}

test("680px mouse viewport keeps navigation and favorites touch-sized", async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 900 });
  await page.goto("/#library");
  await expect(page.locator(".gallery__tile").first()).toBeVisible();
  await showViewer(page);
  await targets(page.locator(".nav-rail button, .favorite-star:visible, .library-viewer__step"), 44);
});
