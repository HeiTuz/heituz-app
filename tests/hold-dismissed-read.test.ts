import assert from "node:assert/strict";
import { test } from "node:test";
import { build, stop } from "esbuild";
import { fileURLToPath } from "node:url";
import type { AttemptView, RunView, StepView } from "../shared/run/view.ts";
import type { GraphNode } from "../ui/src/store/storeTypes.ts";

/**
 * How the app reads a request the user dismissed from the list of things to check: the ledger still says `unknown` (what happened is not
 * known), but nothing holds the node any more. It is not "doubt" (that blocks), and it is not "failed" (that says nothing was made).
 */

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) } });

interface Ui {
  applyLedgerRun: (node: GraphNode, run: RunView, id?: string) => GraphNode | null;
  stepOutcome: (step: StepView) => string;
  holdFromRun: (run: RunView) => unknown;
  templateHoldsOf: (runs: readonly RunView[]) => unknown[];
  runStepRows: (run: RunView) => ReadonlyArray<{ id: string; state: string; charge: { kind: string } | null }>;
  nodeBatchCells: (run: RunView, nodeId: string) => Array<{ slot: number; state: string }>;
  nodeBatchView: (run: RunView, nodeId: string) => { run: RunView } | null;
  retryPlanOf: (cells: Array<{ slot: number; state: string }>) => { slots: number[] };
}

async function bundledUi(): Promise<Ui> {
  try {
    const built = await build({
      stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)), contents: [
        "export { applyLedgerRun } from './ui/src/store/storeLedgerRuns.ts';",
        "export { stepOutcome } from './ui/src/lib/nodeRunPlan.ts';",
        "export { holdFromRun } from './ui/src/lib/nodeLedgerHold.ts';",
        "export { templateHoldsOf } from './ui/src/lib/templateHolds.ts';",
        "export { runStepRows } from './ui/src/lib/runStepsModel.ts';",
        "export { nodeBatchCells, nodeBatchView } from './ui/src/lib/nodeBatchView.ts';",
        "export { retryPlanOf } from './ui/src/lib/batchRetry.ts';",
      ].join("\n") },
      bundle: true, write: false, platform: "browser", format: "esm", logLevel: "silent",
      define: { "import.meta.env": '{"DEV":false,"PROD":true,"MODE":"production","BASE_URL":"/"}', "process.env.NODE_ENV": '"production"' },
    });
    return await import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].text).toString("base64"));
  } finally { await stop(); }
}

const ui = await bundledUi();

const attempt = (over: Partial<AttemptView> = {}): AttemptView => ({
  attemptId: "att_x", number: 1, state: "unknown", supersedes: null, provider: "grok", model: "grok-imagine-image-2.0", renderer: null,
  providerTaskId: null, stage: null, reasonCode: "GROK_UPSTREAM_ERROR", reason: null, requestHash: "h", reconcilable: false,
  result: null, results: [], resultText: null, createdAt: 1, submittedAt: 2, finishedAt: 3, billing: "subscription", ...over,
});
const step = (over: Partial<StepView> = {}): StepView => ({
  stepId: "stp_1", ordinal: 0, nodeId: "n1", nodeType: "image.generate", requestId: "req_1", disposition: "run", dependsOn: [], estimate: null, reasonCode: null, reason: null,
  state: "unknown", inputHash: "h", reuse: { policy: "never", candidate: null, applied: false }, reusedFromAttemptId: null, resultText: null, clientSnapshot: null, attempts: [attempt()], ...over,
});
const run = (steps: StepView[], over: Partial<RunView> = {}): RunView => ({
  schema: "imggen2.run/1", runId: "run_1", requestId: "req_1", sessionId: "s", graphVersion: 1, mode: "node", source: "graph", surface: null, state: "unknown",
  createdAt: 1, updatedAt: 2, finishedAt: null, planHash: "p", provenance: null, summary: null, unchanged: [], spendCap: null, steps, ...over,
});
const node = (data: Record<string, unknown> = {}): GraphNode => ({ id: "n1", type: "imageNode", position: { x: 0, y: 0 }, data: { status: "error", error: "old", ...data } } as unknown as GraphNode);
const dismissed = (over: Partial<AttemptView> = {}) => attempt({ dismissedAt: 5, ...over });

test("a step the user dismissed is neither in doubt nor failed", () => {
  assert.equal(ui.stepOutcome(step()), "doubt");
  assert.equal(ui.stepOutcome(step({ attempts: [dismissed()] })), "dismissed");
  assert.equal(ui.stepOutcome(step({ state: "accepted", attempts: [dismissed({ state: "accepted", stage: "resume-pending" })] })), "dismissed");
  assert.equal(ui.stepOutcome(step({ state: "accepted", attempts: [dismissed({ state: "accepted", stage: "resumed" })] })), "working", "a lookup that is running is work, dismissed or not");
  assert.equal(ui.stepOutcome(step({ state: "succeeded", attempts: [dismissed({ state: "succeeded" })] })), "done", "a result that arrived late is a result");
  assert.equal(ui.stepOutcome(step({ attempts: [attempt({ dismissedAt: null })] })), "doubt");
});

test("a node no longer shows the hold or the old error once its attempt is dismissed, and the same run held it before", () => {
  const held = run([step()]);
  assert.ok(ui.holdFromRun(held), "in doubt: the node is held");
  const gone = run([step({ attempts: [dismissed()] })]);
  assert.equal(ui.holdFromRun(gone), null);
  const adopted = ui.applyLedgerRun(node({ ledgerHold: { attemptId: "att_x" }, pendingRequestId: "req_1" }), gone)!;
  assert.equal(adopted.data.ledgerHold, null);
  assert.equal(adopted.data.status, "empty");
  assert.equal(adopted.data.error, undefined);
  assert.equal(adopted.data.pendingRequestId, null);
  const withImage = ui.applyLedgerRun(node({ imageUrl: "/generated/old.png" }), gone)!;
  assert.equal(withImage.data.status, "ready", "an image the node already had stays");
  assert.equal(withImage.data.imageUrl, "/generated/old.png");
  const stillHeld = ui.applyLedgerRun(node(), held)!;
  assert.equal((stillHeld.data.ledgerHold as { attemptId: string }).attemptId, "att_x", "and an undismissed one is held as before");
});

test("the create form's list does not show a dismissed run", () => {
  const imageStep = step({ nodeId: "image" });
  const form = (attempts: AttemptView[]) => run([{ ...imageStep, attempts }], { source: "template", provenance: { workflowHash: "w", template: { id: "basic-image", version: 1 }, bindings: { prompt: "p" } } as RunView["provenance"] });
  assert.equal(ui.templateHoldsOf([form([attempt()])]).length, 1);
  assert.equal(ui.templateHoldsOf([form([dismissed()])]).length, 0);
});

test("the step bar names a dismissed step and still says the cost is not known", () => {
  const rows = ui.runStepRows(run([step({ nodeId: "image", attempts: [dismissed()] })]));
  const image = rows.find((row) => row.id === "image")!;
  assert.equal(image.state, "dismissed");
  assert.equal(image.charge?.kind, "unknown", "closing a request from the list does not say it cost nothing");
});

test("a dismissed cell of a batch can be sent again, like a canceled one, and the batch is not read as in doubt", () => {
  const cells = ui.nodeBatchCells(run([step({ ordinal: 0, stepId: "a", attempts: [dismissed()] }), step({ ordinal: 1, stepId: "b", state: "succeeded", attempts: [attempt({ state: "succeeded", reasonCode: null, result: { nodeId: "o", filename: "f.png", sha256: "s", bytes: 1 } })] })]), "n1");
  assert.deepEqual(cells.map((cell) => cell.state), ["canceled", "done"]);
  assert.deepEqual(ui.retryPlanOf(cells).slots, [0]);
  const view = ui.nodeBatchView(run([step({ ordinal: 0, stepId: "a", attempts: [dismissed()] }), step({ ordinal: 1, stepId: "b", attempts: [attempt()] })]), "n1")!;
  assert.equal(view.run.state, "unknown", "one cell still in doubt keeps the node in doubt");
  const onlyDismissed = ui.nodeBatchView(run([step({ ordinal: 0, stepId: "a", attempts: [dismissed()] }), step({ ordinal: 1, stepId: "b", state: "succeeded", attempts: [attempt({ state: "succeeded", result: { nodeId: "o", filename: "f.png", sha256: "s", bytes: 1 } })] })]), "n1")!;
  assert.equal(onlyDismissed.run.state, "canceled");
});
