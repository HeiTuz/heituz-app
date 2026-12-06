import { test, expect, type Locator, type Page } from "@playwright/test";
import { MODAL_SELECTOR, startFlow, type Flow } from "./_flowSteps";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts, serveRunPlans } from "./fixtures/flow";

/**
 * The first run on a desktop (flow brief F1, F1b, F1c): nothing is connected, the welcome opens, and the way to a first image is short.
 * Every request is answered by a fixture and a real generation is never sent; the account is "connected" by the fixture, the way a sign-in
 * that finished in the browser would show.
 */

/**
 * A modal that opens counts once however long it stays: the rising edges of `[aria-modal=true]`, kept in `window.__modalOpens`; the most that were
 * open at the same moment is `window.__modalMax`. Both are read from the page itself, so a modal that came and went between two steps still counts.
 */
async function countModalOpens(page: Page): Promise<void> {
  await page.addInitScript((selector) => {
    const w = window as unknown as { __modalOpens: number; __modalMax: number };
    w.__modalOpens = 0;
    w.__modalMax = 0;
    let open = new Set<Element>();
    const scan = () => {
      const now = new Set(document.querySelectorAll(selector));
      for (const element of now) if (!open.has(element)) w.__modalOpens += 1;
      w.__modalMax = Math.max(w.__modalMax, now.size);
      open = now;
    };
    new MutationObserver(scan).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-modal", "open"] });
  }, MODAL_SELECTOR);
}
const modalOpens = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { __modalOpens: number }).__modalOpens);
const modalMax = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { __modalMax: number }).__modalMax);

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page, { onboardingDismissed: false, workSettingsSeen: false });
  await serveImageAccounts(page, "none");
  await serveCreditPlan(page, "unavailable");
  await countModalOpens(page);
});

test("F1b: 'later' is remembered, so a reload opens no welcome", async ({ page }) => {
  const flow = startFlow(page);
  await page.goto("/#home");
  await expect(page.locator(MODAL_SELECTOR)).toHaveCount(1);
  await flow.click(page.getByRole("button", { name: "나중에 할게요" }));
  await expect(page.locator(MODAL_SELECTOR)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("imggen2.onboardingDismissed"))).toBe("1");
  await page.reload();
  // The connect card shows once the statuses have answered and the welcome is no longer due: from then on "no welcome" is not just "not yet".
  await expect(page.locator(".home-connect__action")).toBeVisible();
  await expect(page.locator(MODAL_SELECTOR)).toHaveCount(0);
  expect(await modalOpens(page)).toBe(0);
});

test("Escape and a click outside hold the welcome for this page load only; choosing an account writes nothing", async ({ page }) => {
  await page.goto("/#home");
  await expect(page.locator(MODAL_SELECTOR)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator(MODAL_SELECTOR)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("imggen2.onboardingDismissed"))).toBeNull();
  await page.reload();
  await expect(page.locator(MODAL_SELECTOR)).toHaveCount(1);
  await page.getByRole("button", { name: /^ChatGPT/ }).first().click();
  await expect(page.locator(".settings-workspace")).toBeVisible();
  await expect(page.locator(MODAL_SELECTOR)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("imggen2.onboardingDismissed"))).toBeNull();
  // Closing the settings with nothing connected gives the welcome up for this page load: it does not come back over the home screen.
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-workspace")).toHaveCount(0);
  await expect(page.locator(".home-connect__action")).toBeVisible();
  await expect(page.locator(MODAL_SELECTOR)).toHaveCount(0);
});

/** The sign-in endpoints the settings' login button calls. The approval is never given here: `connectAccount` stands in for the browser. */
async function serveLoginStart(page: Page): Promise<void> {
  await page.route("**/api/auth/switch", (route) => route.fulfill({ json: { sessionId: "0123456789abcdef", verificationUrl: "https://login.example.test/approve", flow: "browser" } }));
  await page.route("**/api/auth/switch/*", (route) => route.fulfill({ json: { status: "pending" } }));
}

/** What a finished sign-in leaves behind: the account status endpoints now say ChatGPT is connected, and the app is told the account changed. */
async function connectAccount(page: Page): Promise<void> {
  await serveImageAccounts(page, "chatgpt");
  await page.evaluate(() => window.dispatchEvent(new Event("imggen2.oauth-changed")));
}

/** The first run up to the card: the welcome's choice, the sign-in (one trip out of the app) and the card that follows. */
async function connectFromWelcome(page: Page, flow: Flow): Promise<Locator> {
  await serveLoginStart(page);
  await page.goto("/#home");
  await flow.click(page.getByRole("button", { name: /^ChatGPT/ }).first());
  await expect(page.locator(".settings-workspace")).toBeVisible();
  // The login button and the approval in the browser are one trip out of the app.
  await flow.external(async () => {
    await page.getByRole("button", { name: "ChatGPT 연결" }).click();
    await connectAccount(page);
  });
  const card = page.getByTestId("connected-next-step");
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "다른 계정도 연결" })).toBeVisible();
  return card;
}
const promptField = (page: Page): Locator => page.getByRole("textbox", { name: /원하는 이미지를 설명/ }).first();

test("F1c: once connected, 'make your first image' goes to the create form with the cursor in the prompt", async ({ page }) => {
  // The work defaults were seen already: this test follows the card, and the first-create confirmation is the next test's.
  await page.addInitScript(() => localStorage.setItem("imggen2.workSettingsSeen.v1", "1"));
  const card = await connectFromWelcome(page, startFlow(page));
  await card.getByRole("button", { name: "첫 이미지 만들기" }).click();
  await expect(page).toHaveURL(/#create$/);
  await expect(page.locator(".settings-workspace")).toHaveCount(0);
  await expect(promptField(page)).toBeFocused();
  // It was said once: back on the home screen the card is gone.
  await page.goto("/#home");
  await expect(page.getByTestId("connected-next-step")).toHaveCount(0);
});

test("F1c: where an empty prompt does not take the focus by itself (a narrow window), the card puts the cursor there", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("imggen2.workSettingsSeen.v1", "1"));
  await page.setViewportSize({ width: 640, height: 800 });
  const card = await connectFromWelcome(page, startFlow(page));
  await card.getByRole("button", { name: "첫 이미지 만들기" }).click();
  await expect(page).toHaveURL(/#create$/);
  await expect(promptField(page)).toBeFocused();
});

test("F1c: an account that was connected before this page load shows no 'first image' card", async ({ page }) => {
  await serveImageAccounts(page, "chatgpt");
  await page.goto("/#home");
  await expect(page.getByTestId("home-card-create")).toBeVisible();
  await expect(page.locator(MODAL_SELECTOR)).toHaveCount(0);
  await expect(page.getByTestId("connected-next-step")).toHaveCount(0);
});

test("F1: nothing connected to the first generation request in six actions, one modal at a time and two in all", async ({ page }) => {
  const plans = await serveRunPlans(page, "account");
  const flow = startFlow(page);
  const card = await connectFromWelcome(page, flow); // 1 choose ChatGPT, 2 sign in (a trip out of the app)
  await flow.click(card.getByRole("button", { name: "첫 이미지 만들기" })); // 3
  await expect(page).toHaveURL(/#create$/);
  expect(await flow.modalCount(), "no work-defaults dialog stands in front of the form").toBe(0);
  await flow.fill(promptField(page), "a quiet harbour at dawn"); // 4
  await flow.click(page.getByRole("button", { name: "생성", exact: true })); // 5
  // The first plan is shown whatever was remembered, with the work defaults at its top.
  await expect(page.getByTestId("plan-first-create")).toBeVisible();
  expect(await flow.modalCount()).toBe(1);
  await flow.click(page.getByRole("button", { name: /^실행/ })); // 6
  await expect.poll(() => plans.submits.length).toBe(1);
  expect(flow.count()).toBeLessThanOrEqual(6);
  expect(await modalMax(page), "never two modals at once").toBeLessThanOrEqual(1);
  expect(await modalOpens(page), "the welcome and the plan confirmation, nothing else").toBeLessThanOrEqual(2);
  expect(await page.evaluate(() => localStorage.getItem("imggen2.workSettingsSeen.v1")), "confirming the plan is the work-defaults check").toBe("1");
});

test("the first plan can be cancelled or sent to the work defaults without marking them seen, and the defaults open as a dialog of their own", async ({ page }) => {
  const plans = await serveRunPlans(page, "account");
  await serveImageAccounts(page, "chatgpt");
  await page.goto("/#create");
  await promptField(page).fill("a quiet harbour at dawn");
  await page.getByRole("button", { name: "생성", exact: true }).click();
  await expect(page.getByTestId("plan-first-create")).toBeVisible();
  await page.getByRole("button", { name: "취소" }).click();
  await expect(page.locator(MODAL_SELECTOR)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("imggen2.workSettingsSeen.v1"))).toBeNull();
  await page.getByRole("button", { name: "생성", exact: true }).click();
  await page.getByRole("button", { name: "설정 바꾸기" }).click();
  const defaults = page.getByRole("dialog", { name: "작업 기본 설정" });
  await expect(defaults).toBeVisible();
  await expect(page.locator(MODAL_SELECTOR)).toHaveCount(1);
  expect(await modalMax(page), "the plan dialog closed before the defaults opened").toBeLessThanOrEqual(1);
  await expect(page).toHaveURL(/#work-settings$/);
  expect(plans.submits).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("imggen2.workSettingsSeen.v1"))).toBeNull();
});

test("R4: the settings' close button says which screen it returns to, and returns there", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("imggen2.onboardingDismissed", "1"));
  await page.goto("/#create");
  await page.locator(".nav-rail").getByRole("button", { name: "설정", exact: true }).click();
  await expect(page.locator(".settings-workspace")).toBeVisible();
  const back = page.getByRole("button", { name: "만들기로 돌아가기" });
  await expect(back).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(/#create$/);
  await page.goto("/#home");
  await page.locator(".nav-rail").getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("button", { name: "홈으로 돌아가기" }).click();
  await expect(page).toHaveURL(/#home$/);
});

/** A saved workflow with one image node, and a prompt library with one prompt: what the workflow screen's panel tabs work on. */
async function serveNodeAndLibrary(page: Page): Promise<void> {
  const session = { id: "m11-fixture", title: "M11", createdAt: 1, updatedAt: 1, graphVersion: 0,
    nodes: [{ id: "a", x: 240, y: 160, data: { prompt: "Source prompt", provider: "oauth", model: "gpt-6.1-sol", size: "1024x1024", status: "idle" } }], edges: [] };
  await page.addInitScript(() => localStorage.setItem("imggen2.activeSessionId", "m11-fixture"));
  await page.route("**/api/sessions**", (route) => {
    if (route.request().method() === "PUT") return route.fulfill({ json: { ok: true, graphVersion: 1 } });
    return route.fulfill({ json: new URL(route.request().url()).pathname === "/api/sessions" ? { sessions: [{ ...session, nodeCount: 1 }] } : { session } });
  });
  const prompts = [{ id: "pr-1", name: "Harbour", text: "Quiet harbour at dawn", tags: [], isFavorite: false, folderId: null, createdAt: 1, updatedAt: 1, usageCount: 0 }];
  await page.route(/\/api\/prompts(?:\?.*)?$/, (route) => route.request().method() === "GET"
    ? route.fulfill({ json: { prompts, items: prompts, folders: [], nextCursor: null, total: 1, warnings: [] } }) : route.fallback());
}

test("M11: in the workflow screen the library fills the selected node, and asks for a node first when none is selected", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("imggen2.onboardingDismissed", "1"));
  await serveNodeAndLibrary(page);
  await page.goto("/#node");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  // With no node selected the right panel is closed (F14); the panel button brings it back.
  await page.getByRole("button", { name: "패널 보기" }).click();
  await page.getByRole("tab", { name: "라이브러리", exact: true }).click();
  const hint = page.getByText("노드를 먼저 고르세요");
  await expect(hint).toBeVisible();
  await page.getByRole("button", { name: "삽입", exact: true }).click();
  await expect(page.getByText("노드를 먼저 고르세요")).toHaveCount(2); // the line in the panel and the toast the press answered with
  await page.locator(".react-flow__node").first().click();
  await expect(hint).toHaveCount(0);
  await page.getByRole("button", { name: "삽입", exact: true }).click();
  // The library closes into the inspector, which now holds the node's prompt with the library one after it.
  await expect(page.getByRole("textbox", { name: "프롬프트", exact: true })).toHaveValue("Source prompt\n\nQuiet harbour at dawn");
});
