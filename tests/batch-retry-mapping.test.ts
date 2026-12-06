import assert from "node:assert/strict";
import { test } from "node:test";
import type { AttemptView, RunView, StepView } from "../shared/run/view.ts";
import type { GraphNode } from "../ui/src/store/storeTypes.ts";
import { build, stop } from "esbuild";
import { fileURLToPath } from "node:url";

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

/** The outcome nobody knows yet: reconcilable, so "check again" can still turn it into a result. */
const doubtStep = (ordinal: number): StepView =>
  step({ ordinal, stepId: `stp_doubt_${ordinal}`, state: "unknown",
    attempts: [attempt({ attemptId: `att_doubt_${ordinal}`, state: "unknown", reconcilable: true })] });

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

const BATCH_URLS = [
  "/generated/variant-0.png", "/generated/variant-1.png", "/generated/variant-20.png", "/generated/variant-3.png",
  "/generated/variant-4.png", "/generated/variant-21.png", "/generated/variant-6.png",
];

/** The 8 cells after the base batch landed: 0,1,3,4,6 done, 2 and 5 rate-limited, 7 refused. */
const baseNode = (): GraphNode => applyLedgerRun(batchNode(), baseRun(), "req-batch")!;

/** What markPending does for a per-cell retry: the retried slots go back to working and the run is remembered. */
const withPendingRetry = (node: GraphNode, jobId: string, requestId: string, slots: number[]): GraphNode => {
  const bySlot = new Set(slots);
  const cells = (node.data.batchCells ?? []).map((cell) => (bySlot.has(cell.slot)
    ? { ...cell, state: "working" as const, reasonCode: null, reason: null } : cell));
  return { ...node, data: { ...node.data, status: "pending", pendingRequestId: jobId, recoveryRequestId: jobId,
    batchCells: cells, batchRetry: { requestId, slots }, ledgerHold: null, error: undefined, errorInfo: null } };
};

/** A node the ledger left in doubt: no pending request, only the hold that names the run to look at. */
const heldNode = (node: GraphNode): GraphNode =>
  ({ ...node, data: { ...node.data, pendingRequestId: null, recoveryRequestId: null } });

const batchFields = (node: GraphNode) => ({
  batchCells: node.data.batchCells, batchImages: node.data.batchImages,
  batchTotal: node.data.batchTotal, batchRetry: node.data.batchRetry,
});

test("a retry with one cell done and one in doubt keeps the merged 8 cells and the batchRetry", () => {
  const withRetry = withPendingRetry(baseNode(), "req_0", "r2", [2, 5]);
  const retryRun = runView("r2", "unknown", [doneStep(0, 20), doubtStep(1)]);
  const data = applyLedgerRun(withRetry, retryRun, "req_0")!.data;

  assert.equal(data.batchCells?.length, 8, "the base cells survive the retry");
  assert.deepEqual(data.batchCells!.filter((cell) => cell.state === "done").map((cell) => [cell.slot, cell.url]), [
    [0, "/generated/variant-0.png"], [1, "/generated/variant-1.png"], [2, "/generated/variant-20.png"],
    [3, "/generated/variant-3.png"], [4, "/generated/variant-4.png"], [6, "/generated/variant-6.png"],
  ], "the five earlier results are kept and slot 2 takes the retried one");
  assert.equal(data.batchCells![5]!.state, "doubt", "the cell nobody knows about is shown in doubt");
  assert.deepEqual(data.batchRetry, { requestId: "r2", slots: [2, 5] }, "a retried cell still in doubt keeps the retry run");
  assert.equal(data.batchImages?.length, 6, "done cells only");
});

test("re-applying the same in-doubt ledger result is idempotent", () => {
  const first = applyLedgerRun(withPendingRetry(baseNode(), "req_0", "r2", [2, 5]),
    runView("r2", "unknown", [doneStep(0, 20), doubtStep(1)]), "req_0")!;
  assert.equal(first.data.batchRetry === null, false, "the first apply still follows the retry run");

  const second = applyLedgerRun(heldNode(first), runView("r2", "unknown", [doneStep(0, 20), doubtStep(1)]), first.data.ledgerHold!.requestId)!;
  const third = applyLedgerRun(heldNode(second), runView("r2", "unknown", [doneStep(0, 20), doubtStep(1)]), second.data.ledgerHold!.requestId)!;

  assert.deepEqual(batchFields(second), batchFields(first), "second apply changes nothing");
  assert.deepEqual(batchFields(third), batchFields(first), "third apply changes nothing");
  assert.equal(first.data.batchCells?.length, 8);
  assert.equal(first.data.batchImages?.length, 6);
  assert.equal(first.data.batchTotal, 8);
});

test("once the doubt clears, the retried cell lands on its slot and the batchRetry is dropped", () => {
  const inDoubt = applyLedgerRun(withPendingRetry(baseNode(), "req_0", "r2", [2, 5]),
    runView("r2", "unknown", [doneStep(0, 20), doubtStep(1)]), "req_0")!;
  const resolved = runView("r2", "succeeded", [doneStep(0, 20), doneStep(1, 21)]);
  const data = applyLedgerRun(heldNode(inDoubt), resolved, inDoubt.data.ledgerHold!.requestId)!.data;

  assert.equal(data.batchCells?.length, 8);
  assert.equal(data.batchCells!.filter((cell) => cell.state === "done").length, 7, "the recovered cell joins the six done cells");
  assert.equal(data.batchCells![5]!.state, "done");
  assert.equal(data.batchCells![5]!.url, "/generated/variant-21.png");
  assert.equal(data.batchCells![7]!.state, "failed", "the refused cell keeps its own outcome");
  assert.equal(data.batchCells![7]!.reasonCode, "MODERATION_REFUSED");
  assert.equal(data.batchRetry, null, "every retried cell settled: no retry run left to follow");
  assert.deepEqual(data.batchImages!.map((image) => image.url), BATCH_URLS);
});

test("a single-cell retry in doubt keeps its batchRetry, and the recovered cell lands on that slot", () => {
  const node = heldNode(applyLedgerRun(withPendingRetry(baseNode(), "req_0", "r2", [5]),
    runView("r2", "unknown", [doubtStep(0)]), "req_0")!);
  const inDoubt = node.data;
  assert.equal(inDoubt.batchCells?.length, 8, "the original eight cells are kept");
  assert.equal(inDoubt.batchCells![5]!.state, "doubt");
  assert.deepEqual(inDoubt.batchRetry, { requestId: "r2", slots: [5] }, "one cell in doubt is enough to keep the retry run");

  const data = applyLedgerRun(node, runView("r2", "succeeded", [doneStep(0, 21)]), node.data.ledgerHold!.requestId)!.data;
  assert.equal(data.batchCells?.length, 8);
  assert.equal(data.batchCells![5]!.state, "done");
  assert.equal(data.batchCells![5]!.url, "/generated/variant-21.png", "the recovered result lands on the retried slot");
  assert.equal(data.batchCells![7]!.reasonCode, "MODERATION_REFUSED");
  assert.equal(data.batchImages?.length, 6, "the five earlier images plus the recovered one");
  assert.equal(data.batchRetry, null);
});

test("a retry whose cells all failed again clears the batchRetry and keeps the base cells", () => {
  const withRetry = withPendingRetry(baseNode(), "req_0", "r2", [2, 5]);
  const retryRun = runView("r2", "failed", [failedStep(0, "OAUTH_RATE_LIMITED"), failedStep(1, "OAUTH_RATE_LIMITED")]);
  const data = applyLedgerRun(withRetry, retryRun, "req_0")!.data;

  assert.equal(data.batchRetry, null, "nothing is left to follow");
  assert.equal(data.batchCells?.length, 8, "the earlier cells survive a failed retry");
  assert.deepEqual(data.batchCells!.filter((cell) => cell.state !== "done").map((cell) => [cell.slot, cell.reasonCode]), [
    [2, "OAUTH_RATE_LIMITED"], [5, "OAUTH_RATE_LIMITED"], [7, "MODERATION_REFUSED"],
  ]);
  assert.equal(data.batchImages?.length, 5);
});

test("a working run that is not the retry run does not keep a stale batchRetry", () => {
  const withRetry = withPendingRetry(baseNode(), "req_0", "r2", [2, 5]);
  const otherRun = runView("r3", "running", [
    doneStep(0, 30), step({ ordinal: 1, stepId: "stp_other", requestId: "req_1", state: "accepted" }),
  ]);
  const data = applyLedgerRun(withRetry, otherRun, "req_0")!.data;

  assert.equal(data.batchRetry, null, "the remembered run is not the one the ledger answered with");
  assert.equal(data.batchCells?.length, 2, "the other run's own cells replace the old batch view");
});

test("a ledger answer for the request a lost submission waited on clears the guard; an answer for another request does not", () => {
  const guarded = (requestId: string): GraphNode => {
    const node = withPendingRetry(baseNode(), "req_0", "r2", [2, 5]);
    return { ...node, data: { ...node.data, runSubmission: { requestId, at: 1 } } };
  };
  const running = runView("r2", "running", [doneStep(0, 20), step({ ordinal: 1, stepId: "stp_w", state: "accepted" })]);
  assert.equal(applyLedgerRun(guarded("r2"), running, "req_0")!.data.runSubmission, null);
  assert.deepEqual(applyLedgerRun(guarded("r9"), running, "req_0")!.data.runSubmission, { requestId: "r9", at: 1 });
  // A run the node adopts nothing from (a plain running single step) still clears the guard that names it.
  const plain = { ...batchNode(), data: { ...batchNode().data, runSubmission: { requestId: "one", at: 1 } } } as GraphNode;
  const one = runView("one", "running", [step({ ordinal: 0, stepId: "stp_one", state: "accepted", requestId: "req-batch" })]);
  assert.equal(applyLedgerRun(plain, one, "req-batch")!.data.runSubmission, null);
});
