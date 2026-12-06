import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RUN_PLAN_SCHEMA_ID, type RunPlan } from "../shared/run/index.ts";
import { sha256Bytes } from "../lib/engine/hash.ts";
import { saveNode } from "../lib/nodeStore.ts";
import { promoteSegment } from "../lib/segments/promote.ts";
import { segmentFolder } from "../lib/segments/storage.ts";
import { type EngineFixture } from "./_engineFixture.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { LAYERS_FIXTURE_MODELS, layerSidecarMeta, type LayersFixtureLane } from "./_layerFixture.ts";

const sourceBytes = await tinyPng("#5b4a2e");
export const SEGMENT_SOURCE_HASH = sha256Bytes(sourceBytes);
const LAYERS_REQUEST = "layers-1";

async function seedSegment(fx: EngineFixture, stem: string, color: string): Promise<string> {
  const index = Number(stem.slice(stem.lastIndexOf("_") + 1));
  const png = await tinyPng(color);
  const folder = segmentFolder(fx.generatedDir, SEGMENT_SOURCE_HASH);
  await mkdir(folder, { recursive: true });
  await writeFile(join(fx.generatedDir, "up.png"), sourceBytes);
  await writeFile(join(folder, `${index}.png`), png);
  await writeFile(join(folder, "manifest.json"), JSON.stringify({ sourceHash: SEGMENT_SOURCE_HASH, createdAt: "2026-11-13T00:00:00.000Z",
    segments: [{ index, file: `${index}.png`, name: "cut-out", width: 4, height: 4 }] }));
  await promoteSegment(fx.generatedDir, { source: "up.png", file: `segments/${SEGMENT_SOURCE_HASH}/${index}.png` });
  return sha256Bytes(png);
}

function recordLayers(fx: EngineFixture, results: Array<{ filename: string; sha256: string; bytes: number }>, lane: LayersFixtureLane): void {
  const [first, ...extraResults] = results;
  if (!first) return;
  const db = fx.core.db;
  const { createRun, transitionAttempt } = fx.modules.ledger;
  const plan: RunPlan = { schema: RUN_PLAN_SCHEMA_ID, source: "direct", surface: "layers", sessionId: null, graphVersion: null,
    mode: "node", targets: ["layers"], spendCap: null, upstreamReuse: null, unchanged: [], steps: [],
    summary: { run: 1, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } } };
  const { provider, model } = LAYERS_FIXTURE_MODELS[lane];
  const step = { id: "stp_layers", ordinal: 0, nodeId: "layers", nodeType: "image.layers", typeVersion: 1,
    inputHash: "", requestHash: "", reuse: { policy: "never" as const, candidate: null, applied: false } };
  const attemptId = "att_layers";
  createRun(db, { runId: "run_layers", requestId: LAYERS_REQUEST, fingerprint: LAYERS_REQUEST, plan, steps: [step],
    attempts: [{ id: attemptId, stepId: step.id, number: 1, supersedes: null, provider, model, renderer: null, billing: "credits",
      supportsReconcile: true, requestHash: "", inputHash: "", requestSnapshot: {}, outputNodeId: "layer-result", ownerPid: process.pid, ownerInstance: "fixture" }] });
  transitionAttempt(db, { attemptId, from: "planned", to: "submitting" });
  transitionAttempt(db, { attemptId, from: "submitting", to: "succeeded",
    patch: { resultFilename: first.filename, resultSha256: first.sha256, resultBytes: first.bytes, extraResults } });
}

/** Seed the same local evidence as layer commits and segment promotions, without a provider. */
export async function seedSplitOutputs(fx: EngineFixture, files: Readonly<Record<string, string>>, layerSource: string, lane: LayersFixtureLane = "kie"): Promise<Record<string, string>> {
  const shas: Record<string, string> = {};
  const layers: Array<{ filename: string; sha256: string; bytes: number }> = [];
  for (const [stem, color] of Object.entries(files)) {
    if (stem.startsWith(`seg_${SEGMENT_SOURCE_HASH}_`)) {
      shas[stem] = await seedSegment(fx, stem, color);
      continue;
    }
    const png = await tinyPng(color);
    const meta = { ...layerSidecarMeta(stem === "split-b" ? 1 : 0, layerSource, lane), requestId: LAYERS_REQUEST };
    const { filename } = await saveNode(fx.ctx.rootDir, { nodeId: stem, b64: png.toString("base64"), meta, generatedDir: fx.generatedDir });
    const published = await readFile(join(fx.generatedDir, filename));
    const sha256 = sha256Bytes(published);
    shas[stem] = sha256;
    layers.push({ filename, sha256, bytes: published.length });
  }
  recordLayers(fx, layers, lane);
  return shas;
}
