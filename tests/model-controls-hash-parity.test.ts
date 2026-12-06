import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The request hashes of a representative run must not move (bundle A preserves behavior; D10). Each case builds its step the way a run does - through `imageRequestParts` (the engine's
 * request builder, which goes through `selectImageOptions`), then `prepareNodeStep`, `hashStep`, `computeRequestHash` and
 * `buildRunPlan` - so the golden strings pin the whole request path, not a hand-made PreparedNodeStep. They were computed
 * once from the code as it stands; a change to what a provider is asked for turns this test red on purpose.
 *
 * fal is retired: the golden cases of the models the lane no longer has (gpt-image-2-5-flare, nano-banana-2) went with them. The one model it
 * still runs, seedream-5-5, has two golden requests that were computed before those models were deleted and did not move.
 *
 * Grok account (user decision 2026-10-16): the request keeps the quality a node holds and defaults to `medium`, the best xAI takes
 * for grok-imagine-image-2.0 (low/medium/auto; high is refused upstream and stays the app's own mapping onto 2.0 + upstream auto). No
 * Grok golden string moved for this: a node that saved high plans GROK_HIGH, one that saved nothing or `auto` plans what it always
 * planned, and the new node's own medium is the same request as that `auto` (LEGACY_GROK_BEFORE_AUTO_ONLY pins the two.
 *
 * GPT Image 2.6 exception (2026-11-05, user request): the OAuth render default moved from gpt-image-2 to gpt-image-2.6-sunburst, so the plans of OAuth image steps moved once; the step input hashes did not.
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-controls-hash-"));
process.env.IMGGEN2_CONFIG_DIR = DIR;
process.env.IMGGEN2_DB_PATH = join(DIR, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(DIR, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";

const { config } = await import("../config.ts");
config.storage.dbPath = join(DIR, "sessions.db");
config.storage.generatedDir = join(DIR, "generated");
config.storage.configDir = DIR;
const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
const { imageRequestParts } = await import("../lib/engine/request/imageBody.ts");
const { prepareNodeStep } = await import("../lib/engine/nodeStepPrepare.ts");
const { buildRunPlan, computeRequestHash, hashStep } = await import("../lib/engine/plan.ts");
const { pinLane } = await import("../lib/engine/lanePin.ts");
const { estimateStep } = await import("../lib/engine/estimate.ts");
const { WORKFLOW_SCHEMA_ID } = await import("../shared/index.ts");
const { seedGrokAuth } = await import("./_grokAuthFixture.ts");

after(() => rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

seedGrokAuth({ configDir: DIR });
// No provider is contacted: only the request path runs. The keys make the lanes' own admission checks pass.
const ctx = createTestRuntimeContext({ apiKey: "sk-hash-fixture", kieApiKey: "kie-hash-fixture", falPort: {} as never,
  grokAuthConfigDir: DIR, rootDir: process.cwd(), config: { ...config } });

const workflow = {
  schema: WORKFLOW_SCHEMA_ID, exposed: [],
  nodes: [{ id: "t", type: "text.input", typeVersion: 1, params: { prompt: "a quiet harbour" }, ui: { x: 0, y: 0 } },
    { id: "img", type: "image.generate", typeVersion: 1, params: {}, ui: { x: 100, y: 0 } }],
  edges: [{ from: { node: "t", port: "text" }, to: { node: "img", port: "prompt" }, index: 0 }],
} as never;

interface Golden { readonly inputHash: string; readonly requestHash: string; readonly planHash: string; }

/** The hashes of one request, built through the running request path. */
async function hashes(settings: Record<string, unknown>, references: string[] = []): Promise<Golden> {
  const parts = imageRequestParts({ ctx, workflow: workflow as never, node: (workflow as { nodes: unknown[] }).nodes[1] as never,
    sessionData: {}, resultFileOf: () => null, settings: settings as never, sessionId: null, references, elements: [], parentFromRun: false });
  const prepared = await prepareNodeStep(ctx, parts.bodyFor("a quiet harbour", false), { requestId: "req-golden" });
  assert.equal(prepared.ok, true, JSON.stringify(settings));
  assert.ok(prepared.ok);
  const step = prepared.step;
  const stepHashes = hashStep(step, "img", workflow as never);
  const lane = pinLane(ctx, { provider: step.provider, model: step.model, imageToolModel: step.imageToolModel });
  const requestHash = computeRequestHash(stepHashes.params, stepHashes.inputs, lane);
  const estimate = estimateStep(ctx, lane, { model: step.model, size: step.size, quality: step.quality, inputImages: step.inputImageCount });
  const built = buildRunPlan({ source: "graph", sessionId: null, graphVersion: null, mode: "node", targets: ["img"], spendCap: null,
    nodeId: "img", step, lane, reuse: "never", candidate: null, workflow: workflow as never, jobRequestId: "job", outputNodeId: "n_out",
    estimate, hashed: stepHashes });
  return { inputHash: stepHashes.inputHash, requestHash, planHash: built.plan.planHash };
}

/** The Grok node every Grok quality now plans as: grok-imagine-image-2.0, quality high, upstream auto. Unchanged by the decision. */
const GROK_HIGH: Golden = {
  inputHash: "b390f8e8ba40f21219f1e586ba36fb401e00323d7b358eaa27d54024bafe0975",
  requestHash: "cf18f81dda0fa4316d0e3c8f11d7b063d8b56e37e6518728058bcfa0ab55fb2d",
  planHash: "dda10f074f58378f8652abd7363bfbf62b6de1ce66f45d1560a0edeb6ac46a90",
};

/** Pre-decision hashes of the two Grok cases that moved: `quality auto` used to plan medium, and no quality took the panel's medium. */
const LEGACY_GROK_BEFORE_AUTO_ONLY: Readonly<Record<"auto" | "unset", Golden>> = {
  auto: { inputHash: "3de6b1810020ab30db51f3a43800a8f5d384f97c9f934df09f658a7fafb79ec1",
    requestHash: "bc90a66fee820ee052f4fd8038cbc19d2c5fbcca0b32446ecd78388ac491fae7",
    planHash: "5a014e7bb74d62dd0f3350495d1f1971aa26a553e38159f5aa8e956caeed1276" },
  unset: { inputHash: "9c8798f1256811b8d3136adbfadcc5bdb7ba0326ebc7cdefec2bcfbe4191bbaf",
    requestHash: "eb9d4347c492e511a1092afd787594238186525bdd1e1c5aa116cb13231f8766",
    planHash: "726af3a289430b5196984006a555cf1dfe094b96bd4da088d77d4b50aa307a2e" },
};

const ONE_PIXEL_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const cases: ReadonlyArray<{ readonly name: string; readonly settings: Record<string, unknown>; readonly references?: string[]; readonly golden: Golden }> = [
  // The subscription lane's reasoning default moved from medium to none:
  // a request that names medium still hashes exactly as the old default did, and only the unset case moves.
  { name: "oauth gpt-6-luna, quality high, format webp, moderation low, reasoning medium (the default before 2026-11-07)",
    settings: { provider: "oauth", model: "gpt-6-luna", quality: "high", size: "1024x1024", format: "webp", moderation: "low", reasoningEffort: "medium" },
    golden: { inputHash: "1cbf271a245a0d4f3b05be93cb467c9a73231bcbcc1ecf30b8e9e811964145f8",
      requestHash: "30aa8ad6610725fceef82760081e96e7ed6433d2db4058506a73cd7a4314f5fb",
      planHash: "269071abad4ec9b7a308084c5e58fb5ad9d69f2c4070d0ccef273edc5e12c208" } },
  { name: "oauth gpt-6-luna, quality high, format webp, moderation low, reasoning unset (default none)",
    settings: { provider: "oauth", model: "gpt-6-luna", quality: "high", size: "1024x1024", format: "webp", moderation: "low" },
    golden: { inputHash: "24eaf6f65cce93114be57f457ce2fd269be6353d01973665a61390ec2cb1236b",
      requestHash: "726c77960f1305f7e81b451e0303d76c89efb93d737fd36ddc2fdf1dd1e9e86f",
      planHash: "0bd7fb9a34a6bfef2712375943c713c0b01444b7787b0fd737ff52dffa2f508c" } },
  // The API-key lane's server default moved from low to medium, the effort the app always sent on it: a request that names low
  // still hashes exactly as the old default did, and only the unset case moves.
  { name: "api gpt-5.5 with the sunburst image tool model, quality xhigh, reasoning low (the server default before 2026-11-07)",
    settings: { provider: "api", model: "gpt-5.5", quality: "xhigh", size: "1024x1024", format: "png", moderation: "low", imageToolModel: "gpt-image-2.5-sunburst", reasoningEffort: "low" },
    golden: { inputHash: "11249195ec9a7506da92c8f4228afc194ebc45f8a80367e04aa4f5d9b49711e9",
      requestHash: "624ffaa7a7e9dfaaf7592cfb067e4f44a11e3e3d3841e6a99eba1bdf6c9d426e",
      planHash: "6b4a54befb8d735f3fdf61e5acb4e60f8e8e031acd1ee5aa624721808080fabe" } },
  { name: "api gpt-5.5 with the sunburst image tool model, quality xhigh, reasoning unset (default medium)",
    settings: { provider: "api", model: "gpt-5.5", quality: "xhigh", size: "1024x1024", format: "png", moderation: "low", imageToolModel: "gpt-image-2.5-sunburst" },
    golden: { inputHash: "4dcb5cf12dfad98006719ff18f0f7be74677ef41a0d332c5e008a6af44ea2de2",
      requestHash: "b9174a2baba1ca176748cd6b9b80284a6a8ea42f1a60749404abde20a128c8e9",
      planHash: "1a01542a164e15f929666d72e43276b417cb2962d9c3ea3b5d81a8d5eeffc745" } },
  { name: "grok grok-imagine-image-2.0, size grok:16:9:2k, quality auto, web search on",
    settings: { provider: "grok", model: "grok-imagine-image-2.0", size: "grok:16:9:2k", quality: "auto", webSearchEnabled: true },
    golden: LEGACY_GROK_BEFORE_AUTO_ONLY.auto },
  { name: "grok grok-imagine-image-2.0, quality medium (what a new Grok node holds), web search on",
    settings: { provider: "grok", model: "grok-imagine-image-2.0", size: "grok:16:9:2k", quality: "medium", webSearchEnabled: true },
    golden: LEGACY_GROK_BEFORE_AUTO_ONLY.auto },
  { name: "grok grok-imagine-image, quality not set (a graph saved before Grok nodes named their model)",
    settings: { provider: "grok", model: "grok-imagine-image", size: "grok:16:9:2k", webSearchEnabled: true },
    golden: LEGACY_GROK_BEFORE_AUTO_ONLY.unset },
  { name: "grok grok-imagine-image, quality high (a node saved with high keeps the 2.0 model and upstream auto)",
    settings: { provider: "grok", model: "grok-imagine-image", size: "grok:16:9:2k", quality: "high", webSearchEnabled: true },
    golden: GROK_HIGH },
  { name: "fal seedream-5-5, size fal:3:4:1.5K, png, no reference",
    settings: { provider: "fal", model: "seedream-5-5", size: "fal:3:4:1.5K", format: "png" },
    golden: { inputHash: "53c2d21effdf0c01cb27fad7a0acd130c227182021b3292080f63a2e9f4c098d",
      requestHash: "88a04be52094e43b276b953bdf886ec3699702b012a453b0e2c878f7b7a0625a",
      planHash: "39694decd3a14fa96eab015e493a31e1b93c56eff1f80f7bfde151176aad7f35" } },
  { name: "fal seedream-5-5, size fal:1:1:1K, png, one reference",
    settings: { provider: "fal", model: "seedream-5-5", size: "fal:1:1:1K", format: "png" }, references: [ONE_PIXEL_PNG],
    golden: { inputHash: "20a5dc77c35a270808ecae7226ae0379d6372b8e98dfca3ea5ff20f797439acd",
      requestHash: "7e2e9fc9a475a4338d3892ff14e9ed3a973c6a96d155a960a6ec6d006530bf41",
      planHash: "e99f00befae84323d4b0efd23b589a1b071a648003f98446d141589e67da22bf" } },
  { name: "kie gpt-image-2-5-sunburst-text-to-image at its own size",
    settings: { provider: "kie", model: "gpt-image-2-5-sunburst-text-to-image", size: "kie-sunburst:1:1:1K" },
    golden: { inputHash: "c11c8b351475276e1022a34e4bd3a4a97604ff2f33965234386b5e74b8dcf60d",
      requestHash: "853e30c7bbcb2c48f9456cde894c8e2fc48f48400cd9d8993e36d9b90d9ba31d",
      planHash: "35576a81919a82490ccd4fa7c4e04c32a6affd53efc9f0f2a546fcab204df5ca" } },
  { name: "nai nai-diffusion-5-full",
    settings: { provider: "nai", model: "nai-diffusion-5-full", size: "1024x1024" },
    golden: { inputHash: "a62c815240938b1d2308bf69fe40cd96359490c649cbf673b8f3921cee8a1c48",
      requestHash: "4fe6d337b2f81d9c719554f9864e4ee8010edd034dbb468586b1389d381f5fac",
      planHash: "89842e081b9cec8be779f19eb2c11c1a824f74b79a28bb48fac920c87e855dc1" } },
];

for (const { name, settings, references, golden } of cases) {
  test(`the request hashes are unchanged: ${name}`, async () => {
    const actual = await hashes(settings, references);
    assert.equal(actual.inputHash, golden.inputHash, "input hash");
    assert.equal(actual.requestHash, golden.requestHash, "request hash");
    assert.equal(actual.planHash, golden.planHash, "plan hash");
  });
}

test("two identical requests hash the same however often they are built", async () => {
  const a = await hashes(cases[0]!.settings);
  const b = await hashes(cases[0]!.settings);
  assert.deepEqual(b, a, "the hashes are a function of the request, not of when it was built");
});

test("a Grok node's own quality is what it plans, and the legacy hashes did not move", async () => {
  const grok = { provider: "grok", size: "grok:16:9:2k", webSearchEnabled: true };
  for (const [name, settings] of [["auto", { ...grok, model: "grok-imagine-image-2.0", quality: "auto" }], ["unset", { ...grok, model: "grok-imagine-image" }]] as const) {
    assert.deepEqual(await hashes(settings), LEGACY_GROK_BEFORE_AUTO_ONLY[name], `${name}: the hash is the one it always had`);
  }
  // Nothing is forced: the new node's own medium, the panel's medium on a node without one, and a saved high each plan themselves.
  const medium = await hashes({ ...grok, model: "grok-imagine-image-2.0", quality: "medium" });
  assert.deepEqual(medium, LEGACY_GROK_BEFORE_AUTO_ONLY.auto, "a new node's medium is the request the lane always sent for auto");
  assert.deepEqual(await hashes({ ...grok, model: "grok-imagine-image", quality: "medium" }), LEGACY_GROK_BEFORE_AUTO_ONLY.unset);
  assert.deepEqual(await hashes({ ...grok, model: "grok-imagine-image", quality: "high" }), GROK_HIGH);
  assert.notEqual(medium.planHash, GROK_HIGH.planHash, "and medium is not the high plan");
});
