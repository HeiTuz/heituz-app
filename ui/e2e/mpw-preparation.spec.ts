import { test, expect, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./_origin";

const raw = "CANARY original prompt must never persist";
const final = "A polished final image request";
type Setup = { enabled?: boolean; connected?: boolean; classic?: boolean; models?: string[] };
/**
 * The create screen sends a plain one-image request as a template run to /api/runs (the run's MPW step prepares the text on the
 * server). Asking for two images is one of the things the template does not carry, so that request keeps the classic route:
 * the browser prepares the prompt through /api/mpw/prepare and then posts /api/generate. `classic` picks that route.
 */
async function setup(page: Page, { enabled = true, connected = true, classic = false, models = ["fake-codex"] }: Setup = {}) {
  await page.route("**/*", route => new URL(route.request().url()).origin === E2E_ORIGIN ? route.fallback() : route.abort());
  await page.addInitScript(({ enabled }) => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    localStorage.setItem("imggen2.mpw.settings.v1", JSON.stringify({ enabled, engine: "codex", models: { codex: "fake-codex", claude: "fake-claude" } }));
  }, { enabled });
  // The product build offers Codex and Grok (Claude Code is a development engine), and a run needs a connected account that serves the saved model.
  await page.route("**/api/mpw/status", route => route.fulfill({ json: { connected: { codex: connected, claude: false, grok: false }, defaults: { codex: "fake-codex" }, models: { codex: models }, offline: true } }));
  const generations: Record<string, unknown>[] = [];
  await page.route("**/api/generate", async route => {
    generations.push(route.request().postDataJSON());
    await route.fulfill({ status: 400, json: { error: "Synthetic generation stop: no model called" } });
  });
  await page.goto("/#home");
  await page.getByTestId("home-card-create").click();
  await page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).fill(raw);
  // The count is one of the options the form folds under "More" until there is a first result.
  if (classic) {
    await page.getByRole("button", { name: "더 보기", exact: true }).click();
    await page.getByRole("combobox", { name: "개수", exact: true }).selectOption("2");
  }
  return generations;
}
async function persisted(page: Page) {
  return page.evaluate(() => JSON.stringify({ ...localStorage }));
}

test("ON saves and submits only final text; raw draft never autosaves and final survives reload", async ({ page }) => {
  let received: Record<string, unknown> | undefined;
  await page.route("**/api/mpw/prepare", route => {
    received = route.request().postDataJSON();
    return route.fulfill({ json: { finalPrompt: final } });
  });
  const generations = await setup(page, { classic: true });
  expect(await persisted(page)).not.toContain(raw);
  await page.locator(".generate-btn").click();
  await expect.poll(() => generations.length).toBe(1);
  expect(received).toMatchObject({ input: raw, engine: "codex", model: "fake-codex" });
  expect(generations[0]).toMatchObject({ prompt: final, composerPrompt: final, composerInsertedPrompts: [], mode: "direct" });
  expect(JSON.stringify(generations)).not.toContain(raw);
  expect(await persisted(page)).not.toContain(raw);
  expect(await persisted(page)).toContain(final);
  await page.reload();
  await expect(page.getByRole("textbox", { name: /원하는 이미지를 설명/ })).toHaveValue(final);
});

type PlanRequest = { dryRun?: boolean; template: { bindings: Record<string, unknown> } };
/** Records the template run's plan request (the first POST /api/runs) and stops there: the offline server would refuse it anyway. */
async function recordRuns(page: Page): Promise<PlanRequest[]> {
  const runs: PlanRequest[] = [];
  await page.route("**/api/runs", route => {
    if (route.request().method() !== "POST") return route.fallback();
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, json: { error: { code: "OFFLINE_PREVIEW", message: "Synthetic stop: no run started" } } });
  });
  return runs;
}

test("template route: ON sends the draft with the MPW choice and the browser prepares nothing", async ({ page }) => {
  let prepared = 0;
  await page.route("**/api/mpw/prepare", route => { prepared++; return route.abort(); });
  const runs = await recordRuns(page);
  const generations = await setup(page);
  expect(await persisted(page)).not.toContain(raw);
  await page.locator(".generate-btn").click();
  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0].dryRun, "the first request only asks for the plan").toBe(true);
  expect(runs[0].template.bindings).toMatchObject({ prompt: raw, mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-codex" });
  expect(prepared).toBe(0);
  expect(generations).toEqual([]);
});

test("template route: OFF carries no MPW choice and never calls MPW", async ({ page }) => {
  let prepared = 0;
  await page.route("**/api/mpw/prepare", route => { prepared++; return route.abort(); });
  const runs = await recordRuns(page);
  const generations = await setup(page, { enabled: false });
  await page.locator(".generate-btn").click();
  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0].template.bindings).toMatchObject({ prompt: raw, mpwEnabled: false });
  expect(runs[0].template.bindings).not.toHaveProperty("mpwEngine");
  expect(runs[0].template.bindings).not.toHaveProperty("mpwModel");
  expect(prepared).toBe(0);
  expect(generations).toEqual([]);
});

test("classic route: OFF retains existing input and never calls MPW", async ({ page }) => {
  let called = 0;
  await page.route("**/api/mpw/prepare", route => { called++; return route.abort(); });
  const generations = await setup(page, { enabled: false, classic: true });
  await page.locator(".generate-btn").click();
  await expect.poll(() => generations.length).toBe(1);
  expect(generations[0]).toMatchObject({ prompt: raw, composerPrompt: raw });
  expect(called).toBe(0);
});

test("enhancer error is sanitized and never falls back to raw generation", async ({ page }) => {
  await page.route("**/api/mpw/prepare", route => route.fulfill({ status: 400, json: { error: { message: raw } } }));
  const generations = await setup(page, { classic: true });
  await page.locator(".generate-btn").click();
  await expect(page.getByRole("alert").filter({ hasText: "프롬프트 향상을 완료하지 못했습니다" })).toBeVisible();
  expect(generations).toEqual([]);
  expect(await persisted(page)).not.toContain(raw);
});

test("cancel rejects late enhancement; no generation or raw storage", async ({ page }) => {
  let finish: (() => void) | undefined;
  await page.route("**/api/mpw/prepare", async route => {
    await new Promise<void>(resolve => { finish = resolve; });
    await route.fulfill({ json: { finalPrompt: final } }).catch(() => {});
  });
  const generations = await setup(page, { classic: true });
  await page.locator(".generate-btn").click();
  await expect(page.getByRole("button", { name: "향상 취소", exact: true })).toBeVisible();
  await expect.poll(() => !!finish).toBe(true);
  await page.getByRole("button", { name: "향상 취소", exact: true }).click();
  finish!();
  await expect(page.getByRole("status").filter({ hasText: "향상을 취소했습니다" })).toBeVisible();
  expect(generations).toEqual([]);
  expect(await persisted(page)).not.toContain(raw);
  expect(await persisted(page)).not.toContain(final);
});

test("disconnected stops preparation: the button is off, the notice says why and nothing is sent", async ({ page }) => {
  const runs = await recordRuns(page);
  // The credit way is drawn only while payments are open, and the offline server mounts no credit route: hand the page a plan answer that does not close them.
  await page.route("**/api/credit-plan", route => route.fulfill({ json: { state: "ready", view: {
    enrollment: null, plans: [], addons: [], balance: { available: 0, held: 0, spent: 0, expired: 0, granted: 0, nextExpiry: null },
    nextExpiring: null, everGranted: false, paymentPageUrl: "https://pay.example.test/account/plan" } } }));
  const generations = await setup(page, { connected: false });
  // MPW is on and no account is connected: the button is off and the notice says why, so nothing is planned, prepared or sent.
  await expect(page.locator(".generate-btn")).toBeDisabled();
  const notice = page.getByRole("alert").filter({ hasText: "프롬프트 다듬기 연결 안 됨" });
  await expect(notice).toBeVisible();
  // D1: two ways on (connect an account, or credits - not open until P6) and a third, turning MPW off; none starts anything by itself.
  await expect(notice.getByRole("button", { name: "계정 연결", exact: true })).toBeEnabled();
  await expect(notice.getByRole("button", { name: /^크레딧으로 다듬기/ })).toBeDisabled();
  await expect(notice.getByRole("button", { name: "프롬프트 다듬기 끄기", exact: true })).toBeEnabled();
  expect(generations).toEqual([]);
  expect(runs).toEqual([]);
});

test("engine and model settings persist independently", async ({ page }) => {
  await setup(page, { models: ["fake-codex", "fake-new-codex"] });
  await page.goto("/#settings");
  await expect(page.getByRole("combobox", { name: "프롬프트 다듬기에 사용할 계정" })).toContainText("ChatGPT");
  await page.getByRole("combobox", { name: "프롬프트 다듬기 모델" }).selectOption("fake-new-codex");
  await page.getByRole("button", { name: "모델 설정 저장", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "프롬프트 다듬기 모델을 저장했습니다" })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("imggen2.mpw.settings.v1") || "{}"))).toMatchObject({ engine: "codex", models: { codex: "fake-new-codex", claude: "fake-claude" } });
});

test("fake completed result exposes final text in the original result metadata", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    class FakeEvents extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      close() { this.readyState = 2; }
      constructor() {
        super();
        (window as unknown as { mpwEvents: EventTarget }).mpwEvents = this;
      }
    }
    Object.defineProperty(window, "EventSource", { value: FakeEvents });
  });
  await page.route("**/api/mpw/prepare", route => route.fulfill({ json: { finalPrompt: final } }));
  await setup(page, { classic: true });
  await page.route("**/api/generate", async route => {
    const body = route.request().postDataJSON();
    expect(body.composerPrompt).toBe(final);
    await page.evaluate(({ requestId, final }) => {
      const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2bJ8AAAAASUVORK5CYII=";
      (window as unknown as { mpwEvents: EventTarget }).mpwEvents.dispatchEvent(new MessageEvent("done", { data: JSON.stringify({ jobId: requestId, requestId, image: `data:image/png;base64,${png}`, prompt: final, elapsed: "0", provider: "api", size: "1024x1024", quality: "medium" }) }));
    }, { requestId: body.requestId as string, final });
    await route.fulfill({ status: 202, json: { requestId: body.requestId } });
  });
  await page.locator(".generate-btn").click();
  await expect(page.locator(".result-prompt__text")).toHaveText(final);
  await page.screenshot({ path: testInfo.outputPath("mpw-final-composer.png") });
  expect(await persisted(page)).not.toContain(raw);
});
