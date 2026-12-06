import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { config } from "../../config.js";
import { getDb } from "../db.js";
import { GENERATION_CANCELED_CODE, makeGenerationCanceledError } from "../generationCancel.js";
import { classifyDispatchError, type Classified } from "./classify.js";
import { getAttempt, listOpenAttemptsOfNode, transitionAttempt, patchAttempt } from "./ledger.js";
import { ownProcessStartTime, processStartTime, type ProcessStartReader } from "./processIdentity.js";
import { parkForLookup, reconcileAttempt, recoverOrphans, type ReconcileResult, type RecoveryHost, type RecoveryReport } from "./recovery.js";
import { commitResult, finishProgressive, PublishSession, type CommittedResult, type PublishedFile, type ResultItem, type ResultToCommit } from "./resultCommit.js";
import { saveReceived } from "./receivedStore.js";
import { logError } from "../logger.js";
import type { AttemptRecord } from "./records.js";

/**
 * Drives one attempt through the ledger: commit "submitting" before the provider is called,
 * record acceptance, publish the result atomically, and settle every failure as failed,
 * unknown or canceled. It knows nothing about nodes, HTTP or SSE; the node runner on top
 * of it supplies a driver and turns outcomes into responses.
 *
 * One rule runs through all of it: once a provider has returned a result, that result is
 * stored. A cancel that arrives afterwards, a failure while writing it, a process that died
 * halfway: none of these discards it; the attempt either succeeds with it or stays open (or
 * unknown) with the staged bytes kept for the next try. A KIE result that could not even be
 * staged is fetched again by the GET-only lookup its task id allows.
 *
 * The other half is about the user's cancel: it is a plain `canceled` only if the request had
 * not been submitted. After that it is `unknown` (CANCELED_AFTER_SUBMIT), see classify.ts.
 */

export type EngineCheckpoint =
  | "run-created" | "submitting-committed" | "provider-returned" | "commit-intent-recorded" | "commit-linked";

export interface EngineHooks {
  /** Test seam: awaited at each named point. A test kills the process or throws here. */
  checkpoint?(name: EngineCheckpoint, info: { attemptId: string }): void | Promise<void>;
}

export interface DispatchIo {
  readonly signal: AbortSignal;
  /** The provider confirmed the work; record its id so a restart can look it up. */
  accepted(taskId: string): void;
  /** True when this attempt was already accepted before (re-attached after a restart). */
  readonly resume: boolean;
  readonly taskId: string | null;
  /**
   * Publishes one result of this call now, while the call is still running (a sequence delivers its images over time).
   * Null when an earlier one could not be published and this one waits for the close of the attempt. A call that uses
   * this returns `{ progressive: { remaining } }` from `dispatch`.
   */
  publish(item: ResultItem): Promise<PublishedFile | null>;
  /**
   * Keeps the bytes the provider just returned in the recovery folder, before anything is done with them (a content check,
   * a re-encode, a file name). A dispatch that post-processes what it received calls this first, so that a post-processing
   * failure - an exception, a content verdict - does not cost the paid image: the attempt records where the bytes are
   * (`received`), and a later commit of the same attempt replaces them with the final description. Best effort: when the
   * recovery folder cannot be written the normal commit path still tries to keep them.
   */
  keep(item: ResultItem): Promise<void>;
}

export interface StepDriver {
  dispatch(io: DispatchIo): Promise<ResultToCommit>;
}

/** Where in the attempt a failure happened: while the provider was being called, or while saving its result. */
export type FailurePhase = "dispatch" | "commit";

export type AttemptOutcome =
  | { readonly state: "succeeded"; readonly attempt: AttemptRecord; readonly committed: CommittedResult }
  | { readonly state: "failed" | "unknown" | "canceled" | "accepted" | "commit-pending"; readonly attempt: AttemptRecord; readonly error: unknown;
      readonly classified: Classified; readonly phase: FailurePhase };

export interface DriveInput {
  readonly attemptId: string;
  readonly driver: StepDriver;
  readonly signal: AbortSignal;
  readonly isCanceled: () => boolean;
  readonly generatedDir: string;
  /** Continue an attempt that is already accepted instead of starting it. */
  readonly resume?: boolean;
  /** The attempt was already moved to `submitting` by `start`; the caller prepared the provider call in between. */
  readonly started?: boolean;
}

export type { RecoveryReport } from "./recovery.js";
export { processAlive } from "./processIdentity.js";

export interface RunCoreOptions {
  readonly db?: () => Database.Database;
  readonly hooks?: EngineHooks;
  readonly instanceId?: string;
  /** Reads the provider-side receipt of an attempt that never recorded acceptance (KIE). */
  readonly peekProviderTask?: RecoveryHost["peek"];
  /** Test seam: how another process's start time is read. */
  readonly startTimeOf?: ProcessStartReader;
  /** Where the provider's bytes are kept before they are staged in the library, and where the library is. Default: the config. */
  readonly folders?: () => { readonly recoveryDir: string; readonly generatedDir: string };
}

const MAX_REASON_CHARS = 500;
const clip = (text: string) => (text.length > MAX_REASON_CHARS ? `${text.slice(0, MAX_REASON_CHARS)}...` : text);

export type GateDecision = "approved" | "rejected" | "canceled";

export class RunCore {
  readonly instanceId: string;
  /** Steps waiting for the user, by attempt id: what to resume with when the answer (or the cancel) arrives. */
  private readonly gates = new Map<string, (decision: GateDecision) => void>();
  /** When this process started; written with every attempt it owns so a recycled pid is not mistaken for it. */
  readonly ownerStartedAt: number | null;
  private readonly openDb: () => Database.Database;
  private readonly hooks: EngineHooks;
  private readonly peek: RunCoreOptions["peekProviderTask"];
  private readonly startTimeOf: ProcessStartReader;
  private readonly folders: NonNullable<RunCoreOptions["folders"]>;

  constructor(options: RunCoreOptions = {}) {
    this.folders = options.folders ?? (() => ({ recoveryDir: config.storage.recoveryDir, generatedDir: config.storage.generatedDir }));
    this.instanceId = options.instanceId ?? randomUUID();
    this.openDb = options.db ?? getDb;
    this.hooks = options.hooks ?? {};
    this.peek = options.peekProviderTask;
    this.startTimeOf = options.startTimeOf ?? processStartTime;
    this.ownerStartedAt = ownProcessStartTime(options.startTimeOf);
  }

  get db(): Database.Database { return this.openDb(); }

  checkpoint(name: EngineCheckpoint, attemptId: string): void | Promise<void> {
    return this.hooks.checkpoint?.(name, { attemptId });
  }

  private ownership() {
    return { ownerPid: process.pid, ownerInstance: this.instanceId, ownerStartedAt: this.ownerStartedAt };
  }

  /** planned -> submitting. Commits before the first byte can leave the process. */
  beginSubmission(attemptId: string): AttemptRecord | null {
    return transitionAttempt(this.db, { attemptId, from: "planned", to: "submitting", patch: { stage: "dispatching", ...this.ownership() } });
  }

  /** The provider confirmed the work. Idempotent for the same task id. */
  markAccepted(attemptId: string, taskId: string): void {
    const current = getAttempt(this.db, attemptId);
    if (current?.status !== "submitting") return;
    transitionAttempt(this.db, { attemptId, from: "submitting", to: "accepted", patch: { providerTaskId: taskId, stage: "provider-accepted" } });
  }

  /**
   * A step that needs the user's decision before the run goes on: planned -> awaiting_user, then this waits for
   * `respondToGate` or `releaseGate`. Nothing is sent to a provider for such a step. If the attempt can no longer
   * be moved (the run was canceled first) the answer is `canceled` at once.
   */
  awaitUser(attemptId: string): Promise<GateDecision> {
    const moved = transitionAttempt(this.db, { attemptId, from: "planned", to: "awaiting_user", patch: { stage: "awaiting-user", ...this.ownership() } });
    if (!moved) return Promise.resolve("canceled");
    return new Promise<GateDecision>((resolve) => { this.gates.set(attemptId, resolve); });
  }

  /** The user's answer to a waiting step. `approve` lets the steps after it run; `reject` fails it, and they are skipped. */
  respondToGate(attemptId: string, decision: "approve" | "reject"): GateDecision | "not-waiting" {
    const approve = decision === "approve";
    const moved = transitionAttempt(this.db, { attemptId, from: "awaiting_user", to: approve ? "succeeded" : "failed",
      patch: approve ? { stage: "approved" } : { stage: "rejected", reasonCode: "USER_REJECTED", reason: "The user rejected this step" } });
    if (!moved) return "not-waiting";
    this.releaseGate(attemptId, approve ? "approved" : "rejected");
    return approve ? "approved" : "rejected";
  }

  /** Wakes the continuation of a waiting step (after the ledger already holds the outcome). */
  releaseGate(attemptId: string, decision: GateDecision): void {
    const resume = this.gates.get(attemptId);
    this.gates.delete(attemptId);
    resume?.(decision);
  }

  /** Takes over an orphaned attempt of a previous process (a reconcile-capable one being resumed). */
  adopt(attemptId: string): boolean {
    return patchAttempt(this.db, attemptId, ["submitting", "accepted"], { ...this.ownership(), stage: "resumed" });
  }

  /**
   * The user asked to look again at an accepted task that is only waiting to be looked up. The attempt
   * is taken over (stage `resumed`) before the lookup starts, so nothing else starts one beside it and
   * a reader sees it as being worked on. False when it is not parked.
   */
  beginLookup(attemptId: string): boolean {
    const attempt = getAttempt(this.db, attemptId);
    return attempt?.status === "accepted" && attempt.stage === "resume-pending" && this.adopt(attemptId);
  }

  /** A lookup that ended without settling the attempt (it never started, or could not run) parks it again, with the reason. */
  parkIdleLookup(attemptId: string, reasonCode: string, reason: string): void {
    const attempt = getAttempt(this.db, attemptId);
    if (attempt?.status !== "accepted" || attempt.stage !== "resumed" || attempt.ownerInstance !== this.instanceId) return;
    patchAttempt(this.db, attemptId, ["accepted"], { stage: "resume-pending", reasonCode, reason: clip(reason) });
  }

  /**
   * planned -> submitting, committed before anything for this attempt is sent or prepared. A caller whose provider
   * call needs preparation that already reaches out (a lane that plans first) starts its attempts, prepares, and then
   * drives them with `started: true`. A cancel that came before this point ends the attempt `canceled` (nothing was
   * sent) and is returned as its outcome; otherwise null.
   */
  async start(attemptId: string, input: { readonly signal: AbortSignal; readonly isCanceled: () => boolean }): Promise<AttemptOutcome | null> {
    if (input.signal.aborted || input.isCanceled()) {
      // The cancel came before the attempt was submitted (the job was canceled between the answer to the client and
      // here): nothing was sent, so it is a plain cancel and the node is free. After `beginSubmission` it could not be.
      const canceled = transitionAttempt(this.db, { attemptId, from: "planned", to: "canceled",
        patch: { reasonCode: GENERATION_CANCELED_CODE, reason: "Canceled by the user before the request was submitted", stage: "canceled" } });
      if (canceled) {
        return { state: "canceled", attempt: canceled, error: makeGenerationCanceledError(), phase: "dispatch",
          classified: { state: "canceled", code: GENERATION_CANCELED_CODE, reason: "Canceled by the user", resumable: false } };
      }
    }
    if (!this.beginSubmission(attemptId)) {
      throw Object.assign(new Error("The attempt is not in the planned state"), { code: "ATTEMPT_NOT_PLANNED" });
    }
    await this.checkpoint("submitting-committed", attemptId);
    return null;
  }

  async drive(input: DriveInput): Promise<AttemptOutcome> {
    const { attemptId } = input;
    if (!input.resume && !input.started) {
      const canceled = await this.start(attemptId, input);
      if (canceled) return canceled;
    } else if (input.resume) {
      await this.checkpoint("submitting-committed", attemptId);
    }
    let output: ResultToCommit;
    const before = getAttempt(this.db, attemptId)!;
    const folders = this.folders();
    const session = new PublishSession(this.db, attemptId, before.outputNodeId, input.generatedDir, {
      recoveryDir: folders.recoveryDir, checkpoint: (name) => this.checkpoint(name, attemptId) });
    try {
      output = await input.driver.dispatch({ signal: input.signal, resume: Boolean(input.resume), taskId: before.providerTaskId,
        accepted: (taskId) => this.markAccepted(attemptId, taskId), publish: (item) => session.add(item),
        keep: (item) => this.keepReceived(attemptId, item) });
    } catch (error) {
      // Results that already reached the library or the recovery folder are the call's result, whatever ended it.
      if (session.count > 0) return this.commit(input, { b64: "", ext: "png", meta: {}, progressive: { remaining: [] },
        note: { reasonCode: "RESULT_PARTIAL", reason: `The call ended with an error after some of its results had arrived: ${error instanceof Error ? error.message : String(error)}`.slice(0, 480) } },
      input.isCanceled(), session);
      return this.settleFailure(attemptId, error, input.isCanceled(), "dispatch");
    }
    await this.checkpoint("provider-returned", attemptId);
    // A cancel that is noticed only now arrived after the provider had answered. The result exists
    // and may have been paid for, so it is stored and the attempt says the cancel came too late.
    return this.commit(input, output, input.isCanceled(), session);
  }

  private async keepReceived(attemptId: string, item: ResultItem): Promise<void> {
    try {
      const received = await saveReceived(this.folders().recoveryDir, attemptId, [{ b64: item.b64, ext: item.ext, meta: item.meta,
        ...(item.fileName ? { fileName: item.fileName } : {}), ...(item.embedMetadata === false ? { embedMetadata: false } : {}) }]);
      patchAttempt(this.db, attemptId, ["submitting", "accepted"], { received, stage: "received" });
    } catch (error) {
      logError("engine", "received_keep_failed", error, { attemptId });
    }
  }

  private async commit(input: DriveInput, output: ResultToCommit, canceledAfterResult: boolean, session: PublishSession): Promise<AttemptOutcome> {
    const attempt = getAttempt(this.db, input.attemptId)!;
    const options = { checkpoint: (name: "commit-intent-recorded" | "commit-linked") => this.checkpoint(name, attempt.id), canceledAfterResult,
      recoveryDir: this.folders().recoveryDir };
    try {
      const committed = session.count > 0 || output.progressive
        ? await finishProgressive(session, output, options)
        : await commitResult(this.db, attempt, output, input.generatedDir, options);
      return { state: "succeeded", attempt: getAttempt(this.db, attempt.id)!, committed };
    } catch (error) {
      return await this.settleCommitFailure(input.attemptId, error);
    }
  }

  /**
   * The provider produced a result that could not be stored. That is not a clean failure: it may
   * have been billed. Two things keep it from being lost:
   *  - the commit intent was recorded, or the provider's bytes were kept in the recovery folder: the files hold the
   *    result, so the attempt stays open (stage commit-failed) for a retry - "look again", or the recovery pass of
   *    the next start;
   *  - no intent yet, but the provider's task id is known on a lane that can be asked (KIE): the bytes
   *    were not staged, yet the provider hands them out again with a GET. The attempt stays accepted
   *    and parked (stage resume-pending, reason RESULT_COMMIT_FAILED) so the lookup fetches them anew.
   * Only when neither holds - nothing can bring the result back - is the attempt unknown.
   */
  private async settleCommitFailure(attemptId: string, error: unknown): Promise<AttemptOutcome> {
    const detail = error instanceof Error ? error.message : String(error);
    const classified: Classified = { state: "unknown", code: "RESULT_COMMIT_FAILED", reason: `Result could not be stored: ${detail}`, resumable: false };
    const current = getAttempt(this.db, attemptId)!;
    const open = current.status === "submitting" || current.status === "accepted";
    if (open && (current.commitIntent !== null || current.received !== null)) {
      patchAttempt(this.db, attemptId, [current.status], { stage: "commit-failed", reasonCode: classified.code, reason: clip(classified.reason) });
      return { state: "commit-pending", attempt: getAttempt(this.db, attemptId)!, error, classified, phase: "commit" };
    }
    if (open && parkForLookup(this.db, current, classified.code, classified.reason)) {
      return { state: "commit-pending", attempt: getAttempt(this.db, attemptId)!, error, classified, phase: "commit" };
    }
    return this.settle(attemptId, error, classified, "commit");
  }

  settleFailure(attemptId: string, error: unknown, canceled: boolean, phase: FailurePhase = "dispatch"): AttemptOutcome {
    const attempt = getAttempt(this.db, attemptId)!;
    const classified = classifyDispatchError(error, { canceled, hasTaskId: Boolean(attempt.providerTaskId), supportsReconcile: attempt.supportsReconcile,
      submitted: attempt.submittedAt !== null });
    return this.settle(attemptId, error, classified, phase);
  }

  private settle(attemptId: string, error: unknown, classified: Classified, phase: FailurePhase): AttemptOutcome {
    const current = getAttempt(this.db, attemptId)!;
    if (classified.resumable && current.status === "accepted") {
      patchAttempt(this.db, attemptId, ["accepted"], { stage: "resume-pending", reasonCode: classified.code, reason: clip(classified.reason) });
      return { state: "accepted", attempt: getAttempt(this.db, attemptId)!, error, classified, phase };
    }
    // The provider's bytes were kept before a post-processing step refused or lost them: say where they are.
    const kept = current.received !== null;
    const moved = transitionAttempt(this.db, { attemptId, from: ["submitting", "accepted"], to: classified.state,
      patch: { reasonCode: classified.code, stage: kept ? "settled-result-kept" : "settled",
        reason: clip(kept ? `${classified.reason} The image the provider returned is kept in the recovery folder (${current.received!.dir}).` : classified.reason) } });
    return { state: classified.state, attempt: moved ?? getAttempt(this.db, attemptId)!, error, classified, phase };
  }

  /** planned attempt that fails before any submission (validation, preparation). Nothing was sent. */
  failBeforeSubmission(attemptId: string, error: unknown): AttemptRecord {
    const detail = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: string } | null)?.code ?? "PREPARATION_FAILED";
    return transitionAttempt(this.db, { attemptId, from: "planned", to: "failed",
      patch: { reasonCode: code, reason: clip(detail), stage: "not-sent" } }) ?? getAttempt(this.db, attemptId)!;
  }

  private get host(): RecoveryHost {
    return { instanceId: this.instanceId, db: this.db, startTimeOf: this.startTimeOf, peek: this.peek, folders: this.folders,
      markAccepted: (attemptId, taskId) => this.markAccepted(attemptId, taskId) };
  }

  /** Settles whatever a previous process left in flight, and re-checks owners that may have died since. Never calls a provider. */
  recover(): Promise<RecoveryReport> {
    return recoverOrphans(this.host);
  }

  /**
   * The same check for one node, made when somebody wants to use it: an attempt whose owner died
   * after the last pass must not keep the node busy until the next sweep.
   */
  settleDeadOwnersOfNode(sessionId: string, nodeId: string): Promise<RecoveryReport> {
    return recoverOrphans(this.host, listOpenAttemptsOfNode(this.db, sessionId, nodeId));
  }

  /** The same check for the open attempts among these (the runs a client is about to read). */
  settleDeadOwnersOf(attempts: readonly AttemptRecord[]): Promise<RecoveryReport> {
    return recoverOrphans(this.host, attempts.filter((attempt) => attempt.status === "planned" || attempt.status === "submitting" || attempt.status === "accepted" || attempt.status === "awaiting_user"));
  }

  /** "Look again" at an attempt in doubt. See reconcileAttempt. */
  reconcile(attemptId: string): Promise<ReconcileResult | null> {
    return reconcileAttempt(this.host, attemptId);
  }
}
