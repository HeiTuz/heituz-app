import assert from "node:assert/strict";
import { test } from "node:test";
import type { AttemptView, RunView, StepView } from "../shared/run/view.ts";
import type { GraphNode } from "../ui/src/store/storeTypes.ts";
import { build, stop } from "esbuild";
import { fileURLToPath } from "node:url";
import { mergeRetryCells, nodeBatchCells } from "../ui/src/lib/nodeBatchView.ts";

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) } });

async function bundledUi(): Promise<{ applyLedgerRun: (node: GraphNode, run: RunView, id?: string) => GraphNode | null }> {
  try {
    const built = await build({
      stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)),
        contents: "export { applyLedgerRun } from './ui/src/store/storeLedgerRuns.ts';" },
      bundle: true, write: false, platform: "browser", format: "esm", logLevel: "silent",
      define: { "import.meta.env": '{"DEV":false,"PROD":true,"MODE":"production","BASE_URL":"/"}', "process.env.NODE_ENV": '"production"' },
    });
    return await import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].text).toString("base64"));
  } finally { await stop(); }
}

const { applyLedgerRun } = await bundledUi();

const attempt = (over: Partial<AttemptView> = {}): AttemptView => ({
  attemptId: "att_x", number: 1, state: "succeeded", supersedes: null, provider: "oauth", model: "m", renderer: null,
  providerTaskId: null, stage: null, reasonCode: null, reason: null, requestHash: "h", reconcilable: false,
  result: null, results: [], resultText: null, createdAt: 1, submittedAt: 2, finishedAt: 3, ...over,
});

const step = (over: Partial<StepView>): StepView => ({
  stepId: `stp_${over.nodeId ?? "x"}_${over.ordinal ?? 0}`, ordinal: 0, nodeId: "grok", nodeType: "image.generate",
  requestId: null, disposition: "run", dependsOn: [], estimate: null, reasonCode: null, reason: null,
  state: "succeeded", inputHash: "h", reuse: { policy: "never", candidate: null, applied: false },
  reusedFromAttemptId: null, resultText: null, clientSnapshot: null, attempts: [], ...over,
});

const runView = (requestId: string, state: RunView["state"], steps: StepView[]): RunView =>
  ({ schema: "imggen2.run/1", runId: "run_1", requestId, sessionId: "session", graphVersion: 7, mode: "upstream",
    source: "graph", surface: null, state, createdAt: 1, updatedAt: 2, finishedAt: 3, planHash: "p",
    provenance: null, summary: null, unchanged: [], spendCap: null, steps });

const doneStep = (ordinal: number, index: number): StepView =>
  step({ ordinal, stepId: `stp_done_${ordinal}`, requestId: `req_${ordinal}`,
    attempts: [attempt({ attemptId: `att_${ordinal}`, result: { nodeId: `out_${index}`, filename: `variant-${index}.png`, sha256: "s", bytes: 3 } })] });

const failedStep = (ordinal: number, reasonCode: string): StepView =>
  step({ ordinal, stepId: `stp_fail_${ordinal}`, state: "failed",
    attempts: [attempt({ attemptId: `att_fail_${ordinal}`, state: "failed", reasonCode, reason: reasonCode })] });

/** 8-cell base run: slots 2 and 5 rate-limited, slot 7 moderation-refused, the rest succeeded. */
const baseRun = (): RunView => runView("r1", "failed", [
  doneStep(0, 0), doneStep(1, 1), failedStep(2, "OAUTH_RATE_LIMITED"), doneStep(3, 3), doneStep(4, 4),
  failedStep(5, "OAUTH_RATE_LIMITED"), doneStep(6, 6), failedStep(7, "MODERATION_REFUSED"),
]);

const batchNode = (): GraphNode => ({
  id: "grok", type: "imageNode", position: { x: 0, y: 0 },
  data: { clientId: "grok", serverNodeId: null, parentServerNodeId: null, prompt: "p", imageUrl: null,
    status: "pending", pendingRequestId: "req-batch", recoveryRequestId: "req-batch" },
} as unknown as GraphNode);

test("nodeBatchCells reads slots in ordinal order even when the steps arrive shuffled", () => {
  const shuffled = runView("r1", "running", [
    failedStep(2, "OAUTH_RATE_LIMITED"), doneStep(0, 0), failedStep(5, "OAUTH_RATE_LIMITED"), doneStep(1, 1),
    doneStep(4, 4), failedStep(7, "MODERATION_REFUSED"), doneStep(6, 6), doneStep(3, 3),
  ]);
  const cells = nodeBatchCells(shuffled, "grok");
  assert.deepEqual(cells.map((cell) => cell.slot), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(cells.filter((cell) => cell.state !== "done").map((cell) => [cell.slot, cell.state, cell.reasonCode]), [
    [2, "failed", "OAUTH_RATE_LIMITED"], [5, "failed", "OAUTH_RATE_LIMITED"], [7, "failed", "MODERATION_REFUSED"],
  ]);
  assert.equal(cells[0]!.url, "/generated/variant-0.png");
  assert.equal(cells[7]!.reasonCode, "MODERATION_REFUSED");
});

test("mergeRetryCells keeps base length, overwrites only the retried slots, and is idempotent", () => {
  const base = nodeBatchCells(baseRun(), "grok");
  const retryRun = runView("r2", "succeeded", [
    doneStep(0, 20), doneStep(1, 21),
  ]);
  const runCells = nodeBatchCells(retryRun, "grok");
  const merged = mergeRetryCells(base, [2, 5], runCells);
  assert.equal(merged.length, 8, "base length preserved");
  assert.deepEqual(merged.map((cell) => cell.slot), [0, 1, 2, 3, 4, 5, 6, 7], "slot numbers preserved");
  assert.equal(merged[2]!.state, "done");
  assert.equal(merged[2]!.url, "/generated/variant-20.png");
  assert.equal(merged[5]!.state, "done");
  assert.equal(merged[5]!.url, "/generated/variant-21.png");
  assert.equal(merged[7]!.reasonCode, "MODERATION_REFUSED", "non-retried failed cell untouched");
  assert.deepEqual(mergeRetryCells(base, [2, 5], runCells), merged, "idempotent on the same input");
});

test("mergeRetryCells leaves remaining slots on the base when the run has fewer cells than slots", () => {
  const base = nodeBatchCells(baseRun(), "grok");
  const retryRun = runView("r2", "failed", [failedStep(0, "GROK_RATE_LIMITED")]);
  const merged = mergeRetryCells(base, [2, 5], nodeBatchCells(retryRun, "grok"));
  assert.equal(merged.length, 8);
  assert.equal(merged[2]!.state, "failed");
  assert.equal(merged[2]!.reasonCode, "GROK_RATE_LIMITED");
  assert.equal(merged[5]!.state, "failed", "no run cell for this slot: base kept");
  assert.equal(merged[5]!.reasonCode, "OAUTH_RATE_LIMITED");
});

test("a retry run with two steps merges back into the 8-cell batch: 7 images, refused slot kept", () => {
  const base = batchNode();
  // First the base run lands, leaving slots 2, 5, 7 failed.
  const afterBase = applyLedgerRun(base, baseRun(), "req-batch")!;
  // markPending kept the cells and recorded the retry run.
  const withRetry = {
    ...afterBase, data: { ...afterBase.data, pendingRequestId: "req-batch-r2", recoveryRequestId: "req-batch-r2",
      batchRetry: { requestId: "r2", slots: [2, 5] } },
  };
  const retryRun = runView("r2", "succeeded", [doneStep(0, 20), doneStep(1, 21)]);
  const data = applyLedgerRun(withRetry, retryRun, "req-batch-r2")!.data;
  assert.equal(data.batchImages?.length, 7, "5 kept + 2 retried");
  assert.equal(data.batchTotal, 8);
  assert.deepEqual(data.batchCells!.map((cell) => [cell.slot, cell.state]), [
    [0, "done"], [1, "done"], [2, "done"], [3, "done"], [4, "done"], [5, "done"], [6, "done"], [7, "failed"],
  ]);
  assert.equal(data.batchCells![7]!.reasonCode, "MODERATION_REFUSED", "the refused cell keeps its reason");
  assert.equal(data.batchCells![2]!.url, "/generated/variant-20.png");
  assert.equal(data.batchCells![5]!.url, "/generated/variant-21.png");
  assert.equal(data.batchRetry, null, "retry run finished: batchRetry cleared");
  assert.deepEqual(data.batchImages!.map((image) => image.url), [
    "/generated/variant-0.png", "/generated/variant-1.png", "/generated/variant-20.png",
    "/generated/variant-3.png", "/generated/variant-4.png", "/generated/variant-21.png",
    "/generated/variant-6.png",
  ], "batchImages in slot order");
});

test("a retry run with one step still merges into the batch (nodeBatchView would return null)", () => {
  const base = applyLedgerRun(batchNode(), baseRun(), "req-batch")!;
  const withRetry = {
    ...base, data: { ...base.data, pendingRequestId: "req-batch-r2", recoveryRequestId: "req-batch-r2",
      batchRetry: { requestId: "r2", slots: [5] } },
  };
  const retryRun = runView("r2", "succeeded", [doneStep(0, 21)]);
  const data = applyLedgerRun(withRetry, retryRun, "req-batch-r2")!.data;
  assert.equal(data.batchImages?.length, 6, "5 base done + 1 retried");
  assert.equal(data.batchTotal, 8);
  assert.equal(data.batchCells![5]!.state, "done");
  assert.equal(data.batchCells![5]!.url, "/generated/variant-21.png");
  assert.equal(data.batchRetry, null);
});

test("a run whose request id does not match batchRetry replaces the batch view with its own cells", () => {
  const base = applyLedgerRun(batchNode(), baseRun(), "req-batch")!;
  const withRetry = { ...base, data: { ...base.data, batchRetry: { requestId: "r2", slots: [2, 5] } } };
  const otherRun = runView("r3", "succeeded", [doneStep(0, 30), doneStep(1, 31)]);
  const data = applyLedgerRun(withRetry, otherRun, "req-batch-r3")!.data;
  // Per the contract: without a matching batchRetry, a multi-step run's own cells replace the view.
  assert.deepEqual(data.batchCells!.map((cell) => [cell.slot, cell.state]), [[0, "done"], [1, "done"]]);
  assert.equal(data.batchCells![2], undefined, "unrelated run must not merge into old cells");
  assert.equal(data.batchRetry, null, "stale batchRetry cleared once a new run's cells take over");
  assert.equal(data.batchImages?.length, 2);
  assert.equal(data.batchTotal, 2);
});

test("a non-retry multi-step run still fills batchCells so failures stay visible after reload", () => {
  const data = applyLedgerRun(batchNode(), baseRun(), "req-batch")!.data;
  assert.equal(data.batchTotal, 8);
  assert.equal(data.batchCells?.length, 8);
  assert.deepEqual(data.batchCells!.filter((cell) => cell.state !== "done").map((cell) => [cell.slot, cell.reasonCode]), [
    [2, "OAUTH_RATE_LIMITED"], [5, "OAUTH_RATE_LIMITED"], [7, "MODERATION_REFUSED"],
  ]);
  assert.equal(data.batchImages?.length, 5);
});

test("a retry still working or in doubt keeps the merged cells and the five earlier images", () => {
  const base = applyLedgerRun(batchNode(), baseRun(), "req-batch")!;
  const withRetry = { ...base, data: { ...base.data, status: "pending" as const, pendingRequestId: "req_0", recoveryRequestId: "req_0",
    batchRetry: { requestId: "r2", slots: [2, 5] } } };
  const working = applyLedgerRun(withRetry, runView("r2", "running", [doneStep(0, 20), step({ ordinal: 1, stepId: "stp_w", state: "accepted" })]), "req_0")!.data;
  assert.equal(working.status, "pending");
  assert.equal(working.batchImages?.length, 6, "5 earlier + the one retried so far");
  assert.equal(working.batchTotal, 8);
  assert.deepEqual(working.batchRetry, { requestId: "r2", slots: [2, 5] }, "still following the retry run");
  assert.equal(working.batchCells![5]!.state, "working");
  const doubtStep = step({ ordinal: 1, stepId: "stp_d", state: "unknown", attempts: [attempt({ attemptId: "att_d", state: "unknown", reconcilable: true })] });
  const doubt = applyLedgerRun(withRetry, runView("r2", "unknown", [doneStep(0, 20), doubtStep]), "req_0")!.data;
  assert.equal(doubt.batchCells![5]!.state, "doubt");
  assert.equal(doubt.batchImages?.length, 6, "a cell in doubt does not drop the earlier results");
  // The mapping is kept while a retried cell is in doubt: "check again" may still settle it, and it has to land on its own slot.
  assert.deepEqual(doubt.batchRetry, { requestId: "r2", slots: [2, 5] });
});

test("a live-check run canceled after the first 429 shows the canceled cells, and they can be run again", async () => {
  const { retryPlanOf } = await import("../ui/src/lib/batchRetry.ts");
  const canceled = (ordinal: number) => step({ ordinal, stepId: `stp_c_${ordinal}`, state: "canceled" });
  const run = runView("r1", "failed", [failedStep(0, "GROK_RATE_LIMITED"), ...[1, 2, 3, 4, 5, 6, 7].map(canceled)]);
  const data = applyLedgerRun(batchNode(), run, "req-batch")!.data;
  assert.deepEqual(data.batchCells!.map((cell) => cell.state), ["failed", "canceled", "canceled", "canceled", "canceled", "canceled", "canceled", "canceled"]);
  assert.deepEqual(retryPlanOf(data.batchCells), { slots: [0, 1, 2, 3, 4, 5, 6, 7], excluded: [] });
});
