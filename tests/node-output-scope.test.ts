import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

test("selected and all targets are independent of needed, missing-only and changed policy", async () => {
  const ui = await loadUiModule<{ targets(nodes: unknown[], scope: string, policy: string): string[] }>(`
    import { scopedRunTargets } from "./ui/src/components/node-canvas/useConfirmedNodeBatchRun.ts";
    export const targets = scopedRunTargets;
  `);
  const node = (id: string, selected: boolean, status: string, imageUrl: string | null) =>
    ({ id, selected, type: "imageNode", data: { status, imageUrl } });
  const nodes = [node("ready", true, "ready", "/generated/ready.png"), node("changed", true, "stale", "/generated/old.png"),
    node("other", false, "empty", null)];
  assert.deepEqual(ui.targets(nodes, "selected", "needed"), ["ready", "changed"]);
  assert.deepEqual(ui.targets(nodes, "selected", "regenerate-all"), ["ready", "changed"]);
  assert.deepEqual(ui.targets(nodes, "all", "needed"), ["ready", "changed", "other"]);
  assert.deepEqual(ui.targets(nodes, "selected", "missing-only"), [], "a stale result is changed, not missing");
  assert.deepEqual(ui.targets(nodes, "all", "missing-only"), ["other"]);
  assert.deepEqual(ui.targets(nodes, "selected", "dirty"), ["ready", "changed"], "changed planning is not a missing-image filter");
});

test("review rows take cell outcomes and pair actual ledger settings with the exact output", async () => {
  const ui = await loadUiModule<{ review(id: string, data: unknown, runs: unknown[]): Array<Record<string, unknown>> }>(`
    import { reviewedOutputs } from "./ui/src/lib/nodeOutputReview.ts";
    export const review = reviewedOutputs;
  `);
  const cells = [{ slot: 0, state: "done", url: "/generated/a.png" }, { slot: 1, state: "failed", reasonCode: "OAUTH_RATE_LIMITED" },
    { slot: 2, state: "doubt" }];
  const steps = [
    { nodeId: "image", nodeType: "image.generate", dependsOn: ["parent"], estimate: { unit: "credits", amount: 2, source: "quote" },
      clientSnapshot: { request: { model: "real-model", size: "1024x1024" } },
      attempts: [{ state: "succeeded", result: { filename: "a.png" }, results: [] }] },
    { nodeId: "image", nodeType: "image.generate", dependsOn: [], estimate: null, clientSnapshot: null, attempts: [{ state: "failed", result: null, results: [] }] },
    { nodeId: "image", nodeType: "image.generate", dependsOn: [], estimate: null, clientSnapshot: null, attempts: [{ state: "unknown", result: null, results: [] }] },
  ];
  const rows = ui.review("image", { batchCells: cells, status: "error" }, [{ steps }]);
  assert.deepEqual(rows.map(row => [row.slot, row.state, row.url]), [[0, "done", "/generated/a.png"], [1, "failed", null], [2, "doubt", null]]);
  assert.deepEqual(rows[0]?.settings, { model: "real-model", size: "1024x1024" });
  assert.deepEqual((rows[0]?.step as { dependsOn: string[] }).dependsOn, ["parent"]);
  assert.equal(rows[1]?.step, null, "failed slot without a matching request is not guessed from another run");
  assert.equal(rows[2]?.step, null, "unknown slot has no inferred settings or charge");
  const legacy = ui.review("image", { batchImages: [{ url: "/generated/a.png" }, { url: "/generated/b.png" }] }, []);
  assert.deepEqual(legacy.map(row => row.url), ["/generated/a.png", "/generated/b.png"]);
});

test("review maps a failed retry only through its recorded run and slot mapping", async () => {
  const ui = await loadUiModule<{ review(id: string, data: unknown, runs: unknown[]): Array<Record<string, unknown>> }>(`
    import { reviewedOutputs } from "./ui/src/lib/nodeOutputReview.ts";
    export const review = reviewedOutputs;
  `);
  const attempt = { state: "failed", result: null, results: [] };
  const wrong = { ordinal: 0, nodeId: "image", nodeType: "image.generate", clientSnapshot: { request: { model: "wrong" } }, attempts: [attempt] };
  const correct = { ...wrong, clientSnapshot: { request: { model: "retry-model" } } };
  const cells = [{ slot: 0, state: "done", url: "/generated/original.png" }, { slot: 1, state: "failed" }];
  const data = { batchCells: cells, batchRetry: { requestId: "retry", slots: [1] } };
  const rows = ui.review("image", data, [{ requestId: "other", steps: [wrong] }, { requestId: "retry", steps: [correct] }]);
  assert.equal(rows[0]?.step, null, "no result evidence means no borrowed step");
  assert.deepEqual(rows[1]?.settings, { model: "retry-model" });
});
