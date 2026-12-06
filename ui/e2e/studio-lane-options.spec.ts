import { expect, test } from "@playwright/test";

test("batch count confirmation cancels without sending and runs once after approval", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1"); localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    localStorage.setItem("imggen2.mpw.settings.v1", JSON.stringify({ enabled: false }));
  });
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route("**/api/capabilities", (route) => route.fulfill({ json: { limits: { maxRefCount: 5 }, imageLane: { outputCompression: false, partialImages: 0, batchN: true } } }));
  const sent: Record<string, unknown>[] = [];
  await page.route("**/api/generate", (route) => { sent.push(route.request().postDataJSON()); return route.fulfill({ status: 400, json: { error: "fixture stop" } }); });
  await page.goto("/#create");
  await page.getByRole("button", { name: "더 보기", exact: true }).click(); // the options are folded under "More" until there is a first result
  await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill("Count fixture");
  await page.getByRole("combobox", { name: "개수", exact: true }).selectOption("5");
  await expect(page.locator(".create-workspace__submit")).toContainText("약 5회분");
  await page.locator(".generate-btn").click();
  const dialog = page.getByRole("dialog", { name: "생성 장수 확인" });
  await expect(dialog).toContainText("5장 모두 결과 미확인");
  await expect(dialog.getByRole("button", { name: "취소", exact: true })).toBeFocused();
  expect(sent).toHaveLength(0);
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  expect(sent).toHaveLength(0);
  await page.locator(".generate-btn").click();
  await dialog.getByRole("button", { name: "5장 생성", exact: true }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].n).toBe(5);
});

test("partial preview stays separate from history and clears on final response", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1"); localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    localStorage.setItem("imggen2.mpw.settings.v1", JSON.stringify({ enabled: false }));
    class FixtureEvents extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      close() { this.readyState = 2; }
      constructor() {
        super();
        window.addEventListener("fixture-generation", (event) => {
          const detail = (event as CustomEvent<{ type: string; data: object }>).detail;
          this.dispatchEvent(new MessageEvent(detail.type, { data: JSON.stringify(detail.data) }));
        });
      }
    }
    Object.defineProperty(window, "EventSource", { value: FixtureEvents });
  });
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route("**/api/capabilities", (route) => route.fulfill({ json: { limits: { maxRefCount: 5 }, imageLane: { outputCompression: false, partialImages: 2, batchN: false } } }));
  let sent: Record<string, unknown> | undefined;
  await page.route("**/api/generate", (route) => { sent = route.request().postDataJSON(); return route.fulfill({ status: 202, json: { accepted: true, requestId: sent?.requestId } }); });
  await page.goto("/#create");
  await page.getByRole("button", { name: "더 보기", exact: true }).click(); // the options are folded under "More" until there is a first result
  await page.locator("details.form-detail > summary").first().click();
  await page.getByRole("checkbox", { name: /진행 중 미리보기/ }).check();
  await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill("Preview fixture");
  await page.locator(".generate-btn").click();
  await expect.poll(() => sent?.partialImages).toBe(2);
  const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await page.evaluate(({ requestId, image }) => window.dispatchEvent(new CustomEvent("fixture-generation", { detail: { type: "partial", data: { requestId, image, index: 0 } } })), { requestId: sent?.requestId, image });
  await expect(page.locator(".classic-partial-preview img")).toHaveAttribute("src", image);
  await expect(page.locator(".classic-partial-preview")).toContainText("최종 결과가 아닙니다");
  await page.evaluate(({ requestId, image }) => window.dispatchEvent(new CustomEvent("fixture-generation", { detail: { type: "done", data: { requestId, image, filename: "final.png", provider: "oauth", elapsed: 1 } } })), { requestId: sent?.requestId, image });
  await expect(page.locator(".classic-partial-preview")).toHaveCount(0);
  await expect(page.locator(".result-img")).toBeVisible();
});

test("a stated cooldown disables edit until expiry without resending", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1"); localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await page.route("**/generated/cooldown.png", (route) => route.fulfill({ body: png, contentType: "image/png" }));
  await page.route("**/api/history?*", (route) => route.fulfill({ json: { items: [{ filename: "cooldown.png", url: "/generated/cooldown.png", prompt: "Source", provider: "grok", model: "grok-imagine-image-2.0", createdAt: 1 }] } }));
  let sent = 0;
  await page.route("**/api/edit", (route) => {
    sent += 1;
    return route.fulfill({ status: 429, json: { error: "잠시 기다려 주세요", code: "LANE_COOLDOWN", retryAfterMs: 60_000 } });
  });
  await page.goto("/#home");
  await page.locator(".home-recent-card__open").first().click();
  // The Grok reference edit is an item of the result's "more" menu now.
  await page.locator(".result-actions").getByRole("button", { name: "더보기", exact: true }).click();
  await page.getByRole("menuitem", { name: "참조로 편집", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "참조로 편집" });
  await dialog.getByRole("textbox", { name: "프롬프트" }).fill("Change the background");
  await page.clock.install();
  const run = dialog.getByRole("button", { name: "편집 실행", exact: true });
  await run.click();
  await expect(run).toBeDisabled();
  // Every kit button holds an empty status region of its own: the cooldown notice is the one with words.
  await expect(dialog.getByRole("status").filter({ hasText: /\d/ })).toContainText("1");
  expect(sent).toBe(1);
  await page.clock.fastForward(60_001);
  await expect(run).toBeEnabled();
  expect(sent).toBe(1);
});

test("Grok edit accepts four extra references and sends only the explicitly requested edit", async ({ page }) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1"); localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route("**/generated/grok-edit.png", (route) => route.fulfill({ body: png, contentType: "image/png" }));
  await page.route("**/api/history?*", (route) => route.fulfill({ json: { items: [{ filename: "grok-edit.png", url: "/generated/grok-edit.png", prompt: "Source", provider: "grok", model: "grok-imagine-image-2.0", createdAt: 1 }] } }));
  const requests: Record<string, unknown>[] = [];
  await page.route("**/api/edit", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { image: `data:image/png;base64,${png.toString("base64")}`, filename: "edited.png", provider: "grok" } });
  });
  await page.goto("/#home");
  await page.locator(".home-recent-card__open").first().click();
  // The Grok reference edit is an item of the result's "more" menu now.
  await page.locator(".result-actions").getByRole("button", { name: "더보기", exact: true }).click();
  await page.getByRole("menuitem", { name: "참조로 편집", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "참조로 편집" });
  await expect(dialog).toContainText("원본 외 참조 최대 4장");
  const files = Array.from({ length: 5 }, (_, i) => ({ name: `ref-${i}.png`, mimeType: "image/png", buffer: png }));
  await dialog.locator('input[type="file"]').setInputFiles(files);
  await expect(dialog.locator("li")).toHaveCount(0);
  await dialog.locator('input[type="file"]').setInputFiles(files.slice(0, 4));
  await expect(dialog.locator("li")).toHaveCount(4);
  await dialog.getByRole("textbox", { name: "프롬프트" }).fill("Replace the background");
  expect(requests).toHaveLength(0);
  await dialog.getByRole("button", { name: "편집 실행", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(requests[0].references).toHaveLength(4);
  expect(requests[0].provider).toBe("grok");
  expect(requests[0].image).toMatch(/^data:image\/png;base64,/);
});

for (const enabled of [false, true]) test(`output compression follows server switch ${enabled}`, async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route("**/api/capabilities", (route) => route.fulfill({ json: {
    limits: { maxRefCount: 5 }, imageLane: { outputCompression: enabled, partialImages: 0, batchN: false },
  } }));
  await page.goto("/#create");
  await page.getByRole("button", { name: "더 보기", exact: true }).click(); // the options are folded under "More" until there is a first result
  await page.locator("details.form-detail > summary").first().click();
  const format = page.getByRole("combobox", { name: "포맷", exact: true }).first();
  await format.selectOption("jpeg");
  const slider = page.getByRole("slider", { name: "출력 품질", exact: true });
  if (!enabled) { await expect(slider).toHaveCount(0); return; }
  await expect(slider).toBeVisible();
  await slider.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("1");
  await format.selectOption("png");
  await expect(slider).toHaveCount(0);
});
