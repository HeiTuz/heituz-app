import { test, expect, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1cAAAAASUVORK5CYII=", "base64");
type Node = { id: string; x: number; y: number; data: Record<string, unknown> };

interface AttemptFixture {
  attemptId: string;
  number: number;
  state: string;
  supersedes: string | null;
  provider: string;
  model: string;
  renderer: string | null;
  providerTaskId: string | null;
  stage: string | null;
  reasonCode: string | null;
  reason: string | null;
  requestHash: string;
  reconcilable: boolean;
  result: { nodeId: string; filename: string; sha256: string; bytes: number } | null;
  resultText: string | null;
  results: unknown[];
  createdAt: number;
  submittedAt: number | null;
  finishedAt: number | null;
}

interface StepFixture {
  stepId: string;
  ordinal: number;
  nodeId: string;
  nodeType: string;
  requestId: string | null;
  disposition: string;
  dependsOn: string[];
  estimate: { unit: string; amount: number; source: string } | null;
  reasonCode: string | null;
  reason: string | null;
  state: string;
  inputHash: string;
  reuse: { policy: string; candidate: string | null; applied: boolean };
  reusedFromAttemptId: string | null;
  clientSnapshot: Record<string, unknown> | null;
  attempts: AttemptFixture[];
}

const attempt = (over: Partial<AttemptFixture> = {}): AttemptFixture => ({
  attemptId: "att_x", number: 1, state: "succeeded", supersedes: null, provider: "grok", model: "grok-imagine-image-2.0",
  renderer: null, providerTaskId: null, stage: null, reasonCode: null, reason: null, requestHash: "h",
  reconcilable: false, result: null, resultText: null, results: [], createdAt: 1, submittedAt: 1, finishedAt: 2, ...over,
});

const step = (ordinal: number, state: string, over: Partial<StepFixture> = {}): StepFixture => ({
  stepId: `stp_${ordinal}`, ordinal, nodeId: "grok", nodeType: "image.generate", requestId: "req-batch",
  disposition: "run", dependsOn: [], estimate: null, reasonCode: null, reason: null, state, inputHash: "h",
  reuse: { policy: "never", candidate: null, applied: false }, reusedFromAttemptId: null,
  clientSnapshot: null, attempts: [], ...over,
});

function scopedPlan(body: Record<string, unknown>) {
  const targets = Array.isArray(body.targets) ? body.targets.filter((id): id is string => typeof id === "string") : [];
  const ids = typeof body.count === "number" ? Array.from({ length: body.count }, () => targets[0] ?? "") : targets;
  return {
    requestId: body.requestId, mode: body.mode, planHash: "plan-retry-2",
    summary: { run: ids.length, reuse: 0, unchanged: 0,
      estimate: { byUnit: { images: ids.length }, spend: 0, unavailableSteps: 0 } },
    unchanged: [], spendCap: null,
    steps: ids.map((id, i) => ({
      stepId: `stp_retry_${i}`, ordinal: i, nodeId: id, nodeType: "image.generate",
      requestId: `${String(body.requestId)}.${i}`, disposition: "run", dependsOn: [], inputsFinal: true, inputHash: "h",
      estimate: { unit: "images", amount: 1, source: "subscription-image-count" },
      lane: { provider: "grok", model: "grok-imagine-image-2.0", billing: "subscription" },
      reuse: { policy: "never", candidate: null, applied: false }, inputs: [],
    })),
  };
}

/** 8-step ledger run: slots 2 and 5 rate-limited, slot 6 moderation-refused, the rest succeeded. */
function batchRunFixture(): Record<string, unknown> {
  const steps: StepFixture[] = [];
  for (let i = 0; i < 8; i++) {
    if (i === 2 || i === 5) {
      steps.push(step(i, "failed", {
        requestId: `req-batch.${i}`,
        reasonCode: "OAUTH_RATE_LIMITED", reason: "provider refused",
        attempts: [attempt({ attemptId: `att_${i}`, state: "failed", reasonCode: "OAUTH_RATE_LIMITED", reason: "provider refused" })],
      }));
    } else if (i === 6) {
      steps.push(step(i, "failed", {
        requestId: `req-batch.${i}`, reasonCode: "MODERATION_REFUSED", reason: "provider refused",
        attempts: [attempt({ attemptId: `att_${i}`, state: "failed", reasonCode: "MODERATION_REFUSED", reason: "provider refused" })],
      }));
    } else {
      steps.push(step(i, "succeeded", {
        requestId: i === 0 ? "req-batch" : `req-batch.${i}`,
        attempts: [attempt({ attemptId: `att_${i}`, result: { nodeId: `out_${i}`, filename: `variant-${i}.png`, sha256: "s", bytes: 3 } })],
      }));
    }
  }
  return {
    schema: "imggen2.run/1", runId: "run_1", requestId: "req-batch", sessionId: "batch-flow", graphVersion: 1,
    mode: "upstream", source: "graph", surface: null, state: "failed", createdAt: 1, updatedAt: 2, finishedAt: 2,
    planHash: "plan-1", provenance: null, summary: null, unchanged: [], spendCap: null, steps,
  };
}

async function serve(page: Page, nodes: Node[], allowSubmission = false, runOverride?: Record<string, unknown> | null) {
  const origin = String(test.info().project.use.baseURL);
  const dryBodies: Record<string, unknown>[] = [], nonDryPosts: string[] = [], submissionBodies: Record<string, unknown>[] = [];
  const session = { id: "batch-flow", title: "부분 재시도", graphVersion: 0, createdAt: 1, updatedAt: 1, nodes, edges: [] };
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1"); localStorage.setItem("imggen2.activeSessionId", "batch-flow");
  });
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route("**/api/sessions**", route => {
    if (route.request().method() === "PUT") return route.fulfill({ json: { ok: true, graphVersion: 1 } });
    return route.fulfill({ json: new URL(route.request().url()).pathname === "/api/sessions" ? { sessions: [{ ...session, nodeCount: nodes.length }] } : { session } });
  });
  const run = runOverride === undefined ? batchRunFixture() : runOverride;
  await page.route("**/api/runs**", route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname === "/api/runs" && request.method() === "GET") return route.fulfill({ json: { runs: run ? [run] : [] } });
    if (url.pathname === "/api/runs" && request.method() === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      if (body.dryRun === true) {
        // The run bar's size-of-the-run question (a dry run with a `qp_` id) is answered like any plan but is not the plan this spec is about.
        if (!String(body.requestId).startsWith("qp_")) dryBodies.push(body);
        return route.fulfill({ json: scopedPlan(body) });
      }
      nonDryPosts.push(JSON.stringify(body));
      submissionBodies.push(body);
      return allowSubmission ? route.fulfill({ status: 202, json: scopedPlan(body) }) : route.abort();
    }
    return route.fulfill({ json: { runs: run ? [run] : [] } });
  });
  await page.route("**/generated/variant-*.png", route => route.fulfill({ contentType: "image/png", body: png }));
  await page.goto("/#node");
  return { dryBodies, nonDryPosts, submissionBodies };
}

/** The review panel starts folded at every width; its toggle opens it and it stays open across resizes. */
async function openReview(page: Page) {
  const toggle = page.locator(".node-output-review-panel__toggle");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

test("failed cells show per-cell reasons and the retry button opens the confirm dialog with only the failed count", async ({ page }) => {
  const observed = await serve(page, [
    { id: "grok", x: 0, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "fixture", n: 8, status: "pending", pendingRequestId: "req-batch", recoveryRequestId: "req-batch" } },
  ]);

  const panel = page.locator(".node-batch-failures");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("3번 · 혼잡 — 잠시 뒤 다시");
  await expect(panel).toContainText("6번 · 혼잡 — 잠시 뒤 다시");
  await expect(panel).toContainText("7번 · 콘텐츠 거부 — 프롬프트 수정");
  await expect(page.locator(".node-batch-results")).toContainText("결과 5/8");
  await expect(panel).toContainText("다시 실행에서 뺀 칸: 콘텐츠 거부 1칸(프롬프트 수정)");

  const retryButton = panel.getByRole("button", { name: "실패한 칸만 다시 (2장)" });
  await expect(retryButton).toBeEnabled();
  await retryButton.click();

  // The retry asked for a plan of exactly the 2 failed (retryable) slots.
  await expect.poll(() => observed.dryBodies.length).toBe(1);
  expect(observed.dryBodies[0]!.count).toBe(2);
  expect(observed.dryBodies[0]!.dryRun).toBe(true);
  expect(observed.dryBodies[0]!.targets).toEqual(["grok"]);

  // The confirm dialog opens for the 2-step plan; canceling it submits nothing.
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("실행 2단계 · 재사용 0단계 · 건너뜀 0단계");
  await expect(dialog).toContainText("내 계정 · 2장");
  await expect(dialog).toContainText("이렇게 실행합니다");
  await page.getByRole("button", { name: "취소" }).click();
  await expect(dialog).toHaveCount(0);
  expect(observed.nonDryPosts, "no real generation request").toEqual([]);
  // After cancel the failure lines remain untouched.
  await expect(panel).toContainText("3번 · 혼잡");
  await expect(panel).toContainText("7번 · 콘텐츠 거부");
  await openReview(page);
  const review = page.locator(".node-output-review");
  await expect(review).toHaveAttribute("data-testid", "node-output-review");
  // Each cell's button names its slot and the kind of failure (the reason code is classified, not shown).
  await expect(review.getByRole("button", { name: /^\d+ · 혼잡$/ })).toHaveText(["3 · 혼잡", "6 · 혼잡"]);
  await expect(review.getByRole("button", { name: /^\d+ · 콘텐츠 거부$/ })).toHaveText(["7 · 콘텐츠 거부"]);
  await review.getByRole("checkbox", { name: "1번째 이미지 고르기" }).check();
  const download = page.waitForEvent("download");
  await review.getByRole("button", { name: "이 이미지 저장" }).click();
  expect((await download).suggestedFilename()).toBe("variant-0.png");
  for (const theme of ["dark", "light"]) for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await page.locator(".react-flow__controls-fitview").click();
    await expect(review).toBeInViewport();
    await review.locator(".node-output-review__body").evaluate(element => { element.scrollTop = element.scrollHeight; });
    await page.screenshot({ path: test.info().outputPath(`node-review-${width}-${theme}.png`), fullPage: true });
  }
});

test("selected versus all output scope and reuse policy freeze the same plan on submission", async ({ page }) => {
  const observed = await serve(page, [
    { id: "grok", x: 0, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "first", status: "empty" } },
    { id: "second", x: 450, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "second", status: "empty" } },
  ], true);
  const bar = page.locator(".node-run-bar");
  await bar.getByRole("combobox").first().selectOption("selected");
  await page.locator(".react-flow__node").nth(1).click();
  await bar.getByRole("combobox").nth(1).selectOption("needed");
  await bar.getByRole("button", { name: "실행", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(observed.dryBodies.at(-1)?.targets).toEqual(["second"]);
  expect(observed.dryBodies.at(-1)?.reuse).toBe("if-same-input");
  await page.getByRole("button", { name: "취소" }).click();
  await bar.getByRole("combobox").first().selectOption("all");
  await bar.getByRole("combobox").nth(1).selectOption("regenerate-all");
  await bar.getByRole("button", { name: "실행", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const planned = observed.dryBodies.at(-1);
  expect(planned?.targets).toEqual(["grok", "second"]);
  expect(planned?.reuse).toBe("never");
  await page.getByRole("dialog").getByRole("button", { name: /실행 \(2단계\)/ }).click();
  await expect.poll(() => observed.submissionBodies.length).toBe(1);
  const submitted = observed.submissionBodies[0]!;
  expect(submitted.targets).toEqual(planned?.targets);
  expect(submitted.reuse).toBe(planned?.reuse);
  expect(submitted.upstreamReuse).toBe(planned?.upstreamReuse);
  expect(submitted.expectedPlanHash).toBe("plan-retry-2");
  await writeFile(test.info().outputPath("request-plan-submission.json"),
    JSON.stringify({ dry: observed.dryBodies, submit: observed.submissionBodies }, null, 2));
});

test("an unknown hold prevents explicit failed-only retry", async ({ page }) => {
  const observed = await serve(page, [{ id: "grok", x: 0, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0",
    prompt: "hold", n: 2, status: "error", ledgerHold: { requestId: "unknown", runId: "old", attemptId: "old-attempt", state: "unknown", reconcilable: true },
    batchCells: [{ slot: 0, state: "failed", reasonCode: "OAUTH_RATE_LIMITED" }, { slot: 1, state: "doubt" }] } }], false, null);
  await openReview(page);
  // Every button holds an empty live region of its own, so the hold note is the status that has words.
  await expect(page.locator(".node-output-review").getByRole("status").filter({ hasText: "결과 확인 필요" })).toBeVisible();
  await expect(page.getByRole("button", { name: /실패한 칸만 다시/ })).toBeDisabled();
  expect(observed.nonDryPosts).toEqual([]);
});

test("confirmed failed-cell retry submits only its explicit slot", async ({ page }) => {
  const observed = await serve(page, [{ id: "grok", x: 0, y: 0, data: {
    provider: "grok", model: "grok-imagine-image-2.0", prompt: "one failure", n: 2, status: "ready",
    imageUrl: "/generated/variant-0.png",
    batchCells: [{ slot: 0, state: "done", url: "/generated/variant-0.png" },
      { slot: 1, state: "failed", reasonCode: "OAUTH_RATE_LIMITED" }],
  } }], true);
  await page.getByRole("button", { name: "실패한 칸만 다시 (1장)" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(observed.dryBodies.at(-1)?.slots).toEqual([1]);
  await page.getByRole("dialog").getByRole("button", { name: /실행 \(1단계\)/ }).click();
  await expect.poll(() => observed.submissionBodies.length).toBe(1);
  expect(observed.submissionBodies[0]?.targets).toEqual(["grok"]);
  expect(observed.submissionBodies[0]?.slots).toEqual([1]);
  expect(observed.submissionBodies[0]?.count).toBe(1);
  expect(observed.submissionBodies[0]?.expectedPlanHash).toBe("plan-retry-2");
});
