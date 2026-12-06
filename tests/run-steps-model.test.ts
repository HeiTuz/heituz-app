import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
import { stripGraphForTemplate } from "../lib/nodeTemplateStore.ts";
import { canvasGraphToWorkflow } from "../shared/workflow/fromCanvas.ts";
import { portableTemplateGraph } from "../lib/nodeTemplateFile.ts";
import { chargeLabel, stateLabel, stepLabel } from "../ui/src/lib/runStepsLabels.ts";
import { mpwBypassed, promptNodeChip, runStepRows, stepWasReused, type RunStepRow } from "../ui/src/lib/runStepsModel.ts";
import type { RunView } from "../shared/run/view.ts";
import type { Locale } from "../ui/src/i18n/locale.ts";

// The store's error sentences come from the application's translator, which needs the whole store (and Vite's `import.meta.env`);
// the sentences are not what is read here, so the translator answers with the key.
mock.module(new URL("../ui/src/i18n/index.ts", import.meta.url).href, { namedExports: { t: (key: string) => key } });
const { patchPromptNodes } = await import("../ui/src/store/storeRunResults.ts");

/**
 * The form's step bar (P5b S8): each of the two steps is in one state, and once settled says what it used. Read from the ledger's
 * run view only. A step in doubt never says 0 or confirmed, a credits step is an estimate (the run view has no settled amount), and
 * the text MPW wrote is shown folded in the app and is in no export or metadata the app builds.
 */

type Json = Record<string, unknown>;
const REFINED = "REFINED-PROMPT-SENTINEL: a harbour at dusk, 35mm, soft rim light";
const estimate = (unit: string | null, amount: number | null) => ({ unit, amount, source: "test" });
const attempt = (state: string, over: Json = {}): Json => ({
  attemptId: `att_${state}`, number: 1, state, supersedes: null, provider: "oauth", model: "gpt-6-luna", renderer: null, providerTaskId: null, stage: null,
  reasonCode: null, reason: null, requestHash: "h", reconcilable: false, result: null, resultText: null, results: [], createdAt: 1, submittedAt: 2, finishedAt: null, ...over,
});
const step = (nodeId: "mpw" | "image", state: string, attempts: Json[], over: Json = {}): Json => ({
  stepId: `stp_${nodeId}`, ordinal: nodeId === "mpw" ? 0 : 1, nodeId, nodeType: nodeId === "mpw" ? "mpw.enhance" : "image.generate", requestId: `req_${nodeId}`, disposition: "run",
  dependsOn: [], estimate: nodeId === "mpw" ? estimate("text", 1) : estimate("images", 1), reasonCode: null, reason: null, state, inputHash: "i",
  reuse: { policy: "if-same-input", candidate: null, applied: false }, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts, ...over,
});
const run = (steps: Json[], bindings: Json = { prompt: "a harbour at dusk", mpwEnabled: true }): RunView => ({
  schema: "imggen2.run/1", runId: "run_1", requestId: "form_1", sessionId: null, graphVersion: null, mode: "upstream", source: "template", surface: null, state: "running",
  createdAt: 1, updatedAt: 1, finishedAt: null, planHash: "p", provenance: { workflowHash: "wf", template: { id: "basic-image", version: 1 }, bindings },
  summary: null, unchanged: [], spendCap: null, steps,
}) as unknown as RunView;

const mpwDone = (over: Json = {}) => step("mpw", "succeeded", [attempt("succeeded", { resultText: REFINED, finishedAt: 3 })], { resultText: REFINED, ...over });
const imageDone = (over: Json = {}) => step("image", "succeeded", [attempt("succeeded", { result: { nodeId: "n", filename: "a.png", sha256: "s", bytes: 1 }, results: [{ nodeId: "n", filename: "a.png", sha256: "s", bytes: 1 }], finishedAt: 5 })], over);
const rowsOf = (view: RunView): Record<string, RunStepRow> => Object.fromEntries(runStepRows(view).map((row) => [row.id, row]));

test("a run goes waiting, then running, then done, and the cost is said only once a step has settled", () => {
  const planned = rowsOf(run([step("mpw", "planned", []), step("image", "planned", [])]));
  assert.deepEqual([planned.mpw!.state, planned.image!.state], ["waiting", "waiting"]);
  assert.equal(planned.mpw!.charge, null);
  assert.equal(planned.image!.charge, null);

  const promptRunning = rowsOf(run([step("mpw", "submitting", [attempt("submitting")]), step("image", "planned", [])]));
  assert.deepEqual([promptRunning.mpw!.state, promptRunning.image!.state], ["running", "waiting"]);
  assert.equal(promptRunning.mpw!.charge, null, "nothing is claimed while it runs");

  const imageRunning = rowsOf(run([mpwDone(), step("image", "accepted", [attempt("accepted")])]));
  assert.deepEqual([imageRunning.mpw!.state, imageRunning.image!.state], ["done", "running"]);
  assert.deepEqual(imageRunning.mpw!.charge, { kind: "text", n: 1 });
  assert.equal(imageRunning.image!.charge, null);

  const finished = rowsOf(run([mpwDone(), imageDone()]));
  assert.deepEqual([finished.mpw!.state, finished.image!.state], ["done", "done"]);
  assert.deepEqual(finished.image!.charge, { kind: "subscription", n: 1 });
});

test("success: the images a call made are counted, and a multi-image call says how many", () => {
  const two = imageDone();
  (two.attempts as Json[])[0]!.results = [{ nodeId: "a", filename: "a.png", sha256: "s", bytes: 1 }, { nodeId: "b", filename: "b.png", sha256: "t", bytes: 1 }];
  assert.deepEqual(rowsOf(run([mpwDone(), two])).image!.charge, { kind: "subscription", n: 2 });
});

test("failure: a step that failed says so and claims no cost either way; the step after it was never sent", () => {
  const failed = rowsOf(run([step("mpw", "failed", [attempt("failed", { reasonCode: "MPW_FAILED" })]), step("image", "skipped", [], { reasonCode: "UPSTREAM_FAILED" })]));
  assert.deepEqual([failed.mpw!.state, failed.image!.state], ["failed", "skipped"]);
  assert.equal(failed.mpw!.charge, null);
  assert.equal(failed.image!.charge, null);
  const imageFailed = rowsOf(run([mpwDone(), step("image", "failed", [attempt("failed", { reasonCode: "PROVIDER_REJECTED" })])]));
  assert.equal(imageFailed.image!.state, "failed");
  assert.equal(imageFailed.image!.charge, null);
  const canceled = rowsOf(run([mpwDone(), step("image", "canceled", [attempt("canceled")])]));
  assert.equal(canceled.image!.state, "canceled");
  assert.equal(canceled.image!.charge, null);
});

test("unknown: an image step in doubt, or accepted and parked for a lookup, asks whether it was billed", () => {
  for (const image of [
    step("image", "unknown", [attempt("unknown", { reasonCode: "NETWORK_FAILED" })]),
    step("image", "accepted", [attempt("accepted", { stage: "resume-pending" })]),
  ]) {
    const rows = rowsOf(run([mpwDone(), image]));
    assert.equal(rows.image!.state, "unknown");
    assert.deepEqual(rows.image!.charge, { kind: "unknown" });
  }
  const promptUnknown = rowsOf(run([step("mpw", "unknown", [attempt("unknown")]), step("image", "skipped", [], { reasonCode: "UPSTREAM_UNKNOWN" })]));
  assert.equal(promptUnknown.mpw!.state, "unknown");
  assert.deepEqual(promptUnknown.mpw!.charge, { kind: "unknown" });
  assert.equal(promptUnknown.image!.charge, null, "a step that was held back says nothing about cost");
});

test("a step in doubt never says 0 or confirmed, in any language", () => {
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    const dictionary = JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), "utf8")) as Json;
    const t = (key: string, vars: Record<string, string | number> = {}) => {
      const found = key.split(".").reduce<unknown>((node, part) => (node as Json | undefined)?.[part], dictionary);
      assert.equal(typeof found, "string", `${locale} ${key}`);
      return (found as string).replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name]));
    };
    for (const view of [
      run([mpwDone(), step("image", "unknown", [attempt("unknown")])]),
      run([step("mpw", "unknown", [attempt("unknown")]), step("image", "skipped", [])]),
    ]) {
      const unknown = runStepRows(view).find((row) => row.state === "unknown")!;
      const said = `${stateLabel(t, unknown.state)} ${chargeLabel(t, unknown.charge!)}`;
      assert.doesNotMatch(said, /0|확정|confirm|确定|確定/i, `${locale}: ${said}`);
    }
    // The estimate of a credits step is worded as an estimate, not as a settled amount.
    const credits = runStepRows(run([mpwDone(), imageDone({ estimate: estimate("credits", 12) })])).find((row) => row.id === "image")!;
    assert.deepEqual(credits.charge, { kind: "creditsEstimated", n: 12 });
    assert.doesNotMatch(chargeLabel(t, credits.charge!, locale as Locale), /확정|confirm|确定|確定/i, locale);
    assert.match(chargeLabel(t, credits.charge!, locale as Locale), /12/, `${locale}: the estimate says its number`);
    assert.ok(stepLabel(t, "mpw") && stepLabel(t, "image"));
  }
});

test("bypass: with MPW off the plan has no prompt step, and the bar says it was bypassed at no cost", () => {
  const view = run([step("image", "submitting", [attempt("submitting")])], { prompt: "a harbour", mpwEnabled: false });
  assert.equal(mpwBypassed(view), true);
  const rows = rowsOf(view);
  assert.equal(rows.mpw!.state, "bypassed");
  assert.deepEqual(rows.mpw!.charge, { kind: "bypassed" });
  assert.equal(rows.mpw!.refinedPrompt, null);
  assert.equal(rows.image!.state, "running");
  assert.equal(mpwBypassed(run([mpwDone()], { mpwEnabled: true })), false);
});

test("reuse: a step that took an earlier result calls nothing and says so, and the earlier text can still be shown", () => {
  const reusedPrompt = mpwDone({ disposition: "reuse", reusedFromAttemptId: "att_old", reuse: { policy: "if-same-input", candidate: null, applied: true } });
  const reusedImage = step("image", "succeeded", [], { disposition: "reuse", reusedFromAttemptId: "att_old_image" });
  assert.equal(stepWasReused(reusedPrompt as never), true);
  const rows = rowsOf(run([reusedPrompt, reusedImage]));
  assert.deepEqual([rows.mpw!.state, rows.image!.state], ["done", "done"]);
  assert.deepEqual(rows.mpw!.charge, { kind: "reused" });
  assert.deepEqual(rows.image!.charge, { kind: "reused" });
  assert.equal(rows.mpw!.refinedPrompt, REFINED);
  assert.equal(stepWasReused(imageDone() as never), false);
});

test("the refined prompt is offered only for a prompt step that finished with a text", () => {
  assert.equal(rowsOf(run([mpwDone(), imageDone()])).mpw!.refinedPrompt, REFINED);
  assert.equal(rowsOf(run([step("mpw", "submitting", [attempt("submitting")]), step("image", "planned", [])])).mpw!.refinedPrompt, null);
  assert.equal(rowsOf(run([mpwDone({ resultText: "  " }), imageDone()])).mpw!.refinedPrompt, null);
  assert.equal(rowsOf(run([mpwDone(), imageDone()])).image!.refinedPrompt, null, "the image row never carries it");
});

test("a graph's prompt node wears one chip: bypassed when off, else what the last run did with it", () => {
  assert.equal(promptNodeChip({ mpwEnabled: false, workflowPhase: "ready" }), "bypassed");
  assert.equal(promptNodeChip({ mpwEnabled: false, authModelNode: true, workflowPhase: "ready", workflowOrigin: "run" }), "run", "an AI node is never bypassed");
  assert.equal(promptNodeChip({ workflowPhase: "ready", workflowOrigin: "run" }), "run");
  assert.equal(promptNodeChip({ workflowPhase: "ready", workflowOrigin: "reused" }), "reused");
  assert.equal(promptNodeChip({ workflowPhase: "preparing" }), null);
  assert.equal(promptNodeChip({ workflowPhase: "error" }), null);
  assert.equal(promptNodeChip({}), null);
});

test("what MPW wrote is in no template file or stored template, and the bar's rows carry it once, for the folded text", () => {
  // The template file is rebuilt from allowlists, and a stored template drops the run-state fields of a prompt node.
  const node = (id: string) => ({ id, type: "mpwNode", position: { x: 0, y: 0 }, data: { nodeType: "mpw", prompt: "", mpwEnabled: true, workflowOutput: REFINED, workflowPhase: "ready", workflowOrigin: "run" } });
  const graph = { nodes: [node("a")], edges: [] };
  assert.doesNotMatch(JSON.stringify(portableTemplateGraph(graph, "lenient")), /SENTINEL|workflowOutput|workflowOrigin|workflowPhase/);
  const stored = JSON.stringify(stripGraphForTemplate(graph as never, { preservePrompt: true, preserveProvider: true }));
  assert.doesNotMatch(stored, /SENTINEL|workflowOutput|workflowOrigin|workflowPhase/);
  // The exported workflow document carries inputs, never run state: the node's params are what it is, not what the last run did.
  const exported = canvasGraphToWorkflow({ nodes: [{ id: "a", x: 0, y: 0, type: "mpwNode", data: node("a").data }], edges: [] });
  assert.deepEqual(exported.nodes[0]!.params, { prompt: "", mpwEnabled: true });
  assert.doesNotMatch(JSON.stringify(exported), /SENTINEL|workflowOutput|workflowOrigin|workflowPhase/);
  // The rows carry the text once, in the field the folded section reads.
  const hits = JSON.stringify(runStepRows(run([mpwDone(), imageDone()]))).split("SENTINEL").length - 1;
  assert.equal(hits, 1);
});

test("a run writes onto the graph's prompt node what it did: the text, and whether the step ran or took an earlier result", () => {
  const node = { id: "mpw", type: "mpwNode", data: { nodeType: "mpw", prompt: "", mpwEnabled: true, workflowPhase: "error", workflowOrigin: "reused" } };
  const apply = (view: RunView) => {
    let state = { graphNodes: [node] } as never as { graphNodes: Array<{ data: Record<string, unknown> }> };
    patchPromptNodes((patch) => { state = { ...state, ...patch } as typeof state; }, () => state as never, view);
    return state.graphNodes[0]!.data;
  };
  const ran = apply(run([mpwDone(), imageDone()]));
  assert.deepEqual([ran.workflowPhase, ran.workflowOrigin, ran.workflowOutput], ["ready", "run", REFINED]);
  const reused = apply(run([mpwDone({ disposition: "reuse", reusedFromAttemptId: "old" }), imageDone()]));
  assert.deepEqual([reused.workflowPhase, reused.workflowOrigin], ["ready", "reused"]);
  const failed = apply(run([step("mpw", "failed", [attempt("failed", { reasonCode: "MPW_FAILED" })]), step("image", "skipped", [])]));
  assert.deepEqual([failed.workflowPhase, failed.workflowOrigin, failed.workflowOutput], ["error", undefined, ""], "a failed step keeps no origin");
});
