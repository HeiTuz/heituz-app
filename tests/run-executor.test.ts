import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { tinyPng } from "./_fakeProvider.ts";
import { RUN_PLAN_SCHEMA_ID, type RunPlan, type StepEstimate } from "../shared/index.ts";
import type { StepDriver } from "../lib/engine/core.ts";
import { RunExecutor, type ExecStepSpec, type ExecutorHooks, type StepRunner } from "../lib/engine/runExecutor.ts";
import { composeRunner } from "../lib/engine/stepRunner.ts";

/**
 * The scheduler on its own: hand-built runs in the real ledger, a runner that stands in for the provider.
 * `calls` counts what would have been sent. (The same behavior through HTTP and the real provider path
 * is in run-upstream-api.test.ts.)
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });
async function fixture(): Promise<EngineFixture> {
  const fx = await engineFixture();
  fixtures.push(fx);
  return fx;
}

const IMAGE: StepEstimate = { unit: "images", amount: 1, source: "test" };

interface Node { id: string; deps?: string[]; kind?: "image" | "gate"; estimate?: StepEstimate }

function buildRun(fx: EngineFixture, runId: string, nodes: Node[], over: { spendCap?: number | null } = {}) {
  const stepIds = new Map(nodes.map((node) => [node.id, `stp_${runId}_${node.id}`] as const));
  const attemptIds = new Map(nodes.map((node) => [node.id, `att_${runId}_${node.id}`] as const));
  const plan: RunPlan = { schema: RUN_PLAN_SCHEMA_ID, source: "graph", sessionId: `s_${runId}`, graphVersion: 1, mode: "upstream", targets: [nodes.at(-1)!.id],
    spendCap: over.spendCap ?? null, upstreamReuse: "if-same-input", unchanged: [], summary: { run: nodes.length, reuse: 0, unchanged: 0, estimate: { byUnit: {}, spend: 0, unavailableSteps: 0 } }, steps: [] };
  const reuse = { policy: "never" as const, candidate: null, applied: false };
  fx.modules.ledger.createRun(fx.core.db, {
    runId, requestId: `req_${runId}`, plan, fingerprint: `fp_${runId}`,
    steps: nodes.map((node, ordinal) => ({ id: stepIds.get(node.id)!, ordinal, nodeId: node.id, nodeType: node.kind === "gate" ? "review.gate" : "image.generate", typeVersion: 1,
      inputHash: `ih_${runId}_${node.id}`, requestHash: `rh_${runId}_${node.id}`, reuse, jobRequestId: `job_${runId}_${node.id}` })),
    attempts: nodes.map((node) => ({ id: attemptIds.get(node.id)!, stepId: stepIds.get(node.id)!, number: 1, supersedes: null, provider: node.kind === "gate" ? "user" : "oauth",
      model: node.kind === "gate" ? "review" : "m", renderer: null, billing: node.kind === "gate" ? "none" : "subscription", supportsReconcile: false,
      requestHash: `rh_${runId}_${node.id}`, inputHash: `ih_${runId}_${node.id}`, requestSnapshot: {}, outputNodeId: `n_out_${runId}_${node.id}`,
      ownerPid: process.pid, ownerInstance: fx.core.instanceId, ownerStartedAt: fx.core.ownerStartedAt })),
  });
  const specs: ExecStepSpec[] = nodes.map((node, ordinal) => ({ stepId: stepIds.get(node.id)!, attemptId: attemptIds.get(node.id)!, nodeId: node.id, ordinal,
    jobRequestId: `job_${runId}_${node.id}`, kind: node.kind ?? "image", dependsOn: (node.deps ?? []).map((dep) => stepIds.get(dep)!), estimate: node.estimate ?? IMAGE }));
  return { runId, specs, stepIds, attemptIds };
}

type Behavior = "success" | "reject" | "doubt" | { hold: Promise<void> };

/** A runner in place of the provider: the behavior of each node, a log of what was sent, and how many were in flight together. */
function scriptedRunner(fx: EngineFixture, png: Buffer, behaviors: Record<string, Behavior>, isCanceled: () => boolean = () => false) {
  const sent: string[] = [];
  let inFlight = 0, maxInFlight = 0;
  const runner: StepRunner = {
    async run(spec) {
      const behavior = behaviors[spec.nodeId] ?? "success";
      const driver: StepDriver = { async dispatch() {
        sent.push(spec.nodeId);
        inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (typeof behavior === "object") await behavior.hold;
          if (behavior === "reject") throw Object.assign(new Error("refused"), { status: 400, code: "invalid_value" });
          if (behavior === "doubt") throw Object.assign(new Error("connection dropped"), { code: "NETWORK_FAILED" });
          return { b64: png.toString("base64"), ext: "png", meta: { prompt: spec.nodeId, provider: "fake" } };
        } finally { inFlight -= 1; }
      } };
      await fx.core.drive({ attemptId: spec.attemptId, driver, signal: new AbortController().signal, isCanceled, generatedDir: fx.generatedDir });
    },
  };
  return { runner, sent, maxInFlight: () => maxInFlight };
}

const stateOf = (fx: EngineFixture, built: ReturnType<typeof buildRun>, node: string) =>
  fx.modules.ledger.listSteps(fx.core.db, built.runId).find((step) => step.id === built.stepIds.get(node))!;
const runState = (fx: EngineFixture, runId: string) => fx.modules.ledger.getRun(fx.core.db, runId)!.status;
const gateOpen = () => { let open!: () => void; const hold = new Promise<void>((resolve) => { open = resolve; }); return { hold, open }; };
const until = async (condition: () => boolean, what: string) => {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

test("independent branches run one at a time by default, and together when the limit allows; the join waits for both", async () => {
  const png = await tinyPng();
  for (const concurrency of [1, 2]) {
    const fx = await fixture();
    const built = buildRun(fx, `par${concurrency}`, [{ id: "p" }, { id: "q" }, { id: "j", deps: ["p", "q"] }]);
    const gate = gateOpen();
    const { runner, sent, maxInFlight } = scriptedRunner(fx, png, { p: { hold: gate.hold }, q: { hold: gate.hold } });
    const executor = new RunExecutor(fx.core, built.runId, built.specs, runner, { concurrency, spendCap: null });
    const done = executor.execute();
    await until(() => sent.length >= (concurrency === 1 ? 1 : 2), "the first calls");
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(sent.length, concurrency === 1 ? 1 : 2, `at most ${concurrency} in flight`);
    assert.equal(sent.includes("j"), false, "the join is not sent before both of its inputs exist");
    gate.open();
    await done;
    assert.deepEqual(sent, ["p", "q", "j"], "dispatch order is the plan's order");
    assert.equal(maxInFlight(), concurrency);
    assert.equal(runState(fx, built.runId), "succeeded");
  }
});

test("a failed step skips what reads it and leaves the other branch alone", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "fail", [{ id: "a" }, { id: "b", deps: ["a"] }, { id: "c" }, { id: "d", deps: ["b", "c"] }]);
  const { runner, sent } = scriptedRunner(fx, await tinyPng(), { a: "reject" });
  await new RunExecutor(fx.core, built.runId, built.specs, runner, { concurrency: 1, spendCap: null }).execute();
  assert.deepEqual(sent, ["a", "c"], "b and d were never sent");
  assert.deepEqual(["a", "b", "c", "d"].map((id) => stateOf(fx, built, id).status), ["failed", "skipped", "succeeded", "skipped"]);
  assert.equal(stateOf(fx, built, "b").reasonCode, "UPSTREAM_FAILED");
  assert.equal(stateOf(fx, built, "d").reasonCode, "UPSTREAM_FAILED", "a skipped step skips what reads it");
  assert.equal(runState(fx, built.runId), "failed");
});

test("a step in doubt stops the run: steps behind it are skipped as such, the others as blocked, nothing is resent", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "doubt", [{ id: "a" }, { id: "b", deps: ["a"] }, { id: "c" }, { id: "d", deps: ["b"] }]);
  const { runner, sent } = scriptedRunner(fx, await tinyPng(), { a: "doubt" });
  await new RunExecutor(fx.core, built.runId, built.specs, runner, { concurrency: 1, spendCap: null }).execute();
  assert.deepEqual(sent, ["a"]);
  assert.deepEqual(["a", "b", "c", "d"].map((id) => stateOf(fx, built, id).status), ["unknown", "skipped", "skipped", "skipped"]);
  assert.deepEqual(["b", "c", "d"].map((id) => stateOf(fx, built, id).reasonCode), ["UPSTREAM_UNKNOWN", "RUN_BLOCKED_UNKNOWN", "UPSTREAM_UNKNOWN"]);
  assert.equal(runState(fx, built.runId), "blocked_unknown");
  const attempts = fx.modules.ledger.listAttempts(fx.core.db, { runId: built.runId });
  assert.equal(attempts.filter((attempt) => attempt.submittedAt !== null).length, 1);
  assert.ok(attempts.filter((attempt) => attempt.status === "canceled").every((attempt) => attempt.submittedAt === null));
});

const onSubscription = (built: ReturnType<typeof buildRun>) => built.specs.map((spec) => ({ ...spec, billing: "subscription" as const }));

test("one doubt on a subscription lane with no spend cap lets the independent siblings go on; what reads it is skipped, it is never resent", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "subdoubt", [{ id: "a" }, { id: "b", deps: ["a"] }, { id: "c" }, { id: "d" }, { id: "e", deps: ["c"] }]);
  const { runner, sent } = scriptedRunner(fx, await tinyPng(), { a: "doubt" });
  await new RunExecutor(fx.core, built.runId, onSubscription(built), runner, { concurrency: 1, spendCap: null }).execute();
  assert.deepEqual(sent, ["a", "c", "d", "e"], "a is sent once; its independent siblings go on");
  assert.deepEqual(["a", "b", "c", "d", "e"].map((id) => stateOf(fx, built, id).status), ["unknown", "skipped", "succeeded", "succeeded", "succeeded"]);
  assert.equal(stateOf(fx, built, "b").reasonCode, "UPSTREAM_UNKNOWN");
  assert.equal(fx.modules.ledger.listSteps(fx.core.db, built.runId).filter((step) => step.reasonCode === "RUN_BLOCKED_UNKNOWN").length, 0);
  assert.notEqual(runState(fx, built.runId), "succeeded", "a run with a step in doubt never reads as a clean success");
});

test("a second doubt on a subscription lane stops the run as before", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "subdoubt2", [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
  const { runner, sent } = scriptedRunner(fx, await tinyPng(), { a: "doubt", b: "doubt" });
  await new RunExecutor(fx.core, built.runId, onSubscription(built), runner, { concurrency: 1, spendCap: null }).execute();
  assert.deepEqual(sent, ["a", "b"]);
  assert.deepEqual(["c", "d"].map((id) => stateOf(fx, built, id).reasonCode), ["RUN_BLOCKED_UNKNOWN", "RUN_BLOCKED_UNKNOWN"]);
  assert.equal(runState(fx, built.runId), "blocked_unknown");
});

test("the brake stays as it was for a run with a spend cap and for a lane billed otherwise", async () => {
  for (const [name, specsOf, spendCap] of [
    ["capped", onSubscription, 10],
    ["credits", (built: ReturnType<typeof buildRun>) => built.specs.map((spec) => ({ ...spec, billing: "credits" as const })), null],
  ] as const) {
    const fx = await fixture();
    const built = buildRun(fx, `brake_${name}`, [{ id: "a" }, { id: "c" }], { spendCap });
    const { runner, sent } = scriptedRunner(fx, await tinyPng(), { a: "doubt" });
    await new RunExecutor(fx.core, built.runId, specsOf(built), runner, { concurrency: 1, spendCap }).execute();
    assert.deepEqual(sent, ["a"], name);
    assert.equal(stateOf(fx, built, "c").reasonCode, "RUN_BLOCKED_UNKNOWN", name);
    assert.equal(runState(fx, built.runId), "blocked_unknown", name);
  }
});

test("with two in flight, a subscription sibling that ends in doubt does not stop the one being prepared", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "subdoubt3", [{ id: "a" }, { id: "b" }, { id: "c" }]);
  const gate = gateOpen();
  const { runner, sent } = scriptedRunner(fx, await tinyPng(), { a: "doubt", b: { hold: gate.hold } });
  const executor = new RunExecutor(fx.core, built.runId, onSubscription(built), runner, { concurrency: 2, spendCap: null });
  const done = executor.execute();
  await until(() => stateOf(fx, built, "a").status === "unknown" && sent.includes("b"), "a in doubt and b in flight");
  gate.open();
  await done;
  assert.deepEqual(sent, ["a", "b", "c"]);
  assert.deepEqual(["b", "c"].map((id) => stateOf(fx, built, id).status), ["succeeded", "succeeded"]);
});

test("a step in doubt while another is in flight: the one in flight finishes, nothing new starts", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "doubt2", [{ id: "a" }, { id: "b" }, { id: "c", deps: ["b"] }]);
  const gate = gateOpen();
  const { runner, sent } = scriptedRunner(fx, await tinyPng(), { a: "doubt", b: { hold: gate.hold } });
  const executor = new RunExecutor(fx.core, built.runId, built.specs, runner, { concurrency: 2, spendCap: null });
  const done = executor.execute();
  await until(() => stateOf(fx, built, "a").status === "unknown" && sent.includes("b"), "a in doubt and b in flight");
  gate.open();
  await done;
  assert.deepEqual(sent, ["a", "b"]);
  assert.equal(stateOf(fx, built, "b").status, "succeeded", "work that was already out is not thrown away");
  assert.equal(stateOf(fx, built, "c").reasonCode, "RUN_BLOCKED_UNKNOWN", "c reads b, which finished, but the run stopped submitting");
  assert.equal(runState(fx, built.runId), "blocked_unknown");
});

test("concurrency 2: a step still preparing when its sibling ends in doubt is not sent (the doubt check is made again right before the send)", async () => {
  const png = await tinyPng();
  const fx = await fixture();
  const built = buildRun(fx, "late-doubt", [{ id: "a" }, { id: "b" }, { id: "c", deps: ["b"] }], { spendCap: 5 });
  const sent: string[] = [];
  const prepared = gateOpen();
  const refusals: string[] = [];
  const runner: StepRunner = {
    async run(spec, control) {
      const doubtful = spec.nodeId === "a";
      if (!doubtful) {
        // b reads its inputs; while it does, a ends in doubt. Only then is b about to be sent.
        await prepared.hold;
        if (control && !control.mayProceed()) { refusals.push(spec.nodeId); return; }
      }
      const driver: StepDriver = { async dispatch() {
        sent.push(spec.nodeId);
        if (doubtful) throw Object.assign(new Error("connection dropped"), { code: "NETWORK_FAILED" });
        return { b64: png.toString("base64"), ext: "png", meta: { prompt: spec.nodeId, provider: "fake" } };
      } };
      await fx.core.drive({ attemptId: spec.attemptId, driver, signal: new AbortController().signal, isCanceled: () => false, generatedDir: fx.generatedDir });
      if (doubtful) prepared.open();
    },
  };
  const executor = new RunExecutor(fx.core, built.runId, built.specs, runner, { concurrency: 2, spendCap: 5 });
  await executor.execute();
  assert.deepEqual(sent, ["a"], "b was never sent although it was ready when the loop looked");
  assert.deepEqual(refusals, ["b"]);
  assert.deepEqual(["a", "b", "c"].map((id) => stateOf(fx, built, id).status), ["unknown", "skipped", "skipped"]);
  assert.deepEqual(["b", "c"].map((id) => stateOf(fx, built, id).reasonCode), ["RUN_BLOCKED_UNKNOWN", "RUN_BLOCKED_UNKNOWN"]);
  assert.equal(runState(fx, built.runId), "blocked_unknown");
  const attempts = fx.modules.ledger.listAttempts(fx.core.db, { runId: built.runId });
  assert.equal(attempts.filter((attempt) => attempt.submittedAt !== null).length, 1, "only the step that ended in doubt was ever submitted");
});

test("cancel: what was not sent is canceled at once; a result that arrives after the cancel is kept", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "cancel", [{ id: "a" }, { id: "b", deps: ["a"] }, { id: "c", deps: ["b"] }]);
  const gate = gateOpen();
  const aborted: string[] = [];
  const announced: string[] = [];
  const hooks: ExecutorHooks = { abortJob: (job) => { aborted.push(job); }, onStepNotSubmitted: (step, code) => { announced.push(`${step.nodeId}:${code}`); } };
  let executor!: RunExecutor;
  const { runner, sent } = scriptedRunner(fx, await tinyPng(), { a: { hold: gate.hold } }, () => executor.isCanceled);
  executor = new RunExecutor(fx.core, built.runId, built.specs, runner, { concurrency: 1, spendCap: null, hooks });
  const done = executor.execute();
  await until(() => sent.length === 1, "a to be in flight");
  executor.cancel();
  assert.deepEqual(["b", "c"].map((id) => stateOf(fx, built, id).status), ["canceled", "canceled"], "canceled before the executor looked again");
  assert.deepEqual(aborted, ["job_cancel_a"], "the step in flight is asked to stop");
  assert.deepEqual(announced.sort(), ["b:GENERATION_CANCELED", "c:GENERATION_CANCELED"]);
  gate.open(); // the provider had answered; stopping it did not reach it
  await done;
  assert.deepEqual(sent, ["a"]);
  const a = fx.modules.ledger.getAttempt(fx.core.db, built.attemptIds.get("a")!)!;
  assert.equal(a.status, "succeeded", "the result that was paid for is stored, not discarded");
  assert.equal(a.reasonCode, "CANCEL_AFTER_RESULT");
  await access(join(fx.generatedDir, a.resultFilename!));
  assert.equal(runState(fx, built.runId), "canceled");
});

test("the spend cap is checked again just before each step is sent, at the price of that moment", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "cap", [{ id: "a" }, { id: "b", deps: ["a"] }, { id: "c", deps: ["b"] }], { spendCap: 2 });
  const { runner, sent } = scriptedRunner(fx, await tinyPng(), {});
  // The plan priced every step at 1 (3 would already have been refused at planning if the cap were 2); b costs 2 by now.
  const repriced: StepRunner = { run: (spec) => runner.run(spec), estimate: (spec) => (spec.nodeId === "b" ? { unit: "credits", amount: 2, source: "moved" } : spec.estimate) };
  const announced: string[] = [];
  await new RunExecutor(fx.core, built.runId, built.specs, repriced, { concurrency: 1, spendCap: 2, hooks: { onStepNotSubmitted: (step, code) => { announced.push(`${step.nodeId}:${code}`); } } }).execute();
  assert.deepEqual(sent, ["a"], "a fit (1 of 2); b would have brought the run to 3");
  assert.equal(stateOf(fx, built, "b").status, "failed");
  assert.equal(fx.modules.ledger.getAttempt(fx.core.db, built.attemptIds.get("b")!)!.reasonCode, "SPEND_CAP_EXCEEDED");
  assert.equal(stateOf(fx, built, "c").reasonCode, "UPSTREAM_FAILED");
  assert.deepEqual(announced, ["b:SPEND_CAP_EXCEEDED", "c:UPSTREAM_FAILED"]);
});

test("a step that failed before it was sent gives its reserved price back; one refused after the send keeps it", async () => {
  const fx = await fixture();
  const png = await tinyPng();
  for (const [name, refuseAfterSend, expectedSent] of [["unsent", false, ["b"]], ["sent", true, []]] as const) {
    const built = buildRun(fx, `refund_${name}`, [{ id: "a" }, { id: "b" }], { spendCap: 1 });
    const { runner, sent } = scriptedRunner(fx, png, { a: "reject" });
    const failsFirst: StepRunner = { run: (spec) => (spec.nodeId === "a" && !refuseAfterSend
      ? Promise.resolve(void fx.core.failBeforeSubmission(spec.attemptId, new Error("inputs could not be read"))) : runner.run(spec)) };
    await new RunExecutor(fx.core, built.runId, built.specs, failsFirst, { concurrency: 1, spendCap: 1 }).execute();
    assert.deepEqual(sent.filter((id) => id === "b"), expectedSent, name);
  }
});

test("a step with no estimate does not fit a cap", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "capnone", [{ id: "a", estimate: { unit: null, amount: null, source: "unavailable:no-price-source-for-lane" } }]);
  const { runner, sent } = scriptedRunner(fx, await tinyPng(), {});
  await new RunExecutor(fx.core, built.runId, built.specs, runner, { concurrency: 1, spendCap: 10 }).execute();
  assert.deepEqual(sent, []);
  assert.equal(fx.modules.ledger.getAttempt(fx.core.db, built.attemptIds.get("a")!)!.reasonCode, "SPEND_ESTIMATE_UNAVAILABLE");
  assert.equal(runState(fx, built.runId), "failed");
});

test("a runner that returns without sending anything does not make the scheduler spin: the step fails as not started", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "idle", [{ id: "a" }, { id: "b", deps: ["a"] }]);
  const idle: StepRunner = { run: async () => undefined };
  await new RunExecutor(fx.core, built.runId, built.specs, idle, { concurrency: 1, spendCap: null }).execute();
  assert.equal(fx.modules.ledger.getAttempt(fx.core.db, built.attemptIds.get("a")!)!.reasonCode, "STEP_NOT_STARTED");
  assert.equal(stateOf(fx, built, "b").reasonCode, "UPSTREAM_FAILED");
});

test("a step that waits for the user: the run is awaiting_user, nothing is sent for it, and the answer decides what follows", async () => {
  const png = await tinyPng();
  for (const decision of ["approve", "reject", "cancel"] as const) {
    const fx = await fixture();
    const built = buildRun(fx, `gate-${decision}`, [{ id: "a" }, { id: "g", kind: "gate", deps: ["a"] }, { id: "b", deps: ["g"] }]);
    const { runner, sent } = scriptedRunner(fx, png, {});
    const executor = new RunExecutor(fx.core, built.runId, built.specs, composeRunner(fx.core, runner), { concurrency: 1, spendCap: null });
    const done = executor.execute();
    const gateAttempt = built.attemptIds.get("g")!;
    await until(() => fx.modules.ledger.getAttempt(fx.core.db, gateAttempt)?.status === "awaiting_user", "the run to wait");
    assert.equal(runState(fx, built.runId), "awaiting_user");
    assert.deepEqual(sent, ["a"], "the waiting step is not a provider call, and nothing behind it started");
    assert.equal(stateOf(fx, built, "b").status, "planned");

    if (decision === "cancel") executor.cancel();
    else assert.equal(fx.core.respondToGate(gateAttempt, decision), decision === "approve" ? "approved" : "rejected");
    await done;
    assert.equal(fx.core.respondToGate(gateAttempt, "approve"), "not-waiting", "an answer counts once");
    if (decision === "approve") {
      assert.deepEqual(sent, ["a", "b"]);
      assert.equal(runState(fx, built.runId), "succeeded");
    } else if (decision === "reject") {
      assert.deepEqual(sent, ["a"]);
      assert.equal(fx.modules.ledger.getAttempt(fx.core.db, gateAttempt)!.reasonCode, "USER_REJECTED");
      assert.equal(stateOf(fx, built, "b").reasonCode, "UPSTREAM_FAILED");
      assert.equal(runState(fx, built.runId), "failed");
    } else {
      assert.deepEqual(sent, ["a"]);
      assert.deepEqual(["g", "b"].map((id) => stateOf(fx, built, id).status), ["canceled", "canceled"]);
      assert.equal(runState(fx, built.runId), "canceled");
    }
  }
});

test("a restart cancels a step that was waiting for a user in the process that is gone; nothing is sent", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "gate-restart", [{ id: "g", kind: "gate" }, { id: "b", deps: ["g"] }]);
  void fx.core.awaitUser(built.attemptIds.get("g")!);
  assert.equal(fx.modules.ledger.getAttempt(fx.core.db, built.attemptIds.get("g")!)!.status, "awaiting_user");
  // The same database, a new engine instance: the owner is "gone" (another instance; this test's pid cannot be told apart, so mark it dead).
  fx.core.db.prepare("UPDATE attempts SET owner_pid = 999999, owner_started_at = 1 WHERE run_id = ?").run(built.runId);
  const restarted = fx.restart();
  const report = await restarted.recover();
  const statuses = ["g", "b"].map((id) => fx.modules.ledger.getAttempt(restarted.db, built.attemptIds.get(id)!)!);
  assert.deepEqual(statuses.map((attempt) => attempt.status), ["canceled", "failed"]);
  assert.equal(statuses[0]!.reasonCode, "ENGINE_RESTARTED_WHILE_AWAITING_USER");
  assert.equal(statuses[1]!.reasonCode, "ENGINE_INTERRUPTED_BEFORE_SUBMIT");
  assert.equal(report.settled.length, 2);
});

test("if the scheduling loop itself fails, the steps that were not sent fail as not sent instead of holding their nodes for good", async () => {
  const fx = await fixture();
  const built = buildRun(fx, "crashloop", [{ id: "a" }, { id: "b", deps: ["a"] }, { id: "c" }]);
  const { runner, sent } = scriptedRunner(fx, await tinyPng(), { a: "reject" });
  // a fails, b is skipped, and the hook that announces the skip throws: the loop dies with c still planned.
  const hooks: ExecutorHooks = { onStepNotSubmitted: () => { throw new Error("the announcement failed"); } };
  await new RunExecutor(fx.core, built.runId, built.specs, runner, { concurrency: 1, spendCap: null, hooks }).execute();
  assert.deepEqual(sent, ["a"]);
  const c = fx.modules.ledger.getAttempt(fx.core.db, built.attemptIds.get("c")!)!;
  assert.equal(c.status, "failed");
  assert.equal(c.reasonCode, "ENGINE_RUN_ABORTED");
  assert.equal(c.submittedAt, null, "nothing was sent for it");
  assert.equal(fx.modules.ledger.findOpenStepForNode(fx.core.db, `s_crashloop`, "c"), null, "no planned attempt is left holding the node");
  assert.notEqual(runState(fx, built.runId), "running");
});
