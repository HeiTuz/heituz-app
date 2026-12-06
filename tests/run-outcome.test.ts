import assert from "node:assert/strict";
import { test } from "node:test";
import type { AttemptView, RunView, StepView } from "../shared/run/view.ts";
import { outcomeOfRun } from "../bin/lib/runOutcome.ts";

/**
 * `outcomeOfRun` over fake ledger views of a run with a prompt (MPW) step before its image steps: the image steps decide the
 * outcome, the MPW step is only a reference. Both `heituz run status` and `heituz workflow status` read it through this.
 */
const result = (nodeId: string, filename: string) => ({ nodeId, filename, sha256: "s", bytes: 1 });

function attempt(id: string, state: AttemptView["state"], files: Array<[string, string]> = [], extra: Partial<AttemptView> = {}): AttemptView {
  const results = files.map(([nodeId, filename]) => result(nodeId, filename));
  return { attemptId: id, number: 1, state, supersedes: null, provider: "p", model: "m", renderer: null, providerTaskId: null, stage: null, reasonCode: null, reason: null,
    requestHash: "h", reconcilable: false, result: results[0] ?? null, resultText: null, results, createdAt: 0, submittedAt: null, finishedAt: null, ...extra };
}

function step(nodeId: string, nodeType: string, state: StepView["state"], attempts: AttemptView[], extra: Partial<StepView> = {}): StepView {
  return { stepId: `step_${nodeId}`, ordinal: 0, nodeId, nodeType, requestId: null, disposition: "run", dependsOn: [], estimate: null, reasonCode: null, reason: null, state,
    inputHash: "i", reuse: { kind: "none" } as unknown as StepView["reuse"], resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts, ...extra };
}

function view(state: RunView["state"], steps: StepView[]): RunView {
  return { schema: "imggen2.run/1", runId: "run_1", requestId: "wf_1", sessionId: null, graphVersion: null, mode: "upstream", source: "graph", surface: null, state,
    createdAt: 0, updatedAt: 0, finishedAt: null, planHash: "p", provenance: null, summary: null, unchanged: [], spendCap: null, steps };
}

const eight = Array.from({ length: 8 }, (_, index): [string, string] => ["n_image", `g${index}.png`]);
const mpwDone = () => step("n_mpw", "mpw.enhance", "succeeded", [attempt("att_mpw", "succeeded")]);

test("an MPW step and eight images that all arrived is a success with the eight files, whatever step comes first", () => {
  const outcome = outcomeOfRun(view("succeeded", [mpwDone(), step("n_image", "image.generate", "succeeded", [attempt("att_img", "succeeded", eight)])]));
  assert.ok(outcome.kind === "succeeded");
  assert.equal(outcome.nodeId, "n_image");
  assert.equal(outcome.filename, "g0.png");
  assert.deepEqual(outcome.filenames, eight.map(([, filename]) => filename));
});

test("some images failing is a failure that still hands over the images that arrived", () => {
  const outcome = outcomeOfRun(view("failed", [
    mpwDone(),
    step("n_a", "image.generate", "succeeded", [attempt("att_a", "succeeded", [["n_a", "a.png"], ["n_a", "b.png"]])]),
    step("n_b", "image.generate", "failed", [attempt("att_b", "failed", [], { reasonCode: "PROVIDER_REJECTED", reason: "blocked" })]),
  ]));
  assert.deepEqual(outcome, { kind: "failed", code: "PROVIDER_REJECTED", reason: "blocked", stored: ["a.png", "b.png"] });
  // The failing step is named even when it comes before the succeeded one.
  const reversed = outcomeOfRun(view("failed", [
    mpwDone(),
    step("n_b", "image.generate", "failed", [attempt("att_b", "failed", [], { reasonCode: "PROVIDER_REJECTED", reason: "blocked" })]),
    step("n_a", "image.generate", "succeeded", [attempt("att_a", "succeeded", [["n_a", "a.png"]])]),
  ]));
  assert.deepEqual(reversed, { kind: "failed", code: "PROVIDER_REJECTED", reason: "blocked", stored: ["a.png"] });
});

test("a failed MPW step is the reason the skipped image step never ran", () => {
  const outcome = outcomeOfRun(view("failed", [
    step("n_mpw", "mpw.enhance", "failed", [attempt("att_mpw", "failed", [], { reasonCode: "MPW_ENGINE_FAILED", reason: "engine offline" })]),
    step("n_image", "image.generate", "skipped", [], { reasonCode: "UPSTREAM_FAILED", reason: "an earlier step failed" }),
  ]));
  assert.deepEqual(outcome, { kind: "failed", code: "MPW_ENGINE_FAILED", reason: "engine offline", stored: [] });
  // With no attempt on the prompt step either, the skipped image step still says why.
  const noAttempt = outcomeOfRun(view("failed", [
    step("n_mpw", "mpw.enhance", "failed", []),
    step("n_image", "image.generate", "skipped", [], { reasonCode: "UPSTREAM_FAILED", reason: "an earlier step failed" }),
  ]));
  assert.deepEqual(noAttempt, { kind: "failed", code: "UPSTREAM_FAILED", reason: "an earlier step failed", stored: [] });
});

test("a run still going, canceled, or in doubt keeps its kind with an MPW step in front", () => {
  const running = step("n_image", "image.generate", "accepted", [attempt("att_img", "accepted")]);
  assert.deepEqual(outcomeOfRun(view("running", [mpwDone(), running])), { kind: "in-progress" });
  const canceled = outcomeOfRun(view("canceled", [mpwDone(), step("n_image", "image.generate", "canceled", [attempt("att_img", "canceled", [], { reason: "stopped" })])]));
  assert.deepEqual(canceled, { kind: "canceled", reason: "stopped" });
  const doubt = outcomeOfRun(view("unknown", [mpwDone(), step("n_image", "image.generate", "unknown", [attempt("att_img", "unknown", [], { reason: "no answer" })])]));
  assert.deepEqual(doubt, { kind: "in-doubt", attemptId: "att_img", reason: "no answer" });
  // An MPW step that is itself in doubt blocks the image step: the run is in doubt and names that attempt.
  const mpwDoubt = outcomeOfRun(view("blocked_unknown", [
    step("n_mpw", "mpw.enhance", "unknown", [attempt("att_mpw", "unknown", [], { reason: "no answer" })]),
    step("n_image", "image.generate", "skipped", [], { reasonCode: "UPSTREAM_UNKNOWN" }),
  ]));
  assert.deepEqual(mpwDoubt, { kind: "in-doubt", attemptId: "att_mpw", reason: "no answer" });
});

test("a classic request, which has no prompt step, is read from all of its steps as before", () => {
  const outcome = outcomeOfRun(view("succeeded", [step("n_c", "classic.multimode", "succeeded", [attempt("att_c", "succeeded", [["n_c", "x.png"], ["n_c", "y.png"]])])]));
  assert.ok(outcome.kind === "succeeded");
  assert.deepEqual(outcome.filenames, ["x.png", "y.png"]);
});
