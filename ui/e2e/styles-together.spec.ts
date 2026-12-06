import { test, expect } from "@playwright/test";
import { E2E_ORIGIN } from "./_origin";

/**
 * A6 on the styles screen: photos marked as the same person go with the picked one as references, and the row says how many. The
 * marks are kept for the next visit. No generation leaves: the request is caught, read and refused.
 */

const ORIGIN = E2E_ORIGIN;
const photo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEklEQVR4nGP8z8DAwMDAxMDAAAAeBAEB9Qn3NAAAAABJRU5ErkJggg==", "base64");

test("two photos marked as the same person are sent with the picked one, and the prompt says they are one person", async ({ page }, info) => {
  const generated: Array<{ prompt: string; references: string[] }> = [];
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === ORIGIN ? route.continue() : route.abort()));
  const preset = {
    id: "threads-style", title: "Threads style", family: "portrait", date: "2026-10-22", slot: "lunch",
    publishedAt: "2026-10-22T03:00:00.000Z", cover: "/api/presets/feed/thumb/style.png", images: ["/api/presets/feed/thumb/style.png"],
    prompt: "soft portrait", aspect: "1:1", modelLabel: "GPT Image", source: { kind: "threads" },
  };
  const feed = (route: import("@playwright/test").Route) => route.fulfill({ json: {
    ok: true, status: "ready", feedVersion: "0123456789abcdef", generatedAt: preset.publishedAt, total: 1,
    families: [{ family: preset.family, count: 1 }], presets: [preset], nextCursor: null,
  } });
  await page.route("**/api/presets/feed?*", feed);
  await page.route("**/api/presets/feed", feed);
  await page.route("**/api/presets/feed/thumb/*", (route) => route.fulfill({ contentType: "image/png", body: photo }));
  // The screen offers "connect an account" in the button's place while the account is not connected (flow-styles-guard.spec.ts); this spec is about the run.
  await page.route("**/api/oauth/status", (route) => route.fulfill({ json: { status: "ready" } }));
  await page.route("**/api/generate", (route) => { generated.push(route.request().postDataJSON() as { prompt: string; references: string[] }); return route.abort(); });
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1"); localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#styles");

  const tiles = page.locator(".styles-studio__photo:not(.styles-studio__photo--add)");
  for (let n = 1; n <= 3; n += 1) {
    await page.locator("#styles-photo-input").setInputFiles({ name: `me-${n}.png`, mimeType: "image/png", buffer: photo });
    await expect(tiles).toHaveCount(n);
  }
  await page.getByRole("main").getByRole("button", { name: "편집", exact: true }).first().click();
  await page.getByRole("button", { name: "내 사진 2을 같은 사람으로 함께 보내기" }).click();
  await page.getByRole("button", { name: "내 사진 3을 같은 사람으로 함께 보내기" }).click();
  await expect(page.getByRole("button", { name: "내 사진 3을 같은 사람으로 함께 보내기" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "완료", exact: true }).click();
  await expect(page.locator(".styles-studio__note").filter({ hasText: "함께 보냅니다" })).toHaveText("같은 사람 사진 3장을 함께 보냅니다.");
  await expect(page.locator(".styles-studio__photo-badge--together")).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("styles-together.png") });

  await page.getByRole("button", { name: "스타일 입히기" }).click();
  await expect.poll(() => generated.length).toBe(1);
  expect(generated[0]!.references).toHaveLength(3);
  expect(generated[0]!.prompt).toContain("All attached photos show the same person; use them together as the identity reference.");

  // The marks are kept. After a reload the default photo (the first one added) is picked; it is itself marked, so it and the
  // other marked photo go: two photos, the picked one never counted twice.
  await page.reload();
  await expect(page.locator(".styles-studio__photo-badge--together")).toHaveCount(2);
  await expect(page.locator(".styles-studio__note").filter({ hasText: "함께 보냅니다" })).toHaveText("같은 사람 사진 2장을 함께 보냅니다.");
});
