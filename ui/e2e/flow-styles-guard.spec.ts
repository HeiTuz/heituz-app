import { test, expect, type Page } from "@playwright/test";
import sharp from "sharp";
import { startFlow } from "./_flowSteps";
import { installStylesAssets } from "./styles-assets";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts, type ImageAccountCombo } from "./fixtures/flow";

/**
 * The styles screen says what stands in the way before the button is pressed (flow brief 4.2 "Styles", plan v2 M13):
 *  - the selected lane is the user's own account and it is not connected: "connect an account" stands in the generate button's place, one button;
 *  - a credit model is selected: "styles only work with your account's models" with one switch to the account's model, and nothing runs.
 * Nothing here ever starts a generation: every spec ends with no POST that could (`/api/generate`, `/api/edit`, `/api/runs`).
 */

const preset = {
  id: "guard-look", title: "Portrait", family: "portrait", date: "2026-10-26", slot: "lunch",
  publishedAt: "2026-10-26T03:00:00.000Z", cover: "/api/presets/feed/thumb/guard.webp",
  images: ["/api/presets/feed/thumb/guard.webp"], prompt: "warm portrait", aspect: "4:5",
  modelLabel: "GPT Image", source: { kind: "threads" },
};
const swatch = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="200"><rect width="160" height="200" fill="#a26844"/></svg>';
const SPENDS = /\/(?:generate|edit)(?:$|[/?])|\/api\/runs(?!\/[^/]+\/reconcile(?:$|\?))(?:$|[/?])/;

/** Opens the styles screen with one photo of the user's own, the feed's one look, the given accounts and the given lane selected. */
async function openStyles(page: Page, accounts: ImageAccountCombo, provider: "oauth" | "fal"): Promise<string[]> {
  const spends: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && SPENDS.test(request.url())) spends.push(request.url()); });
  await prepareFlowPage(page, { onboardingDismissed: true, workSettingsSeen: true });
  await installStylesAssets(page);
  await serveImageAccounts(page, accounts);
  await serveCreditPlan(page, "unavailable");
  const feed = { ok: true, status: "ready", feedVersion: "0123456789abcdef", generatedAt: preset.publishedAt, total: 1,
    families: [{ family: preset.family, count: 1 }], presets: [preset], nextCursor: null };
  await page.route("**/api/presets/feed?*", (route) => route.fulfill({ json: feed }));
  await page.route("**/api/presets/feed", (route) => route.fulfill({ json: feed }));
  await page.route("**/api/presets/feed/thumb/*", (route) => route.fulfill({ contentType: "image/svg+xml", body: swatch }));
  await page.addInitScript((lane) => localStorage.setItem("imggen2.generationDefaults", JSON.stringify({ provider: lane })), provider);
  await page.goto("/#styles");
  const photo = await sharp(Buffer.from(swatch)).png().toBuffer();
  await page.locator("#styles-photo-input").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: photo });
  await expect(page.locator(".styles-studio__photo:not(.styles-studio__photo--add)")).toHaveCount(1);
  return spends;
}

test("no image account connected: one 'connect an account' stands where the generate button would, and it opens the connection block", async ({ page }) => {
  const spends = await openStyles(page, "none", "oauth");
  const flow = startFlow(page);
  const footer = page.locator(".styles-studio__footer");
  await expect(footer.getByTestId("style-connect")).toBeVisible();
  await expect(page.getByTestId("style-apply"), "the generate button is not drawn while there is nothing to run it on").toHaveCount(0);
  await expect(footer.getByRole("button", { name: "계정 연결", exact: true }), "exactly one way to connect in the button's place").toHaveCount(1);
  await expect(page.locator('[data-guard="connect"]')).toBeVisible();
  await flow.click(footer.getByTestId("style-connect"));
  await expect(page.locator(".settings-workspace")).toBeVisible();
  await expect(page.locator("#settings-account-connections")).toBeFocused();
  expect(flow.count()).toBe(1);
  expect(spends).toEqual([]);
});

test("a credit model is selected: the notice is there before the button, one press switches to the account's model, and nothing is sent meanwhile", async ({ page }) => {
  const spends = await openStyles(page, "chatgpt", "fal");
  const flow = startFlow(page);
  const notice = page.locator('[data-guard="creditModel"]');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("내 계정 모델로만");
  await expect(page.getByTestId("style-apply"), "a style is never run on credits").toHaveCount(0);
  await expect(page.getByTestId("style-payer")).toContainText("크레딧");
  const change = page.getByRole("button", { name: "내 계정 모델로 바꾸기", exact: true });
  await flow.click(change);
  await expect(notice).toHaveCount(0);
  await expect(page.getByTestId("style-apply")).toBeVisible();
  await expect(page.getByTestId("style-payer")).toContainText("내 계정");
  expect(flow.count(), "one action switches the model").toBe(1);
  expect(spends, "switching is not a run").toEqual([]);
});

test("the payer chip sits directly over the button, and with an account connected there is no notice at all", async ({ page }) => {
  const spends = await openStyles(page, "chatgpt", "oauth");
  const chip = page.getByTestId("style-payer");
  const button = page.getByTestId("style-apply");
  await expect(button).toBeVisible();
  await expect(page.locator("[data-guard]")).toHaveCount(0);
  const [chipBox, buttonBox] = [await chip.boundingBox(), await button.boundingBox()];
  expect(chipBox!.y + chipBox!.height).toBeLessThanOrEqual(buttonBox!.y);
  expect(buttonBox!.y - (chipBox!.y + chipBox!.height), "directly over: nothing but a gap between them").toBeLessThan(24);
  expect(spends).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("the line that says which model is used and who pays wraps instead of being cut off, and the one button is a 44px target", async ({ page }) => {
    await openStyles(page, "chatgpt", "oauth");
    const line = page.locator(".styles-studio__model-line > span").first();
    await expect(line).toBeVisible();
    const clipped = await line.evaluate((node) => {
      const style = getComputedStyle(node);
      return { overflows: node.scrollWidth > node.clientWidth + 1, ellipsis: style.textOverflow === "ellipsis", nowrap: style.whiteSpace === "nowrap" };
    });
    expect(clipped).toEqual({ overflows: false, ellipsis: false, nowrap: false });
    const box = await page.getByTestId("style-apply").boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test("the guard's notice and button fit the width and stay above the tab bar", async ({ page }) => {
    await openStyles(page, "none", "oauth");
    const connect = page.getByTestId("style-connect");
    await expect(connect).toBeVisible();
    const box = await connect.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
    expect(box!.height).toBeGreaterThanOrEqual(44);
    const bar = await page.locator(".nav-rail--mobile").boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(bar!.y + 1);
  });
});
