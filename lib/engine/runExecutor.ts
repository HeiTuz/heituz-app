import type { BillingKind, StepEstimate, StepState } from "../../shared/index.js";
import { SKIP_REASONS, type SkipReason } from "../../shared/index.js";
import { logError } from "../logger.js";
import type { RunCore } from "./core.js";
import { cancelUnsubmitted, getAttempt, listAttempts, listSteps, skipStep, transitionAttempt } from "./ledger.js";
import type { StepRecord } from "./records.js";

/**
 * Runs the steps of one run in dependency order and decides, from what the ledger says each step ended
 * in, whether the steps after it may be submitted.
 *
 *  - A step is submitted when every step it depends on has succeeded (a step that takes an earlier result
 *    counts as succeeded from the start).
 *  - failed: the steps that depend on it are skipped (`UPSTREAM_FAILED`). Independent branches go on.
 *  - unknown (or an attempt that stopped halfway: parked waiting for a lookup, a result received but not
 *    stored): something may have been billed and nobody knows. Nothing is resubmitted, and the steps that
 *    depend on it are skipped `UPSTREAM_UNKNOWN`. The rest of the run then stops (`RUN_BLOCKED_UNKNOWN`, the run
 *    ends `blocked_unknown`) - the spend brake - except for one doubt on an account-subscription lane in a run
 *    with no spend cap: there the independent siblings go on, because what the brake saves is one unit of the
 *    user's own subscription usage while it would throw away every other image of the run. A second doubt stops
 *    the run as before (an outage brake). Steps already in flight finish either way.
 *  - canceled by the user (see cancel): what has not been sent is canceled. What is in flight was already submitted,
 *    so it settles by the cancel contract of a single node: a result that already arrived is kept, otherwise the
 *    attempt is unknown (CANCELED_AFTER_SUBMIT; accepted and waiting for a lookup when a task id exists), because the
 *    provider may have done the work. The run then ends unknown, never canceled, and the node stays held.
 *
 * Parallelism: up to `concurrency` independent steps at once. The default is 1; see config.engine.runConcurrency.
 */

export interface ExecStepSpec {
  readonly stepId: string;
  readonly attemptId: string;
  readonly nodeId: string;
  readonly ordinal: number;
  readonly jobRequestId: string;
  readonly kind: "image" | "mpw" | "gate";
  /** Step ids whose results this step reads. */
  readonly dependsOn: readonly string[];
  readonly estimate: StepEstimate;
  /** How the step's lane bills; absent for steps the brake always applies to (an unpriced gate, an older caller). */
  readonly billing?: BillingKind;
}

/** What the executor lets a runner ask just before it hands a step to the provider. */
export interface SubmitControl {
  /**
   * Looks at the ledger again, now. False when the run must not submit this step any more: it was canceled, or
   * another step of the run ended in doubt while this one was being prepared (its inputs read, its files
   * loaded - which can take long, and with concurrency above 1 the other step settles in that time). A step that
   * is refused here is already recorded as not submitted (skipped, with the reason); the runner just returns.
   */
  mayProceed(): boolean;
}

export interface StepRunner {
  /**
   * Submits the step's planned attempt and returns when the attempt has settled or stopped without being in
   * flight (unknown; accepted and parked for a lookup; a result received and waiting to be stored). Provider
   * outcomes are never thrown: the ledger is where they are read from. A runner that prepares the step before
   * sending it asks `control.mayProceed()` after the preparation and right before the send.
   */
  run(step: ExecStepSpec, control?: SubmitControl): Promise<void>;
  /** The price right before the step is submitted, when it can have moved since the plan. */
  estimate?(step: ExecStepSpec): StepEstimate;
}

export interface StepRef {
  readonly stepId: string;
  readonly nodeId: string;
  readonly jobRequestId: string;
}

export interface ExecutorHooks {
  /** A step was not submitted (skipped or canceled); the job events of that step should say so. */
  onStepNotSubmitted?(step: StepRef, code: string, message: string): void;
  /** Stop a job that is in flight (the cancel contract of a single node). */
  abortJob?(jobRequestId: string): void;
}

/**
 * The user stopped the run. Everything not yet sent (planned, or waiting for the user) ends canceled; nothing was
 * submitted, so nothing can have been billed. Whatever is in flight was submitted: it is asked to stop and settles the
 * way a single node's cancel does - a result that has already arrived is kept, otherwise it ends unknown
 * (CANCELED_AFTER_SUBMIT) because the provider may have received the request. Works from the ledger, so it applies
 * whether or not this process is the one running the run (an in-flight attempt of another process is left to its
 * owner and, if the owner is gone, to recovery, which also settles it as unknown).
 */
export function cancelRunSteps(core: RunCore, runId: string, hooks: ExecutorHooks | undefined, reason = "The run was canceled"): void {
  const steps = new Map(listSteps(core.db, runId).map((step) => [step.id, step] as const));
  const ref = (stepId: string): StepRef | null => {
    const step = steps.get(stepId);
    return step?.jobRequestId ? { stepId, nodeId: step.nodeId, jobRequestId: step.jobRequestId } : null;
  };
  const inFlight = listAttempts(core.db, { runId }).filter((attempt) => attempt.status === "submitting" || attempt.status === "accepted");
  for (const attempt of cancelUnsubmitted(core.db, runId, reason)) {
    core.releaseGate(attempt.id, "canceled");
    const step = ref(attempt.stepId);
    if (step) hooks?.onStepNotSubmitted?.(step, "GENERATION_CANCELED", reason);
  }
  for (const attempt of inFlight) {
    const step = ref(attempt.stepId);
    if (step) hooks?.abortJob?.(step.jobRequestId);
  }
}

export interface ExecutorOptions {
  readonly concurrency: number;
  readonly stopOnFailure?: boolean;
  readonly spendCap: number | null;
  readonly hooks?: ExecutorHooks;
}

const IN_FLIGHT: readonly StepState[] = ["submitting", "accepted"];

export class RunExecutor {
  private canceled = false;
  private blocked = false;
  private spent = 0;
  /** What each step added to `spent` when it passed the cap, to give back if it is then not sent. */
  private readonly reserved = new Map<string, number>();
  private readonly running = new Map<string, Promise<void>>();
  readonly done: Promise<void>;
  private finish!: () => void;
  private started = false;

  constructor(
    private readonly core: RunCore, readonly runId: string, private readonly specs: readonly ExecStepSpec[],
    private readonly runner: StepRunner, private readonly options: ExecutorOptions,
  ) {
    this.done = new Promise<void>((resolve) => { this.finish = resolve; });
  }

  get isCanceled(): boolean { return this.canceled; }

  /** Starts the scheduling loop once. Never rejects: a failure of the loop itself is logged and the run is left as the ledger has it. */
  execute(): Promise<void> {
    if (!this.started) {
      this.started = true;
      this.loop().catch((error: unknown) => {
        logError("engine", "run_executor_failed", error, { runId: this.runId });
        this.abandon();
      }).finally(() => this.finish());
    }
    return this.done;
  }

  /**
   * The user stopped the run. Everything not yet sent ends canceled, here and now; whatever is in flight is
   * asked to stop and settles as a single node's cancel does (unknown, unless its result had already arrived).
   */
  cancel(reason = "The run was canceled"): void {
    this.canceled = true;
    cancelRunSteps(this.core, this.runId, this.options.hooks, reason);
  }

  /**
   * The scheduling loop itself failed (a database error, a hook that threw). Nothing will submit the steps that were
   * not sent, and their planned attempts belong to this very process, so recovery would never touch them: they would
   * hold their nodes until the app restarts. Nothing was sent for them; they fail as not sent. Whatever is in flight
   * is left to settle on its own.
   */
  private abandon(): void {
    try {
      for (const attempt of listAttempts(this.core.db, { runId: this.runId })) {
        if (attempt.status === "planned") {
          this.core.failBeforeSubmission(attempt.id, Object.assign(new Error("The run stopped on an internal error before this step was sent"), { code: "ENGINE_RUN_ABORTED" }));
        } else if (attempt.status === "awaiting_user") {
          transitionAttempt(this.core.db, { attemptId: attempt.id, from: "awaiting_user", to: "canceled",
            patch: { reasonCode: "ENGINE_RUN_ABORTED", reason: "The run stopped on an internal error while this step waited", stage: "aborted" } });
          this.core.releaseGate(attempt.id, "canceled");
        }
      }
    } catch (error) {
      logError("engine", "run_executor_abandon_failed", error, { runId: this.runId });
    }
  }

  private statusOf(): Map<string, StepRecord> {
    return new Map(listSteps(this.core.db, this.runId).map((step) => [step.id, step] as const));
  }

  private async loop(): Promise<void> {
    for (;;) {
      const steps = this.statusOf();
      if (!this.canceled && this.options.stopOnFailure && [...steps.values()].some(step => step.status === "failed")) this.cancel();
      if (!this.canceled) this.settleBlocked(steps);
      if (!this.canceled) this.skipWhereDependencyFailed(this.statusOf());
      const fresh = this.statusOf();
      const ready = this.canceled || this.blocked ? [] : this.specs.filter((spec) => this.isReady(spec, fresh));
      for (const spec of ready) {
        if (this.running.size >= Math.max(1, this.options.concurrency)) break;
        this.start(spec);
      }
      if (this.running.size === 0) {
        if (this.canceled) cancelUnsubmitted(this.core.db, this.runId, "The run was canceled");
        return;
      }
      await Promise.race(this.running.values());
    }
  }

  private isReady(spec: ExecStepSpec, steps: ReadonlyMap<string, StepRecord>): boolean {
    if (this.running.has(spec.stepId) || steps.get(spec.stepId)?.status !== "planned") return false;
    return spec.dependsOn.every((dependency) => steps.get(dependency)?.status === "succeeded");
  }

  /** A step that was submitted and is neither running here nor settled is in doubt. */
  private inDoubt(step: StepRecord | undefined): boolean {
    if (!step) return false;
    if (step.status === "unknown") return true;
    return IN_FLIGHT.includes(step.status) && !this.running.has(step.id);
  }

  private notSubmitted(spec: ExecStepSpec, code: SkipReason, message: string): void {
    if (skipStep(this.core.db, spec.stepId, code, message)) this.options.hooks?.onStepNotSubmitted?.(spec, code, message);
  }

  /**
   * Whether the doubts the run has now stop it altogether. One doubt on a subscription lane in a run with no spend cap does not:
   * its independent siblings use the user's own account, and the doubtful step itself is never sent again.
   */
  private brakes(doubts: readonly ExecStepSpec[]): boolean {
    if (doubts.length === 0) return false;
    return !(this.options.spendCap === null && doubts.length === 1 && doubts[0]!.billing === "subscription");
  }

  private settleBlocked(steps: ReadonlyMap<string, StepRecord>): void {
    const doubts = this.specs.filter((spec) => this.inDoubt(steps.get(spec.stepId)));
    if (!this.blocked && this.brakes(doubts)) this.blocked = true;
    if (doubts.length === 0 && !this.blocked) return;
    const doubtful = new Set<string>();
    for (const spec of this.specs) {
      const step = steps.get(spec.stepId);
      const downstreamOfDoubt = spec.dependsOn.some((dependency) => doubtful.has(dependency));
      if (this.inDoubt(step) || (step?.status === "skipped" && step.reasonCode === SKIP_REASONS.upstreamUnknown)) doubtful.add(spec.stepId);
      if (step?.status !== "planned" || this.running.has(spec.stepId)) continue;
      if (downstreamOfDoubt) {
        doubtful.add(spec.stepId);
        this.notSubmitted(spec, SKIP_REASONS.upstreamUnknown, "A step this one needs ended in doubt; nothing is submitted beside work that may have been billed");
      } else if (this.blocked) {
        this.notSubmitted(spec, SKIP_REASONS.runBlockedUnknown, "Another step of this run ended in doubt, so the run stopped submitting");
      }
    }
  }

  private skipWhereDependencyFailed(steps: ReadonlyMap<string, StepRecord>): void {
    for (const spec of this.specs) {
      if (steps.get(spec.stepId)?.status !== "planned" || this.running.has(spec.stepId)) continue;
      const states = spec.dependsOn.map((dependency) => steps.get(dependency));
      if (states.some((step) => step?.status === "canceled" || (step?.status === "skipped" && step.reasonCode === SKIP_REASONS.upstreamCanceled))) {
        this.notSubmitted(spec, SKIP_REASONS.upstreamCanceled, "A step this one needs was canceled");
      } else if (states.some((step) => step?.status === "failed" || step?.status === "skipped")) {
        this.notSubmitted(spec, SKIP_REASONS.upstreamFailed, "A step this one needs failed, so it was not sent");
      }
    }
  }

  private start(spec: ExecStepSpec): void {
    const promise = this.submit(spec).catch((error: unknown) => {
      logError("engine", "run_step_failed", error, { runId: this.runId, stepId: spec.stepId });
      try { this.core.settleFailure(spec.attemptId, error, false); } catch { /* the attempt already moved on */ }
    }).then(() => this.failIfNeverStarted(spec)).then(() => this.releaseIfUnsent(spec)).finally(() => { this.running.delete(spec.stepId); });
    this.running.set(spec.stepId, promise);
  }

  /** A runner that returned without moving its attempt would be picked again forever; nothing was sent, so it is a clean failure. */
  private failIfNeverStarted(spec: ExecStepSpec): void {
    if (getAttempt(this.core.db, spec.attemptId)?.status !== "planned") return;
    if (this.canceled) { cancelUnsubmitted(this.core.db, this.runId, "The run was canceled"); return; }
    this.core.failBeforeSubmission(spec.attemptId, Object.assign(new Error("The step was not started"), { code: "STEP_NOT_STARTED" }));
  }

  /** A step that failed without ever being sent cannot have been billed, so its reservation goes back; a failure after the send keeps it. */
  private releaseIfUnsent(spec: ExecStepSpec): void {
    const attempt = getAttempt(this.core.db, spec.attemptId);
    if (attempt?.status !== "failed" || attempt.submittedAt !== null) return;
    this.spent -= this.reserved.get(spec.stepId) ?? 0;
    this.reserved.delete(spec.stepId);
  }

  private async submit(spec: ExecStepSpec): Promise<void> {
    if (!this.withinSpendCap(spec)) return;
    await this.runner.run(spec, { mayProceed: () => this.mayProceed(spec) });
  }

  /**
   * The doubt check made again right before a step is sent. The scheduling loop only looks at the ledger between
   * two steps; with concurrency above 1 a sibling can end unknown (or parked for a lookup) while this step reads its
   * inputs, and "nothing is submitted beside work that may have been billed" has to hold for that step too.
   */
  private mayProceed(spec: ExecStepSpec): boolean {
    if (this.canceled) return false;
    this.settleBlocked(this.statusOf());
    if (!this.blocked) return true;
    // The step is running here, so settleBlocked left it alone; it cannot depend on a step in doubt (it was ready).
    this.spent -= this.reserved.get(spec.stepId) ?? 0;
    this.reserved.delete(spec.stepId);
    this.notSubmitted(spec, SKIP_REASONS.runBlockedUnknown, "Another step of this run ended in doubt, so the run stopped submitting");
    return false;
  }

  /**
   * The check made just before a step is sent: the run's total so far plus this step's price, at today's price,
   * must fit the cap. A step that cannot be priced does not fit a cap (it is refused, not assumed free).
   */
  private withinSpendCap(spec: ExecStepSpec): boolean {
    const cap = this.options.spendCap;
    if (cap === null) return true;
    const estimate = this.runner.estimate?.(spec) ?? spec.estimate;
    // A prompt-writing call is listed in the plan but is not part of the spend the cap limits.
    if (estimate.unit === "text") return true;
    const provisional = estimate.basis === "provisional";
    const total = estimate.amount === null || provisional ? null : this.spent + estimate.amount;
    if (total === null || total > cap) {
      const code = total === null ? "SPEND_ESTIMATE_UNAVAILABLE" : "SPEND_CAP_EXCEEDED";
      const message = total === null ? (provisional ? "This step has only a provisional price estimate, so the spend cap cannot be checked" : "This step has no price estimate, so the spend cap cannot be checked")
        : `Submitting this step would bring the run to ${total}, over the cap of ${cap}`;
      if (getAttempt(this.core.db, spec.attemptId)?.status === "planned") {
        this.core.failBeforeSubmission(spec.attemptId, Object.assign(new Error(message), { code }));
        this.options.hooks?.onStepNotSubmitted?.(spec, code, message);
      }
      return false;
    }
    this.reserved.set(spec.stepId, total - this.spent);
    this.spent = total;
    return true;
  }
}
