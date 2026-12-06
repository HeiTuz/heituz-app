import { test, expect, type Page, type Route } from "@playwright/test";
import "./styles-candidates.spec";
import { installStylesAssets } from "./styles-assets";
import { E2E_ORIGIN } from "./_origin";

const ORIGIN = E2E_ORIGIN;
const PRESETS = [3, 2, 1].map((n) => ({
  id: `2026-10-2${n}-lunch`,
  title: n === 2 ? `Studio ${n}` : `Beach ${n}`,
  family: n === 2 ? "studio portrait" : "coastal vacation portrait",
  date: `2026-10-2${n}`,
  slot: "lunch",
  publishedAt: `2026-10-2${n}T03:00:00.000Z`,
  cover: `/api/presets/feed/thumb/${String(n).repeat(8)}.webp`,
  images: [`/api/presets/feed/thumb/${String(n).repeat(8)}.webp`],
  prompt: n === 2 ? `studio portrait number ${n}, soft backlight` : `golden hour beach portrait number ${n}, soft backlight`,
  aspect: n === 1 ? "1:1" : "4:5",
  modelLabel: "GPT Image",
  source: { kind: "threads" },
}));

const cover = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="200"><rect width="100%" height="100%" fill="#d9a066"/><circle cx="80" cy="90" r="40" fill="#fff"/></svg>`);
const photo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEklEQVR4nGP8z8DAwMDAxMDAAAAeBAEB9Qn3NAAAAABJRU5ErkJggg==", "base64");

async function feed(route: Route) {
  const family = new URL(route.request().url()).searchParams.get("family");
  const presets = PRESETS.filter((preset) => !family || preset.family === family);
  const families = [...new Set(PRESETS.map((preset) => preset.family))].map((name) => ({
    family: name,
    count: PRESETS.filter((preset) => preset.family === name).length,
  }));
  await route.fulfill({ json: {
    ok: true,
    status: "ready",
    feedVersion: "0123456789abcdef",
    generatedAt: PRESETS[0]!.publishedAt,
    total: presets.length,
    families,
    presets,
    nextCursor: null,
  } });
}

async function emptyFeed(route: Route) {
  await route.fulfill({ json: { ok: true, status: "none", feedVersion: null, generatedAt: null, total: 0, families: [], presets: [], nextCursor: null } });
}

async function capture(page: Page, path: string, width: number, height: number, theme: "light" | "dark") {
  await page.setViewportSize({ width, height });
  await page.evaluate(async (nextTheme) => {
    document.documentElement.dataset.theme = nextTheme;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }, theme);
  await page.screenshot({ path });
}

async function open(page: Page, feedHandler: (route: Route) => Promise<void> = feed) {
  const generated: Array<Record<string, unknown>> = [];
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === ORIGIN ? route.continue() : route.abort()));
  await installStylesAssets(page);
  await page.route("**/api/presets/feed?*", feedHandler);
  await page.route("**/api/presets/feed", feedHandler);
  await page.route("**/api/presets/feed/thumb/*", (route) => route.fulfill({ contentType: "image/svg+xml", body: cover }));
  await page.route("**/api/generate", (route) => { generated.push(route.request().postDataJSON() as Record<string, unknown>); return route.abort(); });
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#styles");
  return generated;
}

test("only Threads looks appear, family filtering works, and the selected look is applied and restored", async ({ page }, info) => {
  const generated = await open(page);
  const strip = page.locator(".styles-studio__styles");
  await expect(strip.locator(".styles-studio__swatch--cover img")).toHaveCount(3);
  expect(await strip.locator("[data-style-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-style-id")))).toEqual([
    "feed:2026-10-23-lunch",
    "feed:2026-10-22-lunch",
    "feed:2026-10-21-lunch",
  ]);

  const family = page.locator(".styles-studio__family");
  await expect(family.locator("option")).toHaveCount(3);
  await family.selectOption("studio portrait");
  await expect(strip.locator("[data-style-id]")).toHaveCount(1);
  await expect(strip.locator("[data-style-id]")).toHaveAttribute("data-style-id", "feed:2026-10-22-lunch");
  await family.selectOption("");
  await expect(strip.locator("[data-style-id]")).toHaveCount(3);

  await page.locator("#styles-photo-input").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: photo });
  await expect(page.locator(".styles-studio__photo:not(.styles-studio__photo--add)")).toHaveCount(1);
  const look = strip.locator('[data-style-id="feed:2026-10-22-lunch"]');
  await look.click();
  await expect(look).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("imggen2.stylesStudio") ?? "{}").styleId)).toBe("feed:2026-10-22-lunch");

  for (const theme of ["light", "dark"] as const) {
    await capture(page, info.outputPath(`styles-feed-mobile-${theme}.png`), 390, 844, theme);
    await capture(page, info.outputPath(`styles-feed-desktop-${theme}.png`), 1440, 1000, theme);
  }

  await page.locator(".styles-studio__primary").click();
  await expect.poll(() => generated.length).toBe(1);
  const body = generated[0]!;
  expect(body.prompt).toContain("studio portrait number 2, soft backlight");
  expect(body.prompt).toContain("Use the attached photo as the identity reference.");
  expect(body.mode).toBe("direct");
  expect(body.references).toHaveLength(1);

  await page.reload();
  await expect(page.locator('.styles-studio__styles [data-style-id="feed:2026-10-22-lunch"]')).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("main").getByRole("button", { name: "편집", exact: true }).first().click();
  await page.getByRole("button", { name: "내 사진 1 빼기" }).click();
  await page.getByRole("alertdialog", { name: "내 사진에서 뺄까요?" }).getByRole("button", { name: "내 사진에서 빼기", exact: true }).click();
  await expect(page.locator(".styles-studio__photo:not(.styles-studio__photo--add)")).toHaveCount(0);
});

test("an empty feed shows no built-in fallback and cannot start a generation", async ({ page }) => {
  const generated = await open(page, emptyFeed);
  await expect(page.locator(".styles-studio__feed-state")).toBeVisible();
  await expect(page.locator(".styles-studio__swatch--cover")).toHaveCount(0);
  await expect(page.locator(".styles-studio__family")).toHaveCount(0);

  await page.locator("#styles-photo-input").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: photo });
  await expect(page.locator(".styles-studio__photo:not(.styles-studio__photo--add)")).toHaveCount(1);
  await expect(page.locator(".styles-studio__primary")).toBeDisabled();
  expect(generated).toHaveLength(0);
});
