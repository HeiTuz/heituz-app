import { test, expect } from "@playwright/test";
import sharp from "sharp";
import { buildServerModelCapabilities } from "../../lib/modelCapabilities";
import { FAL_SEEDREAM55_NODE_MODEL as model } from "../../shared/workflow/legacyKieSeedream";
import { planBodyOf } from "./fixtures/flow/runPlans";
import { prepareFlowPage, serveCreditPlan, serveImageAccounts } from "./fixtures/flow";
import { installStylesAssets } from "./styles-assets";
import { startFlow } from "./_flowSteps";

const thumbnail = "/api/presets/feed/thumb/development.png";
const filename = "style-seedream-fixture.png";
const resultUrl = `/generated/${filename}`;
const publishedAt = "2026-11-29T00:00:00.000Z";
const preset = {
  id: "development-look", title: "따뜻한 톤", family: "portrait", date: "2026-11-29", slot: "lunch",
  publishedAt, cover: thumbnail, images: [thumbnail], prompt: "warm portrait",
  aspect: "4:5", modelLabel: "Seedream 5.5", source: { kind: "threads" },
};
const credits = 6;
const planHash = "styles-development-fixture";

test("개발판 스타일에서 Seedream을 선택하고 견적 확인 뒤 결과를 본다", async ({ page }, info) => {
  test.skip(process.env.IMGGEN2_E2E_DEV !== "1", "개발판 UI 빌드에서만 실행합니다.");
  const photo = await sharp({ create: { width: 160, height: 200, channels: 3, background: "#926a57" } }).png().toBuffer();
  const output = await sharp({ create: { width: 320, height: 180, channels: 3, background: "#ba8261" } }).png().toBuffer();
  const quotes: unknown[] = [];
  const submissions: unknown[] = [];
  const ledgerReads: string[] = [];
  const legacyCalls: string[] = [];
  let submittedId: string | null = null;
  await prepareFlowPage(page);
  await installStylesAssets(page);
  await serveImageAccounts(page, "chatgpt");
  await serveCreditPlan(page, "unavailable");
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: buildServerModelCapabilities(12) }));
  await page.route("**/api/models", (route) => route.fulfill({ json: { ok: true, lanes: {
    oauth: { status: "ready", models: { image: [{ id: "gpt-6-luna", label: "GPT-6.2 Luna" }], video: [] } },
    fal: { status: "ready", models: { image: [{ id: model, label: "Seedream 5.5" }], video: [] } },
  } } }));
  await page.route((url) => url.pathname === "/api/presets/feed", (route) => route.fulfill({ json: {
    ok: true, status: "ready", feedVersion: "0123456789abcdef", generatedAt: publishedAt,
    total: 1, families: [{ family: preset.family, count: 1 }], presets: [preset], nextCursor: null,
  } }));
  await page.route(`**${thumbnail}`, (route) => route.fulfill({ contentType: "image/png", body: photo }));
  await page.route(`**${resultUrl}`, (route) => route.fulfill({ contentType: "image/png", body: output }));
  await page.route(/\/api\/(generate|edit)(?:[/?]|$)/, (route) => {
    legacyCalls.push(route.request().url());
    return route.abort();
  });
  await page.route((url) => url.pathname === "/api/runs", (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      const requestId = new URL(request.url()).searchParams.get("requestId");
      if (!requestId) return route.fulfill({ json: { runs: [] } });
      ledgerReads.push(requestId);
      return route.fulfill({ json: { runs: requestId === submittedId ? [{
        requestId, state: "succeeded", steps: [{
          nodeId: "image", state: "succeeded", attempts: [{ result: { filename } }],
        }],
      }] : [] } });
    }
    expect(request.method()).toBe("POST");
    const body: unknown = request.postDataJSON();
    if (!body || typeof body !== "object" || !("requestId" in body) || typeof body.requestId !== "string") {
      throw new Error("실행 요청 ID 누락");
    }
    const plan = planBodyOf("firm", { requestId: body.requestId, targets: ["image"] }, { credits });
    const [step] = plan.steps;
    if (!step) throw new Error("이미지 견적 단계 누락");
    const json = { ...plan, planHash, steps: [{
      ...step, lane: { provider: "fal", model, billing: "credits" },
      estimate: { unit: "credits", amount: credits, source: "fal-price:fixture", basis: "exact" },
    }] };
    if ("dryRun" in body && body.dryRun === true) quotes.push(body);
    else {
      submissions.push(body);
      submittedId = body.requestId;
    }
    return route.fulfill({ json });
  });

  await page.goto("/#styles");
  await page.locator("#styles-photo-input").setInputFiles({ name: "fixture.png", mimeType: "image/png", buffer: photo });
  await expect(page.locator(".styles-studio__photo:not(.styles-studio__photo--add)")).toHaveCount(1);
  const modelLine = page.locator(".styles-studio__model-line");
  await modelLine.getByRole("button", { name: "바꾸기" }).click();
  const selector = page.locator("#styles-model-select");
  const flow = startFlow(page);
  await flow.select(selector.getByRole("combobox", { name: "생성 프로바이더" }), "크레딧 모델 (개발 키)");
  await flow.select(selector.getByRole("combobox", { name: "생성 모델" }), "Seedream 5.5");
  await expect(modelLine).toContainText("크레딧 모델 (개발 키)");
  await expect(modelLine).toContainText("Seedream 5.5");
  await expect(page.getByTestId("style-payer")).toContainText("크레딧");
  await page.getByLabel("종횡비", { exact: true }).selectOption("16:9");
  await page.screenshot({ path: info.outputPath("01-model.png"), animations: "disabled" });

  await page.getByTestId("style-apply").click();
  const dialog = page.getByRole("dialog").filter({ hasText: "6 크레딧" });
  const confirm = dialog.getByRole("button", { name: "6 크레딧으로 만들기" });
  await expect(confirm).toBeEnabled();
  await dialog.getByRole("button", { name: "자세히" }).click();
  await expect(dialog.getByText("개발용 견적", { exact: true })).toBeVisible();
  expect(quotes).toHaveLength(1);
  expect(submissions).toEqual([]);
  await page.screenshot({ path: info.outputPath("02-quote.png"), animations: "disabled" });
  await confirm.click();

  const candidate = page.getByTestId("style-candidate");
  await expect(candidate).toHaveCount(1);
  const rendered = page.locator(`img[src="${resultUrl}"]`).first();
  await expect(rendered).toBeVisible();
  await expect.poll(() => rendered.evaluate((img) => img instanceof HTMLImageElement && img.naturalWidth)).toBe(320);
  await expect(page.getByRole("button", { name: "기기에 저장", exact: true })).toBeVisible();
  expect(quotes).toHaveLength(2);
  expect(quotes[0]).toMatchObject({ requestId: submittedId, template: { bindings: {
    provider: "fal", model, size: "fal:16:9:1K", references: [expect.any(String)],
  } } });
  expect(quotes[1]).toEqual(quotes[0]);
  const quote = quotes[0];
  if (!quote || typeof quote !== "object" || !("template" in quote)) throw new Error("견적 입력 누락");
  expect(submissions).toEqual([{
    requestId: submittedId, expectedPlanHash: planHash, spendCap: credits, template: quote.template,
  }]);
  expect(ledgerReads).toEqual([submittedId]);
  expect(legacyCalls).toEqual([]);
  await page.screenshot({ path: info.outputPath("03-result.png"), animations: "disabled" });
});
