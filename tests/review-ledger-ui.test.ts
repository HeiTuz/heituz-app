import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startHarness, type Harness } from "./_multiRunHarness.ts";
import { postStepRespond } from "../ui/src/lib/api-runs.ts";
import { continueDialogModel, rejectDialogModel } from "../ui/src/lib/reviewDialogModel.ts";
import { REVIEW_RESTARTED_CODE, recentRestartedRun, reviewSubjectOf, stoppedByUser } from "../ui/src/lib/reviewHold.ts";
import { runStepRows } from "../ui/src/lib/runStepsModel.ts";
import { planOutcome } from "../ui/src/lib/runPlanDialogModel.ts";
import type { RunView } from "../shared/run/view.ts";

/**
 * A run that waits at a review step (P5b S13), built in the ledger the way the engine leaves it and read back through the real run
 * routes: what the UI's models make of the view the server sends, and that the answer the UI posts is the one the server takes, once.
 * No node type asks for the user yet (P5), so the run is made directly in the ledger; nothing reaches a provider.
 */

let h: Harness;
before(async () => { h = await startHarness("review-ledger"); });
after(async () => { await h.stop(); });
beforeEach(() => { h.reset(); });

const realFetch = globalThis.fetch;
before(() => {
  // The UI's api layer posts to a relative path; here it goes to the harness's server.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => realFetch(typeof input === "string" && input.startsWith("/") ? `${h.base}${input}` : input, init)) as typeof fetch;
});
after(() => { globalThis.fetch = realFetch; });

const EMPTY_SUMMARY = { run: 2, reuse: 0, unchanged: 0, estimate: { byUnit: { credits: 5 }, spend: 5, unavailableSteps: 0 } };

/** A gate waiting for the user, and behind it one image step billed in credits (5 credits). */
function waitingRun(tag: string) {
  const core = h.core();
  const reuse = { policy: "never" as const, candidate: null, applied: false };
  const lane = (provider: string, model: string, billing: string) => ({ provider, model, renderer: null, billing, supportsReconcile: false, supportsCancel: false });
  const planStep = (stepId: string, ordinal: number, nodeId: string, nodeType: string, dependsOn: string[], estimate: unknown, pinned: unknown) =>
    ({ stepId, ordinal, jobRequestId: `req_${tag}_${ordinal}`, disposition: "run", dependsOn, inputsFinal: true, outputNodeId: null, estimate, nodeId, nodeType, typeVersion: 1,
      inputHash: `ih_${nodeId}`, requestHash: `rh_${nodeId}`, inputs: [], lane: pinned, reuse });
  const gate = `stp_${tag}_gate`;
  const image = `stp_${tag}_image`;
  h.ledger.createRun(core.db, { runId: `run_${tag}`, requestId: `req_${tag}`, fingerprint: `fp_${tag}`,
    plan: { schema: "imggen2.run-plan/3", source: "template", sessionId: null, graphVersion: null, mode: "upstream", targets: ["image"], spendCap: null, unchanged: [], summary: EMPTY_SUMMARY,
      steps: [
        planStep(gate, 0, "gate", "review.gate", [], { unit: null, amount: null, source: "review" }, lane("user", "review", "none")),
        planStep(image, 1, "image", "image.generate", [gate], { unit: "credits", amount: 5, source: "fixture" }, lane("fal", "fal-test-model", "credits")),
      ] } as never,
    steps: [
      { id: gate, ordinal: 0, nodeId: "gate", nodeType: "review.gate", typeVersion: 1, inputHash: "ih_gate", requestHash: "rh_gate", reuse, jobRequestId: `req_${tag}_0` },
      { id: image, ordinal: 1, nodeId: "image", nodeType: "image.generate", typeVersion: 1, inputHash: "ih_image", requestHash: "rh_image", reuse, jobRequestId: `req_${tag}` },
    ],
    attempts: [
      { id: `att_${tag}_gate`, stepId: gate, number: 1, supersedes: null, provider: "user", model: "review", renderer: null, billing: "none", supportsReconcile: false,
        requestHash: "rh_gate", inputHash: "ih_gate", requestSnapshot: {}, outputNodeId: `n_${tag}_gate`, ownerPid: process.pid, ownerInstance: core.instanceId, ownerStartedAt: core.ownerStartedAt },
      { id: `att_${tag}_image`, stepId: image, number: 1, supersedes: null, provider: "fal", model: "fal-test-model", renderer: null, billing: "credits", supportsReconcile: false,
        requestHash: "rh_image", inputHash: "ih_image", requestSnapshot: {}, outputNodeId: `n_${tag}_image`, ownerPid: process.pid, ownerInstance: core.instanceId, ownerStartedAt: core.ownerStartedAt },
    ] } as never);
  return { runId: `run_${tag}`, requestId: `req_${tag}`, gate, waiting: core.awaitUser(`att_${tag}_gate`) };
}

const viewOf = (requestId: string): Promise<RunView> => h.get(`/api/runs/${requestId}`) as Promise<RunView>;
const labelOf = (step: { nodeId: string }): string => step.nodeId;
const credits = (available: number) => ({ available, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null } });

describe("a run that waits at a review step, read from the ledger", () => {
  it("shows on the step bar as waiting for a check, and names the step the answer goes to", async () => {
    const run = waitingRun("bar");
    const view = await viewOf(run.requestId);
    assert.equal(view.state, "awaiting_user");
    const rows = runStepRows(view);
    assert.deepEqual(rows.map((row) => [row.id, row.state]), [["mpw", "waiting"], ["image", "waiting"], ["review", "awaiting"]]);
    const subject = reviewSubjectOf(view)!;
    assert.equal(subject.stepId, run.gate);
    assert.equal(subject.runId, run.runId);
    assert.equal(subject.restarted, false);
    assert.equal(subject.source, "create");
    h.core().respondToGate(`att_bar_gate`, "reject");
    await run.waiting;
  });

  it("builds the question for \"continue\" from the steps still to be sent, with the credits they use", async () => {
    const run = waitingRun("ask");
    const view = await viewOf(run.requestId);
    const model = continueDialogModel(view, { labelOf, billingOf: () => "credits" }).plan!;
    assert.deepEqual(model.rows.map((row) => [row.label, row.kind, row.action]), [["image", "image", "run"]], "the review step itself is not part of what is left");
    assert.equal(model.totals.credits, 5);
    assert.equal(model.spendsCredits, true);
    assert.equal(model.needsSpendCap, false, "the run's own ceiling was set when it started");
    assert.equal(model.blocked, null);
    assert.deepEqual(planOutcome(model, false), { spendCap: null, dontAsk: false });
    assert.equal(rejectDialogModel().plan, null, "stopping sends nothing, so it shows no cost");
    h.core().respondToGate(`att_ask_gate`, "reject");
    await run.waiting;
  });

  it("blocks \"continue\" when the credits do not cover what is left, and judges nothing without a balance", async () => {
    const run = waitingRun("short");
    const view = await viewOf(run.requestId);
    const short = continueDialogModel(view, { labelOf, billingOf: () => "credits", signedIn: true, balance: credits(3) }).plan!;
    assert.equal(short.blocked, "insufficientCredits");
    assert.deepEqual(short.shortfall && { need: short.shortfall.need, have: short.shortfall.have }, { need: 5, have: 3 });
    assert.equal(planOutcome(short, false), null, "the continue button stays off");
    const enough = continueDialogModel(view, { labelOf, billingOf: () => "credits", signedIn: true, balance: credits(9) }).plan!;
    assert.deepEqual(enough.balance, { have: 9, after: 4 });
    assert.notEqual(planOutcome(enough, false), null);
    const unknown = continueDialogModel(view, { labelOf, billingOf: () => "credits" }).plan!;
    assert.equal(unknown.blocked, null, "no balance source: no verdict, and no zero");
    assert.equal(unknown.balance, null);
    assert.equal(continueDialogModel(view, { labelOf, billingOf: () => "credits", signedIn: false }).plan!.blocked, "signInRequired");
    h.core().respondToGate(`att_short_gate`, "reject");
    await run.waiting;
  });
});

describe("the answer the UI posts", () => {
  it("\"continue\" is taken once by the server, a second answer is refused with the code the UI reads, and the run goes on", async () => {
    const run = waitingRun("go");
    const answered = await postStepRespond(run.runId, run.gate, "approve");
    assert.equal(answered.decision, "approved");
    assert.equal(await run.waiting, "approved");
    assert.equal(reviewSubjectOf(answered.run!), null, "nothing waits any more");
    assert.deepEqual(runStepRows(answered.run!).map((row) => row.state), ["waiting", "waiting", "done"]);
    await assert.rejects(postStepRespond(run.runId, run.gate, "reject"), (error: Error & { code?: string; status?: number }) => error.code === "STEP_NOT_AWAITING_USER" && error.status === 409);
  });

  it("\"stop\" fails the review step as the user's own choice, and what reads it is skipped", async () => {
    const run = waitingRun("stop");
    const answered = await postStepRespond(run.requestId, run.gate, "reject");
    assert.equal(answered.decision, "rejected");
    assert.equal(await run.waiting, "rejected");
    assert.equal(stoppedByUser(answered.run!), true);
    assert.equal(runStepRows(answered.run!).find((row) => row.id === "review")!.state, "canceled", "stopped by the user, not a failure");
  });
});

describe("a restart while the step waited", () => {
  it("leaves a canceled review step that the UI reads as cut off, with nothing left to answer", async () => {
    const run = waitingRun("restart");
    // The process that owned the wait is gone: recovery (what a restart runs) cancels the step and fails what was never sent.
    h.core().db.prepare("UPDATE attempts SET owner_pid = 999999, owner_started_at = 1, owner_instance = 'gone' WHERE run_id = ?").run(run.runId);
    await h.core().recover();
    const view = await viewOf(run.requestId);
    const gate = view.steps.find((step) => step.nodeId === "gate")!;
    assert.equal(gate.state, "canceled");
    assert.equal(gate.attempts[0]!.reasonCode, REVIEW_RESTARTED_CODE);
    const subject = reviewSubjectOf(view)!;
    assert.equal(subject.restarted, true, "the row says the review was canceled");
    assert.equal(runStepRows(view).find((row) => row.id === "review")!.state, "canceled");
    assert.equal(stoppedByUser(view), false, "a restart is not the user's choice");
    await assert.rejects(postStepRespond(run.runId, run.gate, "approve"), (error: Error & { code?: string }) => error.code === "STEP_NOT_AWAITING_USER", "the same attempt is never brought back");
    // A window opened after the restart finds it by listing the ended runs, and it is new for as long as the cancel is.
    const ended = (await h.get("/api/runs?state=failed,canceled&limit=20") as { runs: RunView[] }).runs;
    assert.deepEqual(ended.map((entry) => entry.runId), [run.runId]);
    assert.equal(recentRestartedRun(ended, Date.now())?.runId, run.runId, "the ledger stamps the cancel, so the notice is recent");
    assert.equal(recentRestartedRun(ended, Date.now() + 60 * 60_000), null, "an hour later it is old news");
  });
});
