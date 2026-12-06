import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { withResultSizes } from "../lib/engine/resultSize.ts";
import type { RunView } from "../shared/run/index.ts";
import { build, stop } from "esbuild";
import { fileURLToPath } from "node:url";
import type { GraphNode } from "../ui/src/store/storeTypes.ts";

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) } });

async function bundledUi(): Promise<{ applyLedgerRun: (node: GraphNode, run: RunView, id?: string) => GraphNode | null; getPreviewWidth: (source: object) => number }> {
  try {
    const built = await build({
      stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)),
        contents: "export { applyLedgerRun } from './ui/src/store/storeLedgerRuns.ts'; export { getPreviewWidth } from './ui/src/lib/nodePreviewWidth.ts';" },
      bundle: true, write: false, platform: "browser", format: "esm", logLevel: "silent",
      define: { "import.meta.env": '{"DEV":false,"PROD":true,"MODE":"production","BASE_URL":"/"}', "process.env.NODE_ENV": '"production"' },
    });
    return await import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0]!.text).toString("base64"));
  } finally { await stop(); }
}

/** A reloaded node learns the real pixels of its result from the ledger answer, so its preview keeps the picture's shape. */

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 9, g: 80, b: 150 } } }).png().toBuffer();

function ledgerRun(filename: string): RunView {
  const result = { nodeId: "n_1", filename, sha256: "s", bytes: 3 };
  const attempt = { attemptId: "att_1", number: 1, state: "succeeded", supersedes: null, provider: "oauth", model: "m", renderer: null, providerTaskId: null,
    stage: null, reasonCode: null, reason: null, requestHash: "h", reconcilable: false, result, results: [result], resultText: null, createdAt: 1, submittedAt: 2, finishedAt: 3 };
  const step = { stepId: "stp_1", ordinal: 0, nodeId: "image", nodeType: "image.generate", state: "succeeded", inputHash: "h", requestId: "req_1", disposition: "run", dependsOn: [], estimate: null,
    reasonCode: null, reason: null, reuse: { policy: "never", candidate: null, applied: false }, reusedFromAttemptId: null, resultText: null,
    clientSnapshot: { request: { prompt: "p", size: "1024x1024" }, referenceDigests: [], mpw: [] }, attempts: [attempt] };
  return { schema: "imggen2.run/1", runId: "run_1", requestId: "req_1", sessionId: null, graphVersion: null, mode: "upstream", source: "graph", surface: null, state: "succeeded",
    createdAt: 1, updatedAt: 2, finishedAt: 3, planHash: "p", provenance: null, summary: null, unchanged: [], spendCap: null, steps: [step] } as unknown as RunView;
}

const { applyLedgerRun, getPreviewWidth } = await bundledUi();

const waiting = () => ({ id: "image", type: "image", position: { x: 0, y: 0 }, data: { status: "loading", size: "1024x1024", pendingRequestId: "req_1" } }) as unknown as GraphNode;

function batchRun(states: ("succeeded" | "planned" | "unknown" | "failed")[]): RunView {
  const base = ledgerRun("first.png"), source = base.steps[0]!, attempt = source.attempts[0]!;
  return { ...base, state: "running", steps: states.map((state, index) => ({ ...source, state, ordinal: index,
    requestId: `req_${index + 1}`, stepId: `step_${index}`, attempts: state === "planned" ? [] : [{ ...attempt,
      attemptId: `att_${index}`, state, result: state === "succeeded" ? { ...attempt.result!, nodeId: `out_${index}`, filename: `${index}.png` } : null }] })) };
}

test("a first completed variant leaves the node pending while the other seven are planned", () => {
  const node = applyLedgerRun(waiting(), batchRun(["succeeded", ...Array<"planned">(7).fill("planned")]), "req_1")!;
  assert.equal(node.data.status, "pending");
  assert.equal(node.data.pendingRequestId, "req_1");
  assert.equal(node.data.batchImages?.length, 1);
});

test("a later unknown variant is shown with its own hold and earlier results intact", () => {
  const node = applyLedgerRun(waiting(), batchRun(["succeeded", "unknown", "planned"]), "req_1")!;
  assert.equal(node.data.status, "error");
  assert.equal(node.data.ledgerHold?.attemptId, "att_1");
  // Each image keeps the prompt its request carried (U3c shows it under the slide when the images differ).
  assert.deepEqual(node.data.batchImages, [{ nodeId: "out_0", url: "/generated/0.png", prompt: "p" }]);
});

test("all eight stored variants remain available when the node finishes", () => {
  const node = applyLedgerRun(waiting(), batchRun(Array<"succeeded">(8).fill("succeeded")), "req_1")!;
  assert.equal(node.data.status, "ready");
  assert.equal(node.data.pendingRequestId, null);
  assert.equal(node.data.batchImages?.length, 8);
  assert.equal(node.data.batchImages?.[7]?.url, "/generated/7.png");
});

async function inDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-ledger-dims-"));
  try { await run(dir); } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

test("the ledger answer carries the sidecar's pixels, else the file header's, and nothing when neither exists", () => inDir(async (dir) => {
  await writeFile(join(dir, "side.png"), await png(8, 8));
  await writeFile(join(dir, "side.png.json"), JSON.stringify({ width: 300, height: 100 }));
  await writeFile(join(dir, "bare.png"), await png(64, 32));
  const sized = async (name: string) => (await withResultSizes(ledgerRun(name), dir))!.steps[0]!.attempts[0]!.result!;
  assert.deepEqual([(await sized("side.png")).width, (await sized("side.png")).height], [300, 100]);
  assert.deepEqual([(await sized("bare.png")).width, (await sized("bare.png")).height], [64, 32]);
  const missing = await sized("gone.png");
  assert.equal("width" in missing, false);
  assert.equal("height" in missing, false);
  assert.equal("width" in (await sized("../escape.png")), false);
}));

test("a reloaded node keeps the picture's real shape in its preview", () => inDir(async (dir) => {
  await writeFile(join(dir, "wide.png"), await png(200, 100));
  const sizedRun = (await withResultSizes(ledgerRun("wide.png"), dir))!;
  const node = applyLedgerRun(waiting(), sizedRun, "req_1")!;
  const data = node.data as { imageUrl: string; resultExecution: { result: { width?: number; height?: number } } };
  assert.deepEqual([data.resultExecution.result.width, data.resultExecution.result.height], [200, 100]);
  assert.equal(getPreviewWidth(data as never), 420);
  const unsized = applyLedgerRun(waiting(), ledgerRun("wide.png"), "req_1")!.data as { resultExecution: { result: { width?: number } } };
  assert.equal("width" in unsized.resultExecution.result, false);
}));

test("a node restored without a result snapshot still takes the real shape, and only while that image is shown", () => inDir(async (dir) => {
  await writeFile(join(dir, "wide.png"), await png(200, 100));
  const bare = (await withResultSizes(ledgerRun("wide.png"), dir))!;
  (bare.steps[0] as { clientSnapshot: unknown }).clientSnapshot = null;
  const data = applyLedgerRun(waiting(), bare, "req_1")!.data as { imageUrl: string; imagePixels?: { url: string; width: number; height: number }; resultExecution?: unknown };
  assert.equal(data.resultExecution, undefined);
  assert.deepEqual(data.imagePixels, { url: "/generated/wide.png", width: 200, height: 100 });
  assert.equal(getPreviewWidth({ ...data, size: "1024x1024" }), 420);
  assert.equal(getPreviewWidth({ ...data, size: "1024x1024", imageUrl: "/generated/other.png" }), 240, "a different image drops the old size");
  const unmeasured = (JSON.parse(JSON.stringify(ledgerRun("wide.png"))) as RunView);
  (unmeasured.steps[0] as { clientSnapshot: unknown }).clientSnapshot = null;
  assert.equal((applyLedgerRun(waiting(), unmeasured, "req_1")!.data as { imagePixels?: unknown }).imagePixels, undefined);
}));

test("the ledger answer names where this server found each stored file, and nothing for a file that is not there", () => inDir(async (dir) => {
  await writeFile(join(dir, "here.png"), await png(8, 8));
  const result = async (name: string) => (await withResultSizes(ledgerRun(name), dir))!.steps[0]!.attempts[0]!.result!;
  assert.equal((await result("here.png")).path, join(dir, "here.png"));
  assert.equal("path" in (await result("gone.png")), false);
  assert.equal("path" in (await result("../escape.png")), false);
  assert.equal("path" in ledgerRun("here.png").steps[0]!.attempts[0]!.result!, false, "a view read straight from the ledger has none");
}));

test("a node reloaded from the ledger does not keep the server's folder in its saved data", () => inDir(async (dir) => {
  await writeFile(join(dir, "wide.png"), await png(200, 100));
  const sizedRun = (await withResultSizes(ledgerRun("wide.png"), dir))!;
  assert.equal(sizedRun.steps[0]!.attempts[0]!.result!.path, join(dir, "wide.png"));
  const node = applyLedgerRun(waiting(), sizedRun, "req_1")!;
  assert.equal(JSON.stringify(node.data).includes(dir), false);
}));
