import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

/**
 * I2: the server, not the screen, keeps a credit-billed path from opening without
 * the plan and confirmation. In a product build KIE (credits at the provider's own key) is refused on every image surface, fal runs only
 * through the plan routes (forms and graph nodes), and the generation pipeline refuses both before it prepares a request.
 * A screen rewrite cannot loosen this, and these tests are what notices if a refactor of the lane code does.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-i2-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { buildApp } = await import("../server.ts");
const { productLaneVerdict, assertProductLane } = await import("../lib/productBoundary.ts");
const { prepareImageExecution } = await import("../lib/providers/execution/index.ts");
const dbModule = await import("../lib/db.ts");

after(() => {
  dbModule.closeDb();
  rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

type Call = (path: string, body: unknown) => Promise<{ status: number; text: string; json: any }>;

async function withServer(distribution: "product" | "development", run: (call: Call) => Promise<void>): Promise<void> {
  const server = createServer(buildApp(createTestRuntimeContext({ config, distribution })));
  const base = await new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve("http://127.0.0.1:" + String((server.address() as { port: number }).port))));
  const call: Call = async (path, body) => {
    const response = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await response.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: response.status, text, json };
  };
  try { await run(call); } finally { await new Promise((resolve) => server.close(resolve)); }
}

const codeOf = (json: any): string | undefined => json?.code ?? json?.error?.code;
const product = { distribution: "product" as const };
const signedInToCloud = { distribution: "product" as const, cloudPort: {}, cloudSession: { loggedIn: () => true } };
const signedOutOfCloud = { distribution: "product" as const, cloudPort: {}, cloudSession: { loggedIn: () => false } };

test("the lane verdict: a product build runs the two subscriptions, opens credits only for a signed-in cloud session, and refuses every other image lane", () => {
  for (const lane of ["oauth", "grok", "auto", undefined, ""]) assert.equal(productLaneVerdict(product, lane, "image"), null, String(lane));
  const kie = productLaneVerdict(product, "kie", "image");
  assert.deepEqual([kie?.status, kie?.code], [409, "PRODUCT_LANE_UNAVAILABLE"]);
  assert.equal(productLaneVerdict(signedInToCloud, "kie", "image")?.code, "PRODUCT_LANE_UNAVAILABLE", "a cloud login does not open the KIE path");
  assert.equal(productLaneVerdict(product, "fal", "image")?.code, "PRODUCT_CREDIT_UNAVAILABLE", "no cloud, no credits");
  assert.equal(productLaneVerdict(signedOutOfCloud, "fal", "image")?.code, "PRODUCT_CREDIT_UNAVAILABLE", "a signed-out cloud session does not open credits either");
  assert.equal(productLaneVerdict(signedInToCloud, "fal", "image"), null);
  for (const lane of ["api", "grok-api", "gemini-api", "atlascloud", "minimax", "nai"]) assert.equal(productLaneVerdict(product, lane, "image")?.code, "PRODUCT_BYOK_UNAVAILABLE", lane);
  assert.equal(productLaneVerdict(product, "a-lane-added-later", "image")?.code, "PRODUCT_LANE_UNAVAILABLE", "an unknown lane is closed, not open");
  for (const lane of ["kie", "fal", "api", "a-lane-added-later"]) assert.equal(productLaneVerdict({ distribution: "development" }, lane, "image"), null, "development builds keep their paths: " + lane);
  assert.equal(productLaneVerdict(product, "fal", "video")?.code, "PRODUCT_CREDIT_UNAVAILABLE");
  assert.equal(productLaneVerdict(signedInToCloud, "fal", "video")?.code, "PRODUCT_CREDIT_UNAVAILABLE", "video credits stay closed even for a cloud login");
  assert.throws(() => assertProductLane(product, "kie", "image"), (error: Error & { status?: number; code?: string }) => error.status === 409 && error.code === "PRODUCT_LANE_UNAVAILABLE");
});

test("the execution path refuses a KIE or fal request in a product build before it prepares anything", async () => {
  const ctx = createTestRuntimeContext({ config, distribution: "product" });
  for (const [provider, code] of [["kie", "PRODUCT_LANE_UNAVAILABLE"], ["fal", "PRODUCT_CREDIT_UNAVAILABLE"]] as const) {
    await assert.rejects(
      prepareImageExecution(ctx, { provider, surface: "generate", prompt: "x" } as never),
      (error: Error & { status?: number; code?: string }) => error.status === 409 && error.code === code,
      provider,
    );
  }
});

test("a product server refuses KIE on /api/generate, /api/edit and the plan route, and fal on every classic surface", async () => {
  await withServer("product", async (call) => {
    const kieBody = { prompt: "x", provider: "kie" };
    for (const [path, body] of [["/api/generate", kieBody], ["/api/edit", { ...kieBody, image: "data:image/png;base64,AA==" }]] as const) {
      const refused = await call(path, body);
      assert.equal(refused.status, 409, path);
      assert.equal(codeOf(refused.json), "PRODUCT_LANE_UNAVAILABLE", path);
    }
    const planned = await call("/api/runs", { template: { id: "basic-image", version: 1, bindings: { prompt: "x", provider: "kie", model: "gpt-image-2-text-to-image" } }, requestId: "i2-kie-plan", dryRun: true });
    assert.equal(planned.status, 409);
    assert.equal(codeOf(planned.json), "PRODUCT_LANE_UNAVAILABLE", "a KIE plan is refused before it is priced, so no confirmation can ever offer it");
    const fal = await call("/api/generate", { prompt: "x", provider: "fal" });
    assert.equal(fal.status, 400);
    assert.equal(codeOf(fal.json), "FAL_SURFACE_UNSUPPORTED", "fal credits run from the plan routes only");
    const falEdit = await call("/api/edit", { prompt: "x", provider: "fal" });
    assert.equal(falEdit.status, 409);
    assert.equal(codeOf(falEdit.json), "PRODUCT_CREDIT_UNAVAILABLE");
    const falPlan = await call("/api/runs", { template: { id: "basic-image", version: 1, bindings: { prompt: "x", provider: "fal", model: "nano-banana-2", size: "fal:1:1:1K" } }, requestId: "i2-fal-plan", dryRun: true });
    assert.equal(falPlan.status, 409, "without a cloud login even the plan is closed");
    assert.equal(codeOf(falPlan.json), "PRODUCT_CREDIT_UNAVAILABLE");
  });
});

test("a product server never produces an image from the multimode surface with a credit lane (the stream answers with an error, no result)", async () => {
  await withServer("product", async (call) => {
    for (const provider of ["kie", "fal"]) {
      const answer = await call("/api/generate/multimode", { prompt: "x", provider });
      assert.equal(/^event: error$/m.test(answer.text), true, provider + ": " + answer.text.slice(0, 120));
      assert.equal(/^event: (done|result|image)/m.test(answer.text), false, provider);
    }
  });
});

test("a development server does not answer KIE with the product refusal (the development path is still there)", async () => {
  await withServer("development", async (call) => {
    const answer = await call("/api/generate", { prompt: "x", provider: "kie" });
    assert.notEqual(codeOf(answer.json), "PRODUCT_LANE_UNAVAILABLE");
  });
});
