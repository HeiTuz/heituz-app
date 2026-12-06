import test from "node:test";
import assert from "node:assert/strict";
import { config } from "../config.ts";
import { createTestRuntimeContext } from "../lib/runtimeContext.ts";
import { buildLaneMap } from "../routes/models.ts";
import { resolveProviderOptions } from "../lib/providerOptions.ts";
import { kieTableProblem } from "../lib/cloud/kieTask.ts";
import { falSizeForModel, isFalSize, parseFalSize } from "../lib/fal/size.ts";
import { prepareNodeStep } from "../lib/engine/nodeStepPrepare.ts";
import { startRunServer } from "./_creditRunServer.ts";

/** fal is retired: with only a KIE key, the fal lane runs seedream-5-5 and nothing else. */

const deps = { detectAgyInstalled: async () => false, listComfyWorkflows: async () => [], probeComfyOrigins: async () => new Map() };

test("development with only a KIE key: the fal lane is ready and seedream-5-5, its one model, is executable", async () => {
  const ctx = createTestRuntimeContext({ kieApiKey: "kie-test-key", config });
  const fal = (await buildLaneMap(ctx, deps)).fal!;
  assert.equal(fal.status, "ready");
  assert.deepEqual(fal.models.image.map((m) => [m.id, m.executable !== false]), [["seedream-5-5", true]]);
});

test("resolveProviderOptions refuses a fal-only model and passes seedream-5-5", () => {
  const ctx = createTestRuntimeContext({ kieApiKey: "kie-test-key", config });
  const refused = resolveProviderOptions(ctx, { provider: "fal", rawModel: "gpt-image-2-6-flare", rawSize: "fal:1:1:1K" });
  assert.equal((refused as { code?: string }).code, "FAL_MODEL_INVALID");
  const ok = resolveProviderOptions(ctx, { provider: "fal", rawModel: "seedream-5-5", rawSize: "fal:1:1:1.5K" });
  assert.equal((ok as { code?: string }).code, undefined);
  assert.equal((ok as { model?: string }).model, "seedream-5-5");
});

test("without a model, the fal lane defaults to seedream-5-5 in lanes and options", async () => {
  const ctx = createTestRuntimeContext({ kieApiKey: "kie-test-key", config });
  assert.equal((await buildLaneMap(ctx, deps)).fal!.defaults.image, "seedream-5-5");
  const ok = resolveProviderOptions(ctx, { provider: "fal", rawSize: "fal:1:1:1K" });
  assert.equal((ok as { model?: string }).model, "seedream-5-5");
});

test("a seedream-5-5 size outside the KIE table is refused when planning", () => {
  const ctx = createTestRuntimeContext({ kieApiKey: "kie-test-key", config });
  for (const rawSize of ["fal:4:5:1K", "fal:16:1:1K", "fal:1:1:4K", "fal:5:4:1.5K"]) {
    assert.equal((resolveProviderOptions(ctx, { provider: "fal", rawModel: "seedream-5-5", rawSize }) as { code?: string }).code, "FAL_SIZE_INVALID", rawSize);
  }
});

test("a size is read by its form, whatever model it was made for; the model's table and the KIE table decide what runs", () => {
  for (const size of ["fal:20:9:1K", "fal:5:4:2K", "fal:19.5:9:4K", "1024x1024"]) {
    assert.notEqual(parseFalSize(size), null, size);
    assert.equal(isFalSize(size) || size === "1024x1024", true, size);
  }
  assert.deepEqual(parseFalSize("fal:20:9:1K"), { ratio: "20:9", tier: "1K" });
  assert.deepEqual(parseFalSize("1024x1024"), { ratio: "1:1", tier: "1K" });
  assert.equal(isFalSize("fal:1:1:9K"), false);
  // 5:4 is in the model's own table (it passes that check) but not in the KIE table: planning refuses it by code, it is not silently dropped.
  assert.deepEqual(falSizeForModel("seedream-5-5", "fal:5:4:1.5K"), { ratio: "5:4", tier: "1.5K" });
  assert.equal(falSizeForModel("seedream-5-5", "fal:20:9:1K"), null);
});

test("a stored node that names a retired fal model is refused when planning, and only the node that names it", async () => {
  const server = await startRunServer();
  try {
    const retired = server.graphOf("gpt-image-2-6-flare", "fal:1:1:1K");
    const refused = await server.post(retired("retired-plan", { dryRun: true }));
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.error.code, "FAL_MODEL_INVALID");
    const current = server.graphOf("seedream-5-5", "fal:1:1:1K");
    const shown = await server.post(current("current-plan", { dryRun: true }));
    assert.equal(shown.status, 200, JSON.stringify(shown.body));
    assert.equal(server.fake.posts.length, 0, "neither plan sent anything");
  } finally {
    await server.close();
  }
});

test("the KIE prompt length is checked on the prompt that is sent (element notes included), not on the typed one", async () => {
  const ctx = createTestRuntimeContext({ kieApiKey: "kie-test-key", config });
  const base = { prompt: "a".repeat(4990), provider: "fal", model: "seedream-5-5", size: "fal:1:1:1K", quality: "medium", format: "png" };
  const plain = await prepareNodeStep(ctx, base as never, { requestId: "len-plain" });
  assert.equal(plain.ok, true);
  const withNotes = await prepareNodeStep(ctx, { ...base, elementNotes: ["b".repeat(40)] } as never, { requestId: "len-notes" });
  assert.equal(withNotes.ok, false);
  assert.ok(!withNotes.ok && withNotes.rejection.status === 400 && (withNotes.rejection.body as { code?: string }).code === "FAL_INPUT_UNSUPPORTED");
});

test("kieTableProblem names format, prompt and reference limits", () => {
  assert.equal(kieTableProblem({ format: "png", prompt: "a red cup", imageCount: 10 }), null);
  assert.equal(kieTableProblem({ format: "jpeg" }), "input");
  assert.equal(kieTableProblem({ prompt: "cup" }), "input");
  assert.equal(kieTableProblem({ imageCount: 11 }), "input");
});

test("a signed-in product build refuses the fal-only default model as well", () => {
  const ctx = createTestRuntimeContext({ distribution: "product", config, cloudSession: { loggedIn: () => true } as never, cloudPort: {} as never });
  const refused = resolveProviderOptions(ctx, { provider: "fal", rawModel: "gpt-image-2-6-flare", rawSize: "fal:1:1:1K" });
  assert.equal((refused as { code?: string }).code, "FAL_MODEL_INVALID");
});
