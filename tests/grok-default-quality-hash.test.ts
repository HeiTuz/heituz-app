import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { withJobTrackingUi, type JobTrackingUiFixture } from "./_jobTrackingUiFixture.ts";

/**
 * The panel never starts at high. A Grok account node made now holds medium (the best xAI takes for grok-imagine-image-2.0) and names
 * that model; a node saved without a quality keeps the panel's value, so its plan is the one it always had. This builds the run
 * settings the way the app does (the real store, then the real `runSettingsOf`), with no quality ever saved in the browser, and plans
 * the node through the engine's request path (`imageRequestParts`, `prepareNodeStep`, `hashStep`, `computeRequestHash`, `buildRunPlan`).
 */

const DIR = mkdtempSync(join(tmpdir(), "imggen2-grok-default-hash-"));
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
const ctx = createTestRuntimeContext({ apiKey: "sk-hash-fixture", kieApiKey: "kie-hash-fixture", falPort: {} as never,
  grokAuthConfigDir: DIR, rootDir: process.cwd(), config: { ...config } });

interface Planned { readonly model: string; readonly quality: string | undefined; readonly inputHash: string; readonly requestHash: string; readonly planHash: string }

/** One image node planned the way a run plans it: `params` is what the saved graph holds for the node, `settings` is what the app sent. */
async function plan(params: Record<string, unknown>, settings: unknown): Promise<Planned> {
  const workflow = {
    schema: WORKFLOW_SCHEMA_ID, exposed: [],
    nodes: [{ id: "t", type: "text.input", typeVersion: 1, params: { prompt: "a quiet harbour" }, ui: { x: 0, y: 0 } },
      { id: "img", type: "image.generate", typeVersion: 1, params, ui: { x: 100, y: 0 } }],
    edges: [{ from: { node: "t", port: "text" }, to: { node: "img", port: "prompt" }, index: 0 }],
  } as never;
  const parts = imageRequestParts({ ctx, workflow, node: (workflow as { nodes: unknown[] }).nodes[1] as never, sessionData: {},
    resultFileOf: () => null, settings: settings as never, sessionId: null, references: [], elements: [], parentFromRun: false });
  const prepared = await prepareNodeStep(ctx, parts.bodyFor("a quiet harbour", false), { requestId: "req-golden" });
  assert.ok(prepared.ok, JSON.stringify(settings));
  const step = prepared.step;
  const stepHashes = hashStep(step, "img", workflow);
  const lane = pinLane(ctx, { provider: step.provider, model: step.model, imageToolModel: step.imageToolModel });
  const requestHash = computeRequestHash(stepHashes.params, stepHashes.inputs, lane);
  const estimate = estimateStep(ctx, lane, { model: step.model, size: step.size, quality: step.quality, inputImages: step.inputImageCount });
  const built = buildRunPlan({ source: "graph", sessionId: null, graphVersion: null, mode: "node", targets: ["img"], spendCap: null,
    nodeId: "img", step, lane, reuse: "never", candidate: null, workflow, jobRequestId: "job", outputNodeId: "n_out", estimate, hashed: stepHashes });
  return { model: step.model, quality: step.quality, inputHash: stepHashes.inputHash, requestHash, planHash: built.plan.planHash };
}

/** The app as a first-time browser has it: nothing saved, a lane picked, then the run settings the app builds from the panel. */
function settingsOf(f: JobTrackingUiFixture, provider: string, imageModel: string, size: string) {
  const store = f.runtime.useAppStore;
  store.getState().setProvider(provider as never);
  store.setState({ imageModel: imageModel as never, webSearchEnabled: true, videoModelSelected: false, graphNodes: [], graphEdges: [],
    getResolvedSize: () => size });
  const mpw = f.runtime.useMpwStore.getState();
  return f.runtime.runSettingsOf(store.getState(), { engine: mpw.engine, models: { ...mpw.models } }, size);
}

const OLD_GROK_NODE = { provider: "grok", model: "grok-imagine-image" };
const GROK_SIZE = "grok:16:9:2k";
/** The hashes a node without its own quality has always had: grok-imagine-image, the panel's medium, upstream medium. */
const LEGACY_OLD_GROK = { inputHash: "9c8798f1256811b8d3136adbfadcc5bdb7ba0326ebc7cdefec2bcfbe4191bbaf",
  requestHash: "eb9d4347c492e511a1092afd787594238186525bdd1e1c5aa116cb13231f8766",
  planHash: "726af3a289430b5196984006a555cf1dfe094b96bd4da088d77d4b50aa307a2e" };
/** The high golden: a saved high still picks the 2.0 model and goes upstream as auto (LEGACY_GROK_BEFORE_AUTO_ONLY.auto). */
const GROK_HIGH = { inputHash: "b390f8e8ba40f21219f1e586ba36fb401e00323d7b358eaa27d54024bafe0975",
  requestHash: "cf18f81dda0fa4316d0e3c8f11d7b063d8b56e37e6518728058bcfa0ab55fb2d",
  planHash: "dda10f074f58378f8652abd7363bfbf62b6de1ce66f45d1560a0edeb6ac46a90" };
/** The new node's own plan: grok-imagine-image-2.0 with upstream medium (the same request as the pre-decision `quality: auto`). */
const GROK_MEDIUM = { inputHash: "3de6b1810020ab30db51f3a43800a8f5d384f97c9f934df09f658a7fafb79ec1",
  requestHash: "bc90a66fee820ee052f4fd8038cbc19d2c5fbcca0b32446ecd78388ac491fae7",
  planHash: "5a014e7bb74d62dd0f3350495d1f1971aa26a553e38159f5aa8e956caeed1276" };

test("with no quality saved, a Grok node keeps the plan it always had; a new node plans 2.0/medium; an oauth node is as before", async () => {
  await withJobTrackingUi(async (f) => {
    assert.equal(f.runtime.loadGenerationDefaults().quality, undefined, "a first-time browser: no quality was ever saved");
    const grokSettings = settingsOf(f, "grok", "grok-imagine-image", GROK_SIZE);
    assert.equal(grokSettings.quality, "medium", "the panel does not start at high on the Grok lane");

    // 1. A node saved without a quality: no draft, so the panel's medium reaches it and its plan does not move.
    const old = await plan(OLD_GROK_NODE, grokSettings);
    assert.equal(old.model, "grok-imagine-image");
    assert.equal(old.quality, "medium");
    assert.deepEqual({ inputHash: old.inputHash, requestHash: old.requestHash, planHash: old.planHash }, LEGACY_OLD_GROK);
    assert.notEqual(old.planHash, GROK_HIGH.planHash);
    // A quality the panel holds is what such a node plans, as before; high still moves it onto the 2.0 model.
    assert.equal((await plan(OLD_GROK_NODE, { ...grokSettings, quality: "low" })).quality, "low");
    const legacyHigh = await plan(OLD_GROK_NODE, { ...grokSettings, quality: "high" });
    assert.deepEqual({ inputHash: legacyHigh.inputHash, requestHash: legacyHigh.requestHash, planHash: legacyHigh.planHash }, GROK_HIGH);
    assert.equal(legacyHigh.model, "grok-imagine-image-2.0");
    assert.equal(legacyHigh.quality, "high");

    // 2. A node made now on the Grok lane carries medium in its own draft, names the 2.0 model, and plans that.
    const made = f.runtime.useAppStore.getState().addRootNode();
    const madeNode = f.runtime.useAppStore.getState().graphNodes.find((node) => node.id === made)!.data;
    const draft = madeNode.workflowDraft;
    assert.equal(draft?.requestOptions?.quality, "medium");
    assert.equal(madeNode.model, "grok-imagine-image-2.0");
    const fresh = await plan({ provider: "grok", model: madeNode.model, workflowDraft: structuredClone(draft) }, grokSettings);
    assert.equal(fresh.quality, "medium");
    assert.equal(fresh.model, "grok-imagine-image-2.0");
    assert.deepEqual({ inputHash: fresh.inputHash, requestHash: fresh.requestHash, planHash: fresh.planHash }, GROK_MEDIUM);
    assert.equal(f.runtime.useAppStore.getState().quality, "medium", "making the node did not move the panel");

    // 3. An oauth node: no draft, the panel's medium, unchanged by any of this.
    const oauthSettings = settingsOf(f, "oauth", "gpt-6-luna", "1024x1024");
    assert.equal(oauthSettings.quality, "medium");
    const oauthId = f.runtime.useAppStore.getState().addRootNode();
    assert.equal(f.runtime.useAppStore.getState().graphNodes.find((node) => node.id === oauthId)!.data.workflowDraft, undefined);
    const oauth = await plan({ provider: "oauth", model: "gpt-6-luna" }, oauthSettings);
    assert.equal(oauth.model, "gpt-6-luna");
    assert.deepEqual(oauth, await plan({ provider: "oauth", model: "gpt-6-luna" }, { ...oauthSettings, quality: "medium" }));
    assert.equal(f.requests.length, 0);
  });
});
