import assert from "node:assert/strict";
import { after, test } from "node:test";
import { engineFixture, type EngineFixture } from "./_engineFixture.ts";
import { commitPlannedRun, planRun } from "../lib/engine/runPlanner.ts";
import { submissionFingerprint } from "../lib/engine/planning/plan.ts";
import { hashCanonical, sha256Text } from "../lib/engine/hash.ts";
import { RunSubmissionSchema } from "../shared/index.ts";

/**
 * "Run the failed cells again": the same node asked for fewer images than its graph's `n`, for this run only. The plan
 * makes exactly that many independent steps, and nothing about the graph changes. `count` is part of what the app asked
 * (so of the request id's idempotency), never of a run the app did not ask with it.
 */

const fixtures: EngineFixture[] = [];
after(async () => { for (const fx of fixtures) await fx.close(); });

async function plan(n: unknown, requestId: string, count?: number) {
  const fx = await engineFixture();
  fixtures.push(fx);
  const sess = fx.session("grok", { prompt: "a quiet harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", ...(n === undefined ? {} : { n }) });
  const submission = { sessionId: sess.sessionId, graphVersion: sess.graphVersion, targets: ["grok"], mode: "node" as const, requestId,
    settings: { quality: "low" as const }, ...(count === undefined ? {} : { count }) };
  const planned = await planRun({ ctx: fx.ctx, core: fx.core, submission });
  return { fx, sess, submission, planned };
}

test("a node with n=8 asked for 2 makes two steps, two images and the run's own job id first", async () => {
  const { planned } = await plan(8, "req-retry-2", 2);
  if (planned.ok === false) return assert.fail("not planned");
  const { plan: runPlan, steps } = planned.planned;
  assert.equal(steps.length, 2);
  assert.equal(runPlan.summary.run, 2);
  assert.equal(runPlan.summary.estimate.byUnit.images, 2);
  assert.deepEqual(steps.map((step) => step.planStep.ordinal), [0, 1]);
  assert.equal(steps[0]!.planStep.jobRequestId, "req-retry-2", "the first step of the target carries the run's request id");
  assert.equal(steps[1]!.planStep.jobRequestId, "req-retry-2.1");
  assert.equal(new Set(steps.map((step) => step.planStep.outputNodeId)).size, 2);
  assert.equal(new Set(steps.map((step) => step.planStep.inputHash)).size, 1, "the same wish");
  assert.deepEqual(steps.map((step) => step.planStep.disposition), ["run", "run"]);
});

test("count=1 runs the node once and takes nothing; count=8 on n=8 is the graph's own plan", async () => {
  const single = await plan(8, "req-retry-1", 1);
  if (single.planned.ok === false) return assert.fail("not planned");
  assert.equal(single.planned.planned.steps.length, 1);
  assert.equal(single.planned.planned.steps[0]!.planStep.disposition, "run", "one image is a submission, not a reuse");
  assert.equal(single.planned.planned.plan.summary.run, 1);
  const full = await plan(8, "req-retry-8", 8);
  if (full.planned.ok === false) return assert.fail("not planned");
  assert.equal(full.planned.planned.steps.length, 8, "the graph's n is still the ceiling, and its own count");
});

test("more than the graph's n is refused: the failed cells of a node can never be more than its images", async () => {
  const { planned } = await plan(8, "req-retry-9", 9);
  assert.equal(planned.ok, false);
  if (planned.ok === false) {
    assert.equal(planned.rejection.status, 422);
    const error = planned.rejection.body.error as { code: string; message: string; details?: { nodeId?: string } };
    assert.equal(error.code, "NODE_COUNT_INVALID");
    assert.equal(error.message, "다시 만들 장수는 노드 장수(n) 이하여야 합니다.");
    assert.equal(error.details?.nodeId, "grok");
  }
});

test("a count for the target never reaches the node before it", async () => {
  const fx = await engineFixture();
  fixtures.push(fx);
  const created = fx.modules.sessions.createSession({ title: "count upstream" });
  const saved = fx.modules.sessions.saveGraph(created.id, { expectedVersion: 0,
    nodes: [{ id: "up", x: 0, y: 0, data: { prompt: "an earlier harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", status: "empty" } },
      { id: "target", x: 120, y: 0, data: { prompt: "the harbour", provider: "oauth", model: "gpt-6-luna", size: "1024x1024", n: 8, status: "empty" } }],
    edges: [{ id: "e0", source: "up", target: "target", data: { toPort: "source", toIndex: 0 } }] }) as { graphVersion: number };
  const planned = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId: created.id, graphVersion: saved.graphVersion,
    targets: ["target"], mode: "upstream", requestId: "req-retry-up", count: 2, settings: { quality: "low" } } });
  if (planned.ok === false) return assert.fail("not planned");
  const byNode = new Map<string, number>();
  for (const step of planned.planned.steps) byNode.set(step.nodeId, (byNode.get(step.nodeId) ?? 0) + 1);
  assert.equal(byNode.get("target"), 2, "the target takes the count");
  assert.equal(byNode.get("up"), 1, "the node before it keeps its own count");
});

test("the schema takes a whole count of one or more and refuses everything else", () => {
  const body = (extra: Record<string, unknown>) => ({ sessionId: "s", graphVersion: 1, targets: ["t"], mode: "node", requestId: "r", ...extra });
  assert.equal(RunSubmissionSchema.safeParse(body({ count: 2 })).success, true);
  assert.equal(RunSubmissionSchema.safeParse(body({ count: 1 })).success, true);
  assert.equal(RunSubmissionSchema.safeParse(body({})).success, true, "absent count is the graph's n");
  for (const bad of [0, -1, 1.5, "2", null]) {
    assert.equal(RunSubmissionSchema.safeParse(body({ count: bad })).success, false, String(bad));
  }
});

test("a template run takes no count, and says so at the count", () => {
  const template = { id: "basic-image", bindings: { prompt: "a harbour" } };
  assert.equal(RunSubmissionSchema.safeParse({ template, requestId: "r" }).success, true);
  const refused = RunSubmissionSchema.safeParse({ template, requestId: "r", count: 2 });
  assert.equal(refused.success, false);
  if (!refused.success) assert.deepEqual(refused.error.issues[0]!.path, ["count"]);
});

test("a submission without a count is fingerprinted exactly as it was before count existed", () => {
  const base = { sessionId: "s1", graphVersion: 3, targets: ["grok"], mode: "node" as const, requestId: "req-fp",
    settings: { quality: "low" as const }, nodeInputs: { grok: { references: ["data:image/png;base64,AAAA"] } } };
  const refs = (list: readonly unknown[]) => list.map((ref) => (typeof ref === "string" ? { sha256: sha256Text(ref) } : ref));
  const legacy = hashCanonical({ v: 2, sessionId: base.sessionId, graphVersion: base.graphVersion, targets: base.targets, mode: base.mode,
    template: null, spendCap: null, reuse: "never", upstreamReuse: "if-same-input", settings: base.settings,
    nodeInputs: { grok: { ...base.nodeInputs.grok, references: refs(base.nodeInputs.grok.references) } } });
  assert.equal(submissionFingerprint(base), legacy);
  assert.equal(submissionFingerprint({ ...base, count: undefined }), legacy, "an explicit undefined is no count");
  assert.notEqual(submissionFingerprint({ ...base, count: 2 }), submissionFingerprint({ ...base, count: 3 }), "the count is part of what was asked");
  assert.notEqual(submissionFingerprint({ ...base, count: 2 }), legacy);
});

test("the same request id with the same count is answered from the ledger; a different count is another request", async () => {
  const first = await plan(8, "req-retry-same", 2);
  if (first.planned.ok === false) return assert.fail("not planned");
  const created = commitPlannedRun(first.fx.core, first.planned.planned, undefined, first.sess.sessionId);
  assert.equal(created.kind, "created");
  const again = await planRun({ ctx: first.fx.ctx, core: first.fx.core, submission: first.submission });
  if (again.ok === false) return assert.fail("not planned");
  const repeat = commitPlannedRun(first.fx.core, again.planned, undefined, first.sess.sessionId);
  assert.equal(repeat.kind, "duplicate");
  if (repeat.kind === "duplicate") {
    assert.equal(repeat.sameRequest, true, "the same body is the same run, and is not made again");
    if (created.kind === "created") assert.equal(repeat.run.id, created.run.id);
  }
  const other = await planRun({ ctx: first.fx.ctx, core: first.fx.core, submission: { ...first.submission, count: 3 } });
  if (other.ok === false) return assert.fail("not planned");
  const conflicted = commitPlannedRun(first.fx.core, other.planned, undefined, first.sess.sessionId);
  assert.equal(conflicted.kind, "duplicate");
  if (conflicted.kind === "duplicate") assert.equal(conflicted.sameRequest, false, "the same id for a different count is a conflict, not a repeat");
  assert.equal(first.fx.fake.calls.length, 0, "nothing was sent");
});
