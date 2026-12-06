import type { Express, Request, Response } from "express";
import { RunSubmissionSchema, type RunSubmission } from "../shared/index.js";
import { RunQuoteRequestSchema } from "../shared/run/quote.js";
import { quoteRun } from "../lib/engine/runQuote.js";
import { requireRuntimeContext, type RouteRuntimeContext } from "../lib/runtimeContext.js";
import { getRunCore, startEngineMaintenance, syncJobsAfterRecovery } from "../lib/engine/service.js";
import { holdRejection } from "../lib/engine/submit.js";
import { reportPreparationError } from "../lib/engine/nodeRun.js";
import { reusedDonePayload } from "../lib/engine/reuse.js";
import { buildRunView, textResolver, toRunView } from "../lib/engine/runView.js";
import { dismissalResolver } from "../lib/engine/holdDismissals.js";
import { listClassicHolds } from "../lib/engine/classic/holds.js";
import { dismissHolds, HoldDismissError, previewDismissal, restoreDismissal } from "../lib/engine/holdClosure.js";
import { getAttempt, getRun, getRunByJobRequestId, latestAttemptOfRun, listAttempts, listRuns, listSteps } from "../lib/engine/ledger.js";
import { commitPlannedRun, findBlockingHold, planRun, type PlannedRun } from "../lib/engine/runPlanner.js";
import { submissionFingerprint } from "../lib/engine/planning/plan.js";
import type { RunRecord } from "../lib/engine/records.js";
import type { NodeHold } from "../lib/engine/ledger.js";
import { cancelRun, getRunExecutor, startPlannedRun } from "../lib/engine/multiRun.js";
import { HoldDismissRequestSchema, HoldRestoreRequestSchema, isRunState } from "../shared/index.js";
import { publishJobEvent, publishRefusalJobEvent } from "../lib/ssePublish.js";
import { getJobPhase } from "../lib/inflight.js";
import { withResultSizes } from "../lib/engine/resultSize.js";
import { taskLanes } from "../lib/engine/taskLanes.js";
import { logError, logEvent } from "../lib/logger.js";
import type { RuntimeContext } from "../lib/runtimeContext.js";
import { runAccountReadiness } from "../lib/engine/accountReadiness.js";

/**
 * The run API. POST /api/runs takes a RunRequest for one node of a saved session plus the
 * resolved generation request, builds the immutable plan, commits it to the ledger and starts
 * it; progress and the result come over the same job events the node route always used,
 * keyed by `requestId`. GET returns the ledger's read model.
 */

function invalid(res: Response, message: string, details?: unknown): void {
  res.status(400).json({ error: { code: "RUN_REQUEST_INVALID", message, ...(details ? { details } : {}) } });
}

/** What the client sees of a plan: the steps with their dispositions, hashes and prices, and the totals. */
function planBody(planned: PlannedRun, extra: Record<string, unknown> = {}) {
  const { plan } = planned;
  return {
    requestId: planned.requestId, mode: plan.mode, planHash: plan.planHash, summary: plan.summary, unchanged: plan.unchanged,
    spendCap: plan.spendCap, upstreamReuse: plan.upstreamReuse, provenance: plan.provenance ?? null,
    steps: planned.steps.map((step) => ({
      stepId: step.planStep.stepId, ordinal: step.planStep.ordinal, nodeId: step.nodeId, nodeType: step.planStep.nodeType, requestId: step.planStep.jobRequestId,
      attemptId: step.attemptId, disposition: step.planStep.disposition, dependsOn: step.planStep.dependsOn, inputsFinal: step.planStep.inputsFinal,
      inputHash: step.planStep.inputHash, estimate: step.planStep.estimate,
      lane: { provider: step.planStep.lane.provider, model: step.planStep.lane.model, billing: step.planStep.lane.billing },
      // `shrunkFrom` travel with the input: a photo the app shrank to fit the reference limit is still the photo that was attached.
      reuse: step.planStep.reuse, inputs: step.planStep.inputs.map(({ port, index, type, fromNode, fromPort, sha256, shrunkFrom }) => ({ port, index, type, fromNode, fromPort, sha256, shrunkFrom })),
    })),
    ...extra,
  };
}

/** The result of a target that took an earlier result: the same `done` event a single-node reuse publishes. */
async function announceReusedTarget(ctx: RuntimeContext, planned: PlannedRun, runId: string, target: PlannedRun["steps"][number]): Promise<void> {
  const candidate = target.planStep.reuse.candidate;
  if (!target.image || !candidate || target.planStep.disposition !== "reuse") return;
  const payload = await reusedDonePayload(ctx, candidate, { ...target.image.prepared, requestId: planned.requestId }, { runId, attemptId: null });
  // No job of this run runs under the id: one that does belongs to another request, whose channel must not get this result.
  if (getJobPhase(planned.requestId) !== null) return;
  publishJobEvent(planned.requestId, "done", payload);
}

function held(res: Response, outcome: { readonly kind: "busy" | "uncertain"; readonly hold: NodeHold; readonly nodeId?: string }): void {
  const rejection = holdRejection(outcome);
  res.status(rejection.status).json(rejection.body);
}

async function postRun(ctx: RuntimeContext, req: Request, res: Response): Promise<void> {
  const parsed = RunSubmissionSchema.safeParse(req.body);
  if (!parsed.success) {
    invalid(res, "The run request is not valid", parsed.error.issues.slice(0, 10).map((issue) => ({ path: issue.path.join("."), message: issue.message })));
    return;
  }
  const submission = parsed.data;
  try {
    await postPlannedRun(ctx, res, submission);
  } catch (error) {
    // This handler never admits a job itself (the steps do, asynchronously, and report their own outcome): a job running under the
    // id when something here throws is another request's, and its channel must not get this error.
    reportPreparationError(res, submission.requestId, null, error, publishRefusalJobEvent);
  }
}

/**
 * A request id the ledger already knows: the same body gets the run back (a retry after a lost answer), any other body is a
 * conflict. Neither builds a plan, so neither can be refused by what the world looks like now.
 */
function answerKnownRequest(res: Response, core: ReturnType<typeof getRunCore>, run: RunRecord, sameRequest: boolean): void {
  if (!sameRequest) { res.status(409).json({ error: { code: "REQUEST_ID_CONFLICT", message: "This request id belongs to a different run" } }); return; }
  res.status(200).json({ requestId: run.requestId, runId: run.id, state: run.status, deduplicated: true, run: buildRunView(core.db, run.id) });
}

async function postPlannedRun(ctx: RuntimeContext, res: Response, submission: RunSubmission): Promise<void> {
  const core = getRunCore();
  // The ledger comes before the plan: planning checks the login, the graph version and the prices as they are now, and a request
  // that was accepted earlier must be answered from its run even when a login has since lapsed or the graph has moved on.
  const known = submission.dryRun ? null : getRunByJobRequestId(core.db, submission.requestId);
  if (known !== null) { answerKnownRequest(res, core, known, known.fingerprint === submissionFingerprint(submission)); return; }
  const planning = await planRun({ ctx, core, submission });
  if (planning.ok === false) { res.status(planning.rejection.status).json(planning.rejection.body); return; }
  const { planned } = planning;
  const sessionId = planned.plan.sessionId;
  // A repeat of a request already in the ledger (a retry after a lost answer) is answered from the ledger below, whatever the plan
  // looks like now: its text may have been written since, and the hash the user confirmed was of the plan before that.
  const prior = submission.dryRun ? null : getRunByJobRequestId(core.db, planned.requestId);
  const repeat = prior !== null && prior.fingerprint === planned.fingerprint;
  if (submission.expectedPlanHash && !repeat && submission.expectedPlanHash !== planned.plan.planHash) {
    res.status(409).json({ error: { code: "PLAN_CHANGED", message: "The plan is not the one that was confirmed",
      details: { expectedPlanHash: submission.expectedPlanHash, planHash: planned.plan.planHash, summary: planned.plan.summary } } });
    return;
  }
  // Any run already under this request id (the same body or not) is the ledger's to answer below, never an account check's.
  const accounts = prior !== null ? [] : await runAccountReadiness(ctx, planned);
  if (submission.dryRun) {
    const blocking = findBlockingHold(core.db, planned, submission.supersedesAttemptId, sessionId);
    if (blocking.kind === "busy" || blocking.kind === "uncertain") { held(res, blocking); return; }
    res.status(200).json(planBody(planned, { dryRun: true, accounts }));
    return;
  }
  // The check awaited the account probe: a submission committed meanwhile under this id is answered from the ledger instead.
  if (accounts.some((account) => !account.ready) && getRunByJobRequestId(core.db, planned.requestId) === null) {
    res.status(422).json({ error: { code: "ACCOUNT_OFFLINE", message: "An account used by this run requires login", details: { accounts } } });
    return;
  }
  const committed = commitPlannedRun(core, planned, submission.supersedesAttemptId, sessionId);
  if (committed.kind === "busy" || committed.kind === "uncertain") { held(res, committed); return; }
  if (committed.kind === "conflict") {
    res.status(409).json({ error: { code: "REQUEST_ID_CONFLICT", message: "A job id of this run belongs to another run", details: { jobRequestId: committed.jobRequestId } } });
    return;
  }
  if (committed.kind === "duplicate") { answerKnownRequest(res, core, committed.run, committed.sameRequest); return; }
  const { run } = committed;
  const targetKey = planned.plan.targets[0];
  const target = planned.steps.find((step) => step.kind === "image" && step.key === targetKey);
  const body = planBody(planned, { runId: run.id, state: run.status, attemptId: target?.attemptId ?? null });
  if (planned.steps.every((step) => step.attemptId === null)) {
    if (target) await announceReusedTarget(ctx, planned, run.id, target);
    res.status(200).json({ ...body, reused: true, ...(target?.planStep.reuse.candidate ? { reusedFromAttemptId: target.planStep.reuse.candidate.attemptId } : {}) });
    return;
  }
  res.status(202).json(body);
  startPlannedRun({ ctx, core, run, planned });
}

/**
 * What a form run would cost, read only: the plan's price and nothing else (see lib/engine/runQuote.ts). It is not the plan route, so
 * it answers while the same run is in flight and leaves no row, no file and no request to a provider or an account.
 */
async function postQuote(ctx: RuntimeContext, req: Request, res: Response): Promise<void> {
  const parsed = RunQuoteRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    invalid(res, "The quote request is not valid", parsed.error.issues.slice(0, 10).map((issue) => ({ path: issue.path.join("."), message: issue.message })));
    return;
  }
  try {
    const result = await quoteRun(ctx, getRunCore(), parsed.data);
    if (result.ok === false) { res.status(result.rejection.status).json(result.rejection.body); return; }
    res.status(200).json(result.quote);
  } catch (error) {
    logError("engine", "quote_failed", error);
    if (!res.headersSent) res.status(500).json({ error: { code: "RUN_QUOTE_FAILED", message: "The price could not be worked out" } });
  }
}

/** Looks again at the open attempts of these runs whose owner may have died, so a client never reads a stale "running". */
async function settleOrphansOf(runIds: readonly string[]): Promise<void> {
  try {
    const core = getRunCore();
    const report = await core.settleDeadOwnersOf(runIds.flatMap((runId) => listAttempts(core.db, { runId })));
    syncJobsAfterRecovery(report);
  } catch (error) {
    logError("engine", "orphan_check_failed", error);
  }
}

function readRun(idOrRequestId: string) {
  const db = getRunCore().db;
  const run = getRun(db, idOrRequestId) ?? getRunByJobRequestId(db, idOrRequestId);
  if (!run) return null;
  const attempts = listAttempts(db, { runId: run.id });
  return toRunView(run, listSteps(db, run.id), attempts, textResolver(db), dismissalResolver(db, attempts));
}

const MAX_LIST_LIMIT = 500;

/** `undefined` when absent, a whole number in range, or `null` for anything else. */
function parseLimit(raw: unknown): number | undefined | null {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !/^\d{1,6}$/.test(raw)) return null;
  const value = Number(raw);
  return value >= 1 && value <= MAX_LIST_LIMIT ? value : null;
}

/**
 * "Look again" at a run whose latest attempt is in doubt. It verifies what the ledger and the disk
 * can prove, settles an attempt whose owner is gone and, for a task the provider accepted, starts the
 * GET-only lookup in the background. It never submits anything; the answer is the run as it now is.
 */
async function postReconcile(ctx: RuntimeContext, req: Request, res: Response): Promise<void> {
  const core = getRunCore();
  const key = String(req.params.id);
  const run = getRun(core.db, key) ?? getRunByJobRequestId(core.db, key);
  // In a run of several steps the key is a step's job id: the attempt to look at again is that step's.
  const step = run ? listSteps(core.db, run.id).find((entry) => entry.jobRequestId === key) : undefined;
  const attempt = !run ? null : step ? (step.latestAttemptId ? getAttempt(core.db, step.latestAttemptId) : null) : latestAttemptOfRun(core.db, run.id);
  if (!run) { res.status(404).json({ error: { code: "RUN_NOT_FOUND", message: "No such run" } }); return; }
  if (!attempt) { res.status(409).json({ error: { code: "RUN_HAS_NO_ATTEMPT", message: "This run took an earlier result; there is nothing to look at again" } }); return; }
  const jobId = step?.jobRequestId ?? run.requestId;
  const result = await core.reconcile(attempt.id);
  if (result && (result.action === "settled-from-files" || result.action === "settled-orphan") && result.attempt.status !== "accepted") {
    syncJobsAfterRecovery({ settled: [{ attempt: result.attempt, requestId: jobId, how: result.action }], resumable: [], foreign: [] });
  }
  const lane = result?.action === "needs-lookup" ? taskLanes[result.attempt.provider] : undefined;
  const lookup = lane !== undefined && result !== null && core.beginLookup(result.attempt.id);
  if (lookup && lane && result) void lane.startLookup(ctx, core, jobId, result.attempt.id);
  res.status(lookup ? 202 : 200).json({ action: result?.action ?? "already-final", lookupStarted: lookup,
    ...(result?.detail ? { detail: result.detail } : {}), run: await withResultSizes(readRun(run.id)) });
}

/** Stops a run: what has not been sent is canceled, what is in flight is asked to stop and settles as a single node does. */
async function postCancel(req: Request, res: Response): Promise<void> {
  const core = getRunCore();
  const run = getRun(core.db, String(req.params.id)) ?? getRunByJobRequestId(core.db, String(req.params.id));
  if (!run) { res.status(404).json({ error: { code: "RUN_NOT_FOUND", message: "No such run" } }); return; }
  const before = run.status;
  cancelRun(core, run.id);
  res.status(200).json({ runId: run.id, requestId: run.requestId, previousState: before, alreadyFinal: before !== "planned" && before !== "running" && before !== "awaiting_user",
    run: await withResultSizes(readRun(run.id)) });
}

/** The user's answer to a step that waits for it. `approve` lets the run go on, `reject` fails that step. */
async function postRespond(req: Request, res: Response): Promise<void> {
  const core = getRunCore();
  const decision = (req.body as { decision?: unknown } | undefined)?.decision;
  if (decision !== "approve" && decision !== "reject") { invalid(res, "decision must be approve or reject"); return; }
  const run = getRun(core.db, String(req.params.id)) ?? getRunByJobRequestId(core.db, String(req.params.id));
  if (!run) { res.status(404).json({ error: { code: "RUN_NOT_FOUND", message: "No such run" } }); return; }
  const step = listSteps(core.db, run.id).find((entry) => entry.id === String(req.params.stepId));
  if (!step?.latestAttemptId) { res.status(404).json({ error: { code: "STEP_NOT_FOUND", message: "No such step in this run" } }); return; }
  const result = core.respondToGate(step.latestAttemptId, decision);
  if (result === "not-waiting") {
    res.status(409).json({ error: { code: "STEP_NOT_AWAITING_USER", message: "This step is not waiting for a decision" }, run: await withResultSizes(readRun(run.id)) });
    return;
  }
  res.status(200).json({ decision: result, run: await withResultSizes(readRun(run.id)), live: Boolean(getRunExecutor(run.id)) });
}

/**
 * "Remove from the list of things to check". The user's decision that a request whose outcome is not known no longer needs an answer: a
 * record of its own in the ledger (the attempts are not touched), after which the request stops holding its node and its wish. With
 * `dryRun` it only says what would be covered. A write names the set the user was shown (`expectedAttemptIds`) and goes ahead only if
 * what it covers now is inside it.
 */
function answerHoldError(res: Response, error: unknown, failedCode: "HOLD_DISMISS_FAILED" | "HOLD_RESTORE_FAILED", event: string): void {
  if (error instanceof HoldDismissError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) } });
    return;
  }
  logError("engine", event, error);
  if (!res.headersSent) res.status(500).json({ error: { code: failedCode, message: "The request could not be recorded" } });
}

function postHoldDismiss(req: Request, res: Response): void {
  const parsed = HoldDismissRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: "HOLD_DISMISS_INVALID", message: "The request is not valid",
      details: parsed.error.issues.slice(0, 10).map((issue) => ({ path: issue.path.join("."), message: issue.message })) } });
    return;
  }
  const body = parsed.data;
  const { db } = getRunCore();
  if (body.dryRun) { res.json(previewDismissal(db, body.attemptIds)); return; }
  const result = dismissHolds(db, { attemptIds: body.attemptIds, expectedAttemptIds: body.expectedAttemptIds, origin: body.origin ?? "api" });
  if (result.decisionId !== null) logEvent("engine", "holds_dismissed", { decisionId: result.decisionId, count: result.dismissed.length, origin: body.origin ?? "api" });
  res.json(result);
}

function postHoldRestore(req: Request, res: Response): void {
  const parsed = HoldRestoreRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: "HOLD_RESTORE_INVALID", message: "The request is not valid",
      details: parsed.error.issues.slice(0, 10).map((issue) => ({ path: issue.path.join("."), message: issue.message })) } });
    return;
  }
  const result = restoreDismissal(getRunCore().db, parsed.data.decisionId);
  if (!result.alreadyRestored) logEvent("engine", "holds_restored", { decisionId: result.decisionId, count: result.restored.length });
  res.json(result);
}

export function registerRunRoutes(app: Express, ctxRaw: RouteRuntimeContext) {
  const ctx = requireRuntimeContext(ctxRaw);
  // Settle what a previous process left in flight before anything else touches the ledger.
  void startEngineMaintenance(ctx.config.storage.generatedDir);
  app.post("/api/runs", (req, res) => postRun(ctx, req, res));
  app.post("/api/runs/quote", (req, res) => postQuote(ctx, req, res));
  app.post("/api/runs/:id/cancel", async (req, res) => {
    try { await postCancel(req, res); } catch (error) {
      logError("engine", "cancel_failed", error);
      if (!res.headersSent) res.status(500).json({ error: { code: "RUN_CANCEL_FAILED", message: "The run could not be canceled" } });
    }
  });
  app.post("/api/runs/:id/steps/:stepId/respond", async (req, res) => {
    try { await postRespond(req, res); } catch (error) {
      logError("engine", "respond_failed", error);
      if (!res.headersSent) res.status(500).json({ error: { code: "STEP_RESPOND_FAILED", message: "The answer could not be recorded" } });
    }
  });
  app.post("/api/runs/:id/reconcile", (req, res) => {
    postReconcile(ctx, req, res).catch((error: unknown) => {
      logError("engine", "reconcile_failed", error);
      if (!res.headersSent) res.status(500).json({ error: { code: "RECONCILE_FAILED", message: "Looking at the run again failed" } });
    });
  });
  // The classic requests that may have been billed and are not known to have ended, so a screen without nodes can show them
  // (and "look again" at them) after a reload. Registered before /api/runs/:id, which would take "holds" for a run id.
  app.get("/api/runs/holds", async (req, res) => {
    try {
      const sessionId = typeof req.query.sessionId === "string" ? req.query.sessionId : undefined;
      const core = getRunCore();
      // Attempts whose owner died since the last pass are settled first, so nothing is shown as running that is not.
      await settleOrphansOf(listClassicHolds(core.db, sessionId === undefined ? {} : { sessionId }).map((hold) => hold.runId));
      res.json({ holds: listClassicHolds(core.db, sessionId === undefined ? {} : { sessionId }) });
    } catch (error) {
      logError("engine", "holds_failed", error);
      res.status(500).json({ error: { code: "HOLDS_FAILED", message: "The unresolved requests could not be read" } });
    }
  });
  // Both before /api/runs/:id, like the list above. POST has no :id route of this shape, but the order keeps the three together.
  app.post("/api/runs/holds/dismiss", (req, res) => {
    try { postHoldDismiss(req, res); } catch (error) { answerHoldError(res, error, "HOLD_DISMISS_FAILED", "hold_dismiss_failed"); }
  });
  app.post("/api/runs/holds/restore", (req, res) => {
    try { postHoldRestore(req, res); } catch (error) { answerHoldError(res, error, "HOLD_RESTORE_FAILED", "hold_restore_failed"); }
  });
  app.get("/api/runs", async (req, res) => {
    const limit = parseLimit(req.query.limit);
    if (limit === null) { invalid(res, `limit must be a whole number from 1 to ${MAX_LIST_LIMIT}`); return; }
    const states = String(req.query.state ?? "").split(",").filter(isRunState);
    const runs = listRuns(getRunCore().db, {
      ...(typeof req.query.sessionId === "string" ? { sessionId: req.query.sessionId } : {}),
      ...(typeof req.query.requestId === "string" ? { requestId: req.query.requestId } : {}),
      ...(states.length ? { states } : {}),
      ...(limit === undefined ? {} : { limit }),
    });
    await settleOrphansOf(runs.map((run) => run.id));
    res.json({ runs: await Promise.all(runs.map((run) => withResultSizes(readRun(run.id)))) });
  });
  app.get("/api/runs/:id", async (req, res) => {
    const found = readRun(String(req.params.id));
    if (!found) {
      res.status(404).json({ error: { code: "RUN_NOT_FOUND", message: "No such run" } });
      return;
    }
    await settleOrphansOf([found.runId]);
    res.json(await withResultSizes(readRun(found.runId)));
  });
}
