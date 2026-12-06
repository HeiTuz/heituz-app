import type Database from "better-sqlite3";
import type { PlanStep } from "../../shared/index.js";
import { judgeStepHolds } from "./holds.js";
import { createRun, DIRECT_SCOPE, getRunByJobRequestId, type NodeHold } from "./ledger.js";
import type { RunCore } from "./core.js";
import { newRunId, type AttemptInit, type RunRecord } from "./records.js";
import type { PlannedRun, PlannedStep } from "./planning/types.js";
import { isVariantCopy } from "./planning/variants.js";

export type { PlannedRun, PlannedStep } from "./planning/types.js";
export { planRun } from "./planning/plan.js";
export type { PlanResult } from "./planning/plan.js";
export { verifiedCandidate } from "./planning/imageDraft.js";

/**
 * What stops a run from starting, and how its plan is stored. What holds a step back is `holds.ts`; this asks it for every step
 * of the plan, and stores the run with the decisions the user made (which attempts a step is a "generate anew" over).
 */

export type BlockingHold =
  | { readonly kind: "busy" | "uncertain"; readonly hold: NodeHold; readonly nodeId: string; readonly supersedes: ReadonlyMap<string, string> }
  | { readonly kind: "free"; readonly supersedes: ReadonlyMap<string, string> };

/** The first step of the plan whose earlier attempts stop a new submission, or none. Looked at before and inside the commit. */
export function findBlockingHold(db: Database.Database, planned: PlannedRun, supersedesAttemptId: string | undefined, sessionId: string | null): BlockingHold {
  const supersedes = new Map<string, string>();
  for (const step of planned.steps) {
    if (step.planStep.disposition !== "run") continue;
    // A prompt step is a text call on the user's own subscription: it is never in doubt about a bill and holds nothing, and the image
    // step it feeds is the one the node and the wish are held by.
    if (step.kind === "mpw") continue;
    // The copies of a node asked for n images make the same wish as the first, which is judged for all of them; they carry the
    // decision made over it (below), so a copy whose wish becomes final only just before it is sent goes under the same "generate anew".
    if (isVariantCopy(step)) continue;
    const verdict = judgeStepHolds(db, {
      node: sessionId === null ? null : { scope: sessionId, nodeId: step.nodeId },
      // Only a wish that is final can be compared: a step still waiting for an image of this run has nothing to compare.
      intent: step.planStep.intentHash ? { scope: sessionId ?? DIRECT_SCOPE, hash: step.planStep.intentHash } : null,
      supersedesAttemptId, serializeWish: planned.plan.source === "template" });
    if (verdict.kind === "busy" || verdict.kind === "uncertain") return { kind: verdict.kind, hold: verdict.hold, nodeId: step.nodeId, supersedes };
    if (verdict.supersedes) supersedes.set(step.key, verdict.supersedes);
  }
  for (const step of planned.steps) {
    const decided = isVariantCopy(step) && step.planStep.disposition === "run" ? supersedes.get(step.nodeId) : undefined;
    if (decided) supersedes.set(step.key, decided);
  }
  return { kind: "free", supersedes };
}

export type CommitOutcome =
  | { readonly kind: "created"; readonly run: RunRecord; readonly planned: PlannedRun }
  | { readonly kind: "duplicate"; readonly run: RunRecord; readonly sameRequest: boolean }
  /** A step's job id is already the id of another run or of a step of another run. */
  | { readonly kind: "conflict"; readonly jobRequestId: string }
  | { readonly kind: "busy"; readonly hold: NodeHold; readonly nodeId: string }
  | { readonly kind: "uncertain"; readonly hold: NodeHold; readonly nodeId: string };

/** What an attempt records about the request it carries. */
export function attemptSnapshot(planStep: PlanStep, client: Record<string, unknown> | undefined, params: Record<string, unknown>): Record<string, unknown> {
  return { schema: "imggen2.attempt-request/1", nodeId: planStep.nodeId, inputHash: planStep.inputHash, requestHash: planStep.requestHash,
    inputsFinal: planStep.inputsFinal, lane: planStep.lane, params, inputs: planStep.inputs, ...(client ? { client } : {}) };
}

/** The snapshot of what a step's result is made with, as the engine knows it at plan time (a prompt still to be written is a stand-in). */
export function clientSnapshotOf(step: PlannedStep): Record<string, unknown> | undefined {
  if (step.image) return step.image.parts.snapshotFor(step.image.staticPrompt ?? step.image.body.prompt ?? "", step.image.mpw) as unknown as Record<string, unknown>;
  if (step.mpw) return { schema: "imggen2.mpw-step/1", engine: step.mpw.engine, model: step.mpw.model, outputSize: step.mpw.outputSize ?? null, consumer: step.mpw.consumer };
  return undefined;
}

/**
 * Stores the plan: the run, one row per step, and a `planned` attempt for each step that will be submitted. All of
 * it in one transaction that also looks at the holds, so the steps of the whole run are claimed together or not at all.
 */
export function commitPlannedRun(core: RunCore, planned: PlannedRun, supersedesAttemptId: string | undefined, sessionId: string | null): CommitOutcome {
  const db = core.db;
  return db.transaction((): CommitOutcome => {
    const existing = getRunByJobRequestId(db, planned.requestId);
    if (existing) return { kind: "duplicate", run: existing, sameRequest: existing.fingerprint === planned.fingerprint };
    const taken = planned.steps.find((step) => step.planStep.jobRequestId !== planned.requestId && getRunByJobRequestId(db, step.planStep.jobRequestId) !== null);
    if (taken) return { kind: "conflict", jobRequestId: taken.planStep.jobRequestId };
    const blocking = findBlockingHold(db, planned, supersedesAttemptId, sessionId);
    if (blocking.kind === "busy" || blocking.kind === "uncertain") return { kind: blocking.kind, hold: blocking.hold, nodeId: blocking.nodeId };
    const attempts: AttemptInit[] = [];
    for (const step of planned.steps) {
      const { planStep } = step;
      if (planStep.disposition !== "run") continue;
      attempts.push({ id: step.attemptId!, stepId: planStep.stepId, number: 1, supersedes: blocking.supersedes.get(step.key) ?? null,
        provider: planStep.lane.provider, model: planStep.lane.model, renderer: planStep.lane.renderer, billing: planStep.lane.billing,
        supportsReconcile: planStep.lane.supportsReconcile, requestHash: planStep.requestHash, inputHash: planStep.inputHash, intentHash: planStep.intentHash ?? null,
        requestSnapshot: attemptSnapshot(planStep, clientSnapshotOf(step), step.params), outputNodeId: planStep.outputNodeId!,
        ownerPid: process.pid, ownerInstance: core.instanceId, ownerStartedAt: core.ownerStartedAt });
    }
    const run = createRun(db, { runId: newRunId(), requestId: planned.requestId, plan: planned.plan, fingerprint: planned.fingerprint,
      steps: planned.steps.map((step) => step.init), attempts });
    return { kind: "created", run, planned };
  }).immediate();
}
