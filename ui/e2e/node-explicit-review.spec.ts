import { test, expect, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1cAAAAASUVORK5CYII=", "base64");
const estimate = { unit: "images", amount: 1, source: "subscription-image-count" };
type Body = Record<string, unknown>;

function planned(body: Body) {
  const targets = body.targets as string[];
  const ids = typeof body.count === "number" ? Array.from({ length: body.count }, () => targets[0]!) : targets;
  return { requestId: body.requestId, mode: body.mode, planHash: "frozen-node-plan",
    summary: { run: ids.length, reuse: 0, unchanged: 0, estimate: { byUnit: { images: ids.length }, spend: 0, unavailableSteps: 0 } },
    unchanged: [], spendCap: null,
    steps: ids.map((id, ordinal) => ({ stepId: `step_${ordinal}`, ordinal, nodeId: id, nodeType: "image.generate",
      requestId: `${String(body.requestId)}.${ordinal}`, disposition: "run", dependsOn: [],
      inputsFinal: true, inputHash: `hash_${id}`, estimate,
      lane: { provider: "grok", model: "grok-imagine-image-2.0", billing: "subscription" },
      reuse: { policy: "never", candidate: null, applied: false }, inputs: [] })),
  };
}

async function offline(page: Page, held = false) {
  const origin = String(test.info().project.use.baseURL);
  const nodes = [
    { id: "a", x: 0, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "first", n: 2,
      status: "ready", imageUrl: "/generated/variant-0.png",
      batchCells: [{ slot: 0, state: "done", url: "/generated/variant-0.png" },
        { slot: 1, state: "failed", reasonCode: "OAUTH_RATE_LIMITED" }],
      ...(held ? { ledgerHold: { requestId: "old", runId: "old", attemptId: "old-attempt", state: "unknown", reconcilable: true } } : {}) } },
    { id: "b", x: 500, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "second", status: "empty" } },
  ];
  const runEvidence = { requestId: "run-evidence", steps: [
    { stepId: "step_success", ordinal: 0, nodeId: "a", nodeType: "image.generate", dependsOn: ["step_prompt"], estimate,
      clientSnapshot: { request: { prompt: "first", provider: "grok", model: "grok-imagine-image-2.0", size: "1024x1024", quality: "high", format: "png" } },
      attempts: [{ state: "succeeded", result: { filename: "variant-0.png" }, results: [] }], state: "succeeded" },
    { stepId: "step_failed", ordinal: 1, nodeId: "a", nodeType: "image.generate", dependsOn: [], estimate: null,
      clientSnapshot: null, attempts: [{ state: "failed", result: null, results: [] }], state: "failed" },
  ] };
  const session = { id: "node-lane", title: "Node lane", graphVersion: 0, createdAt: 1, updatedAt: 1, nodes, edges: [] };
  const bodies: { dry: Body[]; submit: Body[] } = { dry: [], submit: [] };
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1"); localStorage.setItem("imggen2.activeSessionId", "node-lane");
  });
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route("**/api/sessions**", route => {
    if (route.request().method() === "PUT") return route.fulfill({ json: { ok: true, graphVersion: 1 } });
    return route.fulfill({ json: new URL(route.request().url()).pathname === "/api/sessions"
      ? { sessions: [{ ...session, nodeCount: nodes.length }] } : { session } });
  });
  await page.route("**/api/runs**", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { runs: held ? [] : [runEvidence] } });
    if (route.request().method() !== "POST") return route.abort();
    const body = route.request().postDataJSON() as Body;
    (body.dryRun === true ? bodies.dry : bodies.submit).push(body);
    return route.fulfill({ status: body.dryRun === true ? 200 : 202, json: planned(body) });
  });
  await page.route("**/generated/variant-*.png", route => route.fulfill({ contentType: "image/png", body: png }));
  await page.goto("/#node");
  return bodies;
}

/** The review panel starts folded at every width; its toggle opens it and it stays open across resizes. */
async function openReview(page: Page) {
  const toggle = page.locator(".node-output-review-panel__toggle");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

test("selected and all scopes retain target ids through plan and submit; output review stays independent", async ({ page }) => {
  const bodies = await offline(page);
  await openReview(page);
  const review = page.locator(".node-output-review").first();
  await expect(review).toBeVisible();
  await expect(review.locator(".node-output-review__body")).toBeVisible();
  expect(await review.locator(".node-output-review__body").evaluate(element => getComputedStyle(element).overflowY)).toBe("auto");
  await expect(review).toHaveAttribute("data-testid", "node-output-review");
  // The details name the run's evidence in words, not as ids: the model, the one earlier step it read, the estimate and how it settled.
  await expect(review).toContainText("모델: Grok Imagine Image 2.0");
  await expect(review).toContainText("상위 입력: 이전 단계 1개");
  await expect(review).toContainText("예상 비용: 이미지 1장(내 계정)");
  await expect(review).toContainText("정산 상태: 완료");
  await review.getByRole("checkbox", { name: "1번째 이미지 고르기" }).check();
  const download = page.waitForEvent("download");
  await review.getByRole("button", { name: "이 이미지 저장" }).click();
  expect((await download).suggestedFilename()).toBe("variant-0.png");
  const bar = page.locator(".node-run-bar");
  await bar.getByRole("combobox").first().selectOption("selected");
  await page.locator(".react-flow__node").nth(1).click();
  await bar.getByRole("combobox").nth(1).selectOption("needed");
  await bar.getByRole("button", { name: "실행", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(bodies.dry.at(-1)?.targets).toEqual(["b"]);
  expect(bodies.dry.at(-1)?.reuse).toBe("if-same-input");
  await page.getByRole("button", { name: "취소" }).click();
  expect(bodies.submit).toHaveLength(0);
  for (const theme of ["dark", "light"]) for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await page.locator(".react-flow__controls-fitview").click();
    await expect(review).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath(`node-review-${width}-${theme}.png`), fullPage: true });
  }
  await bar.getByRole("combobox").first().selectOption("all");
  await bar.getByRole("combobox").nth(1).selectOption("regenerate-all");
  await bar.getByRole("button", { name: "실행", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const plan = bodies.dry.at(-1)!;
  expect(plan.targets).toEqual(["a", "b"]);
  expect(plan.reuse).toBe("never");
  await page.getByRole("dialog").getByRole("button", { name: /실행 \(2단계\)/ }).click();
  await expect.poll(() => bodies.submit.length).toBe(1);
  expect(bodies.submit[0]?.targets).toEqual(plan.targets);
  expect(bodies.submit[0]?.upstreamReuse).toEqual(plan.upstreamReuse);
  expect(bodies.submit[0]?.expectedPlanHash).toBe("frozen-node-plan");
  await writeFile(test.info().outputPath("node-explicit-requests.json"), JSON.stringify(bodies, null, 2));
});

test("unknown hold disables failed-cell retry without a submission", async ({ page }) => {
  const bodies = await offline(page, true);
  await openReview(page);
  // Every button holds an empty live region of its own, so the hold note is the status that has words.
  await expect(page.locator(".node-output-review").first().getByRole("status").filter({ hasText: "결과 확인 필요" })).toBeVisible();
  await expect(page.getByRole("button", { name: /실패한 칸만 다시/ })).toBeDisabled();
  expect(bodies.submit).toHaveLength(0);
});
