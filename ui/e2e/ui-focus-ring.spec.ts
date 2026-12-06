import { test, expect, type Page } from "@playwright/test";

// The keyboard focus ring is one global rule (index.css, :focus-visible). It moved into the `app-base` layer when astryx was
// connected, so it must still beat the browser and Tailwind preflight defaults and still show on every element a keyboard
// user reaches. The ring itself (2px, offset 2px, --focus-ring-strong) is unchanged in this phase; its colour changes later.

test.beforeEach(async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
});

/** A plain, class-less button first in the document: only global rules can style its focus. Focused after a real Tab press so
 *  the browser treats the focus as keyboard focus. */
async function focusProbe(page: Page) {
  await page.evaluate(() => {
    const probe = document.createElement("button");
    probe.id = "ring-probe";
    probe.textContent = "probe";
    document.body.prepend(probe);
  });
  await page.keyboard.press("Tab");
  await page.evaluate(() => (document.getElementById("ring-probe") as HTMLButtonElement).focus());
  return page.evaluate(async () => {
    const probe = document.getElementById("ring-probe") as HTMLElement;
    await Promise.all(probe.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const css = getComputedStyle(probe);
    const token = getComputedStyle(document.documentElement).getPropertyValue("--focus-ring-strong").replace(/\s+/g, "");
    return {
      active: document.activeElement === probe,
      focusVisible: probe.matches(":focus-visible"),
      style: css.outlineStyle,
      width: css.outlineWidth,
      offset: css.outlineOffset,
      color: css.outlineColor.replace(/\s+/g, ""),
      token,
      radius: css.borderTopLeftRadius,
      astryxLoaded: document.documentElement.getAttribute("data-astryx-theme"),
    };
  });
}

for (const [width, height] of [[1280, 800], [375, 812]] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`the global ring still wins on a plain element at ${width}px in ${theme}, with astryx loaded`, async ({ page }) => {
      await page.addInitScript((mode) => localStorage.setItem("imggen2.themeMode", mode), theme);
      await page.setViewportSize({ width, height });
      await page.goto("/#home");
      await expect(page.locator(".home-workspace").first()).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-astryx-theme"))).toBe("imggen2");
      const ring = await focusProbe(page);
      expect(ring.astryxLoaded).toBe("imggen2");
      expect(ring.active).toBe(true);
      expect(ring.focusVisible).toBe(true);
      expect(ring.style).toBe("solid");
      expect(ring.width).toBe("2px");
      expect(ring.offset).toBe("2px");
      expect(ring.token).not.toBe("");
      // The token may be a var() chain; the computed outline colour is its resolved value.
      expect(ring.color).not.toBe("rgba(0,0,0,0)");
      expect(ring.radius).toBe("4px");
    });
  }
}

test("Tab reaches ten elements on home and each one shows a focus indicator", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#home");
  await expect(page.locator(".home-workspace").first()).toBeVisible();
  const hidden: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    await page.keyboard.press("Tab");
    const state = await page.evaluate(async () => {
      const el = document.activeElement as HTMLElement;
      if (!el || el === document.body) return null;
      await Promise.all(el.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const css = getComputedStyle(el);
      const outline = css.outlineStyle !== "none" && parseFloat(css.outlineWidth) > 0;
      return { label: `${el.tagName.toLowerCase()}.${el.className}`, visible: outline || css.boxShadow !== "none" };
    });
    if (state && !state.visible) hidden.push(state.label);
  }
  expect(hidden).toEqual([]);
});

test("forced colors keep a solid outline on the focused element", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#home");
  await expect(page.locator(".home-workspace").first()).toBeVisible();
  const ring = await focusProbe(page);
  expect(ring.active).toBe(true);
  expect(ring.style).toBe("solid");
  expect(ring.width).toBe("2px");
});
