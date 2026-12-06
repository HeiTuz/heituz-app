import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { RunSubmissionSchema } from "../shared/index.ts";
import { startHarness, type Harness } from "./_multiRunHarness.ts";

/**
 * The real step runner prepares a step (reads its input files) and then sends it. With concurrency above 1 the
 * run can stop submitting in between, because a sibling ended in doubt. The runner therefore asks the executor
 * once more after the preparation and before the job is admitted; a refusal leaves the provider untouched.
 */

let h: Harness;
before(async () => { h = await startHarness("submit-control"); });
after(async () => { await h.stop(); });
beforeEach(() => { h.reset(); });

async function plannedRun(requestId: string, text: string) {
  const sess = h.graph({ nodes: ["a", "b"], edges: [{ from: "a", to: "b" }] });
  const submission = RunSubmissionSchema.parse(h.submission(sess, "upstream", "b", requestId, ["a", "b"], { a: { prompt: `${text} A` }, b: { prompt: `${text} B` } }));
  const { planRun, commitPlannedRun } = await import("../lib/engine/runPlanner.ts");
  const planning = await planRun({ ctx: h.ctx, core: h.core(), submission });
  assert.equal(planning.ok, true);
  const planned = (planning as Extract<typeof planning, { ok: true }>).planned;
  const committed = commitPlannedRun(h.core(), planned, undefined, sess.sessionId);
  assert.equal(committed.kind, "created");
  const run = (committed as Extract<typeof committed, { kind: "created" }>).run;
  const { specsOf } = await import("../lib/engine/multiRun.ts");
  const { imageStepRunner } = await import("../lib/engine/stepRunner.ts");
  const byStep: ReadonlyMap<string, (typeof planned.steps)[number]> = new Map(planned.steps.map((step) => [step.planStep.stepId, step] as const));
  const runner = imageStepRunner({ ctx: h.ctx, core: h.core(), runId: run.id, workflow: planned.workflow, planned: byStep });
  return { run, spec: specsOf(planned)[0]!, runner };
}

describe("the doubt check right before the send", () => {
  it("a step the executor refuses after its preparation is never admitted: the attempt stays planned and the provider is not called", async () => {
    const { spec, runner } = await plannedRun("sc-refuse", "submit control refuse");
    let asked = 0;
    await runner.run(spec, { mayProceed: () => { asked += 1; return false; } });
    assert.equal(asked, 1, "asked exactly once, after the preparation");
    assert.equal(h.ledger.getAttempt(h.core().db, spec.attemptId)!.status, "planned");
    assert.equal(h.state.renderCalls, 0);
    assert.equal(h.state.planCalls, 0);
  });

  it("and the same step is sent when the executor agrees", async () => {
    const { spec, runner } = await plannedRun("sc-allow", "submit control allow");
    await runner.run(spec, { mayProceed: () => true });
    assert.equal(h.ledger.getAttempt(h.core().db, spec.attemptId)!.status, "succeeded");
    assert.equal(h.state.renderCalls, 1);
  });
});
