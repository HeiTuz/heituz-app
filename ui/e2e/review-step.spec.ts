import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./_origin";

/**
 * A run that waits at a review step (P5b S13) on the create screen, in a browser: the step bar's review row sits under the step list
 * and stays inside the window at phone width, "continue" asks what is left before anything is sent, and pressing it twice posts the
 * answer once. The ledger is not asked (no node type waits for the user yet): the run routes answer with a fixture run, and the
 * answer's POST is recorded here and goes nowhere. Runs against the offline preview server (see playwright.studio.config.ts).
 */
const ORIGIN = E2E_ORIGIN;

const SHOTS = process.env.S13_SHOTS ?? "";
const attempt = (state: string, over: Record<string, unknown> = {}) => ({
  attemptId: `att_${state}`, number: 1, state, supersedes: null, provider: "user", model: "review", renderer: null, providerTaskId: null, stage: null,
  reasonCode: null, reason: null, requestHash: "h", reconcilable: false, result: null, resultText: null, results: [], createdAt: 1000, submittedAt: null, finishedAt: null, ...over,
});
const step = (nodeId: string, nodeType: string, state: string, over: Record<string, unknown> = {}) => ({
  stepId: `stp_${nodeId}`, ordinal: 0, nodeId, nodeType, requestId: `req_${nodeId}`, disposition: "run", dependsOn: [], estimate: { unit: null, amount: null, source: "review" },
  reasonCode: null, reason: null, state, inputHash: "h", reuse: { policy: "never", candidate: null, applied: false }, resultText: null, reusedFromAttemptId: null,
  clientSnapshot: null, attempts: [attempt(state)], ...over,
});
const image = (state: string) => step("image", "image.generate", state, {
  dependsOn: ["stp_gate"], estimate: { unit: "credits", amount: 5, source: "fixture" }, attempts: [attempt(state, { attemptId: "att_image", provider: "fal", model: "fal-test-model" })],
});
const run = (state: string, steps: unknown[]) => ({
  schema: "imggen2.run/1", runId: "run_s13", requestId: "form_s13", sessionId: null, graphVersion: null, mode: "upstream", source: "template", surface: null, state,
  createdAt: Date.now() - 5000, updatedAt: Date.now() - 1000, finishedAt: null, planHash: "plan-1",
  provenance: { workflowHash: "wf", template: { id: "basic-image", version: 1 }, bindings: { prompt: "a harbour at dusk" } }, summary: null, unchanged: [], spendCap: null, steps,
});
const waiting = () => run("awaiting_user", [step("gate", "review.gate", "awaiting_user"), image("planned")]);
const answered = () => run("running", [step("gate", "review.gate", "succeeded"), image("running")]);

async function serveFixtureRun(page: Page, posts: string[]): Promise<void> {
  let current: Record<string, unknown> = waiting();
  await page.route(/\/api\/runs(?:\/|\?|$)/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname.endsWith("/respond")) {
      posts.push(request.postData() ?? "");
      current = answered();
      return route.fulfill({ json: { decision: "approved", run: current, live: true } });
    }
    if (request.method() !== "GET" || url.pathname !== "/api/runs") return route.continue();
    if (url.searchParams.get("requestId")) return route.fulfill({ json: { runs: [current] } });
    const states = (url.searchParams.get("state") ?? "").split(",");
    return route.fulfill({ json: { runs: states.includes(current.state as string) ? [current] : [] } });
  });
}

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === ORIGIN ? route.fallback() : route.abort()));
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  expect((await (await page.request.get("/api/health")).json()).offlinePreview).toBe(true);
});

for (const [name, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
  test(`the review row stays in the window and continue asks first, once (${name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const posts: string[] = [];
    await serveFixtureRun(page, posts);
    await page.goto("/#create");
    const row = page.locator(".run-steps .review-row");
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText("확인 대기");
    await expect(row.locator(".review-row__text")).toContainText("결과를 확인하고 계속할지 고르세요");
    const list = await page.locator(".run-steps__list").boundingBox();
    const box = await row.boundingBox();
    expect(box!.x + box!.width, "the row ends inside the window").toBeLessThanOrEqual(viewport.width + 0.5);
    expect(box!.x, "the row starts at the left of the list, not beside it").toBeLessThanOrEqual(list!.x + 1);
    expect(box!.y, "the row is under the step list").toBeGreaterThanOrEqual(list!.y + list!.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await row.scrollIntoViewIfNeeded();
    if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/review-waiting-${name}.png` }); }

    await row.getByRole("button", { name: "계속", exact: true }).dblclick();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("검수 후 이어서 실행");
    await expect(dialog).toContainText("5 크레딧");
    expect(posts, "nothing is sent before the user says yes").toEqual([]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/review-continue-dialog-${name}.png` });
    await dialog.getByRole("button", { name: "계속", exact: true }).click();
    await expect.poll(() => posts.length).toBe(1);
    await expect(dialog).toBeHidden();
    expect(posts, "one POST however often the button was pressed").toEqual([JSON.stringify({ decision: "approve" })]);
  });
}
