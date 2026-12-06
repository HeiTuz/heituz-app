import type Database from "better-sqlite3";
import { logError } from "../logger.js";
import { COMMIT_STAGES, getAttempt, jobRequestIdOfAttempt, listAttemptsInStates, patchAttempt, transitionAttempt } from "./ledger.js";
import { ownerMayBeRunning, type ProcessStartReader } from "./processIdentity.js";
import { MPW_LANE_PREFIX } from "./mpw/spec.js";
import { hasReceivedFiles } from "./receivedStore.js";
import { recoverCommit } from "./resultCommit.js";
import type { AttemptRecord } from "./records.js";

/**
 * Settling the attempts a process left behind, and looking again at one that is in doubt.
 * Nothing here calls a provider: the evidence is the ledger row, the files that were staged
 * for it, and (for a lane that can be asked) a task id that a separate GET-only resume uses.
 */

export interface RecoveryReport {
  /** Orphaned attempts that were settled by this pass, with the state they ended in. */
  readonly settled: Array<{ attempt: AttemptRecord; requestId: string | null; how: string }>;
  /** Accepted attempts of reconcile-capable lanes: look them up, never resubmit them. */
  readonly resumable: AttemptRecord[];
  /** In-flight attempts owned by another live process; not touched. */
  readonly foreign: AttemptRecord[];
}

export interface RecoveryHost {
  readonly instanceId: string;
  readonly db: Database.Database;
  readonly startTimeOf: ProcessStartReader;
  /** Reads the provider-side receipt of an attempt that never recorded acceptance (KIE). */
  readonly peek?: ((attempt: AttemptRecord, requestId: string | null) => Promise<{ taskId: string } | null>) | undefined;
  /** The library and the recovery folder a commit is finished in. */
  readonly folders: () => { readonly recoveryDir: string; readonly generatedDir: string };
  markAccepted(attemptId: string, taskId: string): void;
}

const MAX_REASON_CHARS = 500;
const clip = (text: string) => (text.length > MAX_REASON_CHARS ? `${text.slice(0, MAX_REASON_CHARS)}...` : text);

/** True when the attempt belongs to a process (or engine instance) that is no longer working on it. */
export function isOrphan(host: Pick<RecoveryHost, "instanceId" | "startTimeOf">, attempt: AttemptRecord): boolean {
  if (attempt.ownerInstance === host.instanceId) return false;
  if (attempt.ownerPid === process.pid) return true;
  return !ownerMayBeRunning(attempt, host.startTimeOf);
}

function mark(host: RecoveryHost, attempt: AttemptRecord, from: AttemptRecord["status"], to: "failed" | "unknown", code: string, reason: string): void {
  transitionAttempt(host.db, { attemptId: attempt.id, from, to, patch: { reasonCode: code, reason, stage: "recovered" } });
}

/**
 * An accepted attempt whose provider can be asked again for free (a task id on a reconcile-capable lane) is never
 * given up as `unknown` just because its result could not be stored or verified here: the bytes are the provider's
 * to hand out again with a GET. It stays `accepted`, parked (`resume-pending`) with the reason, so "look again" and
 * the next start fetch the result anew, and the node stays held in the meantime. False when the attempt is not
 * such an attempt (the caller then settles it as unknown).
 */
export function parkForLookup(db: Database.Database, attempt: AttemptRecord, code: string, reason: string): boolean {
  const current = getAttempt(db, attempt.id);
  if (current?.status !== "accepted" || !current.supportsReconcile || current.providerTaskId === null) return false;
  return patchAttempt(db, current.id, ["accepted"], { stage: "resume-pending", reasonCode: code, reason: clip(reason) });
}

async function recoverCommitStage(host: RecoveryHost, attempt: AttemptRecord): Promise<string> {
  const recovered = await recoverCommit(host.db, attempt, host.folders());
  if (recovered.kind === "succeeded") return `commit-${recovered.how}`;
  const reason = `The app stopped while saving the result and the saved files could not be verified: ${recovered.detail}`;
  if (parkForLookup(host.db, attempt, "ENGINE_COMMIT_EVIDENCE_MISSING", `${reason}; the provider's task will be asked for the result again`)) return "resumable";
  mark(host, attempt, attempt.status, "unknown", "ENGINE_COMMIT_EVIDENCE_MISSING", reason);
  return "unknown-commit-evidence-missing";
}

async function recoverOne(host: RecoveryHost, attempt: AttemptRecord, requestId: string | null): Promise<string> {
  if (attempt.status === "awaiting_user") {
    // The decision was to be made in the process that is gone and its continuation went with it. Nothing was sent.
    transitionAttempt(host.db, { attemptId: attempt.id, from: "awaiting_user", to: "canceled",
      patch: { reasonCode: "ENGINE_RESTARTED_WHILE_AWAITING_USER", reason: "The app stopped while the run waited for a decision; the run cannot continue", stage: "recovered" } });
    return "canceled-awaiting-user";
  }
  if (attempt.status === "planned") {
    mark(host, attempt, "planned", "failed", "ENGINE_INTERRUPTED_BEFORE_SUBMIT", "The app stopped before this request was sent; nothing was submitted");
    return "failed-before-submit";
  }
  // A prompt call (MPW) that the app stopped in the middle of: the text is lost and there is nothing to look up, but nothing was
  // billed per call either (it runs on the user's own subscription), so asking again is not a second payment. It is failed, not
  // unknown, and holds nothing. A prompt call that is billed to credits (the server path, P6) must come back here as unknown.
  if (attempt.status === "submitting" && attempt.provider.startsWith(MPW_LANE_PREFIX) && attempt.billing === "subscription") {
    mark(host, attempt, "submitting", "failed", "ENGINE_RESTARTED_DURING_TEXT_CALL", "The app stopped while the prompt was being written; the text was lost and nothing is owed for it");
    return "failed-text-call";
  }
  // A result that was received (its bytes are in the recovery folder, even if the ledger was not told yet) is finished, not asked for again.
  const received = attempt.received !== null || (await hasReceivedFiles(host.folders().recoveryDir, attempt.id));
  if (received || (attempt.stage !== null && COMMIT_STAGES.includes(attempt.stage))) return recoverCommitStage(host, attempt);
  const fromReceipt = attempt.status === "submitting" && attempt.supportsReconcile ? await host.peek?.(attempt, requestId) : null;
  if (fromReceipt) host.markAccepted(attempt.id, fromReceipt.taskId);
  const latest = getAttempt(host.db, attempt.id)!;
  if (latest.status === "accepted" && latest.supportsReconcile) {
    patchAttempt(host.db, latest.id, ["accepted"], { stage: "resume-pending" });
    return "resumable";
  }
  const accepted = latest.status === "accepted";
  mark(host, latest, latest.status, "unknown", accepted ? "ENGINE_RESTARTED_NOT_RECONCILABLE" : "ENGINE_RESTARTED_DURING_SUBMISSION",
    accepted ? "The app stopped after the provider accepted the work, and this provider cannot be asked again; the outcome is unknown"
      : "The app stopped after the request was committed for sending; whether the provider received it is unknown");
  return accepted ? "unknown-not-reconcilable" : "unknown-during-submission";
}

/**
 * One attempt must not stop the others. When settling it throws, it becomes unknown with
 * RECOVERY_FAILED so that it is out of the in-flight states, and stays recoverable: its commit
 * intent, staged files and task id are untouched, and "look again" can still use them. A planned
 * attempt cannot become unknown (nothing was sent), so it is left for the next pass.
 */
async function recoverGuarded(host: RecoveryHost, attempt: AttemptRecord, requestId: string | null): Promise<string> {
  try {
    return await recoverOne(host, attempt, requestId);
  } catch (error) {
    logError("engine", "recovery_attempt_failed", error, { attemptId: attempt.id });
    const detail = error instanceof Error ? error.message : String(error);
    try {
      const current = getAttempt(host.db, attempt.id);
      if (current && parkForLookup(host.db, current, "RECOVERY_FAILED", `Settling this attempt after a restart failed: ${detail}; the provider's task will be asked for the result again`)) {
        return "resumable";
      }
      if (current && (current.status === "submitting" || current.status === "accepted")) {
        mark(host, current, current.status, "unknown", "RECOVERY_FAILED", clip(`Settling this attempt after a restart failed: ${detail}`));
        return "unknown-recovery-failed";
      }
    } catch (markError) {
      logError("engine", "recovery_failure_mark_failed", markError, { attemptId: attempt.id });
    }
    return "recovery-failed-retry-later";
  }
}

export async function recoverOrphans(host: RecoveryHost, candidates?: readonly AttemptRecord[]): Promise<RecoveryReport> {
  const settled: RecoveryReport["settled"] = [];
  const resumable: AttemptRecord[] = [];
  const foreign: AttemptRecord[] = [];
  for (const attempt of candidates ?? listAttemptsInStates(host.db, ["planned", "submitting", "accepted", "awaiting_user"])) {
    if (attempt.ownerInstance === host.instanceId) continue;
    if (!isOrphan(host, attempt)) { foreign.push(attempt); continue; }
    const requestId = jobRequestIdOfAttempt(host.db, attempt.id);
    const how = await recoverGuarded(host, attempt, requestId);
    const latest = getAttempt(host.db, attempt.id)!;
    if (how === "resumable") resumable.push(latest);
    else settled.push({ attempt: latest, requestId, how });
  }
  return { settled, resumable, foreign };
}

export type ReconcileAction =
  /** The result was found on disk and the attempt is now succeeded. */
  | "settled-from-files"
  /** The attempt was an orphan and has been settled (or parked for a lookup). */
  | "settled-orphan"
  /** The provider's task has to be asked (GET only); the caller starts that. */
  | "needs-lookup"
  /** Nothing in the ledger or on disk settles it. */
  | "still-unknown"
  /** Somebody is working on it right now. */
  | "owner-running"
  | "already-final";

export interface ReconcileResult {
  readonly action: ReconcileAction;
  readonly attempt: AttemptRecord;
  readonly detail?: string;
}

const FINAL: readonly string[] = ["succeeded", "failed", "canceled"];

async function reconcileFromFiles(host: RecoveryHost, attempt: AttemptRecord): Promise<ReconcileResult> {
  const recovered = await recoverCommit(host.db, attempt, host.folders()).catch((error: unknown) => {
    // A disk that still fails is not evidence either way; leave the attempt as it is so it can be tried again.
    logError("engine", "reconcile_commit_failed", error, { attemptId: attempt.id });
    return { kind: "no-evidence" as const, detail: error instanceof Error ? error.message : String(error), transient: true };
  });
  if (recovered.kind === "no-evidence" && "transient" in recovered) {
    return { action: "still-unknown", attempt: getAttempt(host.db, attempt.id)!, detail: recovered.detail };
  }
  const latest = getAttempt(host.db, attempt.id)!;
  if (recovered.kind === "succeeded") return { action: "settled-from-files", attempt: latest };
  if (latest.status !== "unknown") {
    const reason = `The saved result files could not be verified: ${recovered.detail}`;
    // The files are no evidence either way, but the provider can hand the result out again: ask it instead of giving up.
    if (parkForLookup(host.db, latest, "ENGINE_COMMIT_EVIDENCE_MISSING", `${reason}; the provider's task will be asked for the result again`)) {
      return { action: "needs-lookup", attempt: getAttempt(host.db, attempt.id)!, detail: recovered.detail };
    }
    mark(host, latest, latest.status, "unknown", "ENGINE_COMMIT_EVIDENCE_MISSING", reason);
  }
  return { action: "still-unknown", attempt: getAttempt(host.db, attempt.id)!, detail: recovered.detail };
}

/**
 * "Look again" at one attempt. It verifies and finishes what the ledger and the disk can prove
 * (a result that was staged but not linked), settles an attempt whose owner is gone, and for
 * an accepted task says that the provider has to be asked. It never submits anything.
 */
export async function reconcileAttempt(host: RecoveryHost, attemptId: string): Promise<ReconcileResult | null> {
  const attempt = getAttempt(host.db, attemptId);
  if (!attempt) return null;
  if (FINAL.includes(attempt.status)) return { action: "already-final", attempt };
  const mine = attempt.ownerInstance === host.instanceId;
  if (attempt.status !== "unknown" && (mine ? attempt.stage === "committing" : !isOrphan(host, attempt))) {
    return { action: "owner-running", attempt };
  }
  if (attempt.commitIntent || attempt.received || (await hasReceivedFiles(host.folders().recoveryDir, attempt.id))) return reconcileFromFiles(host, attempt);
  if (attempt.status === "unknown") return { action: "still-unknown", attempt };
  if (!mine) {
    const requestId = jobRequestIdOfAttempt(host.db, attempt.id);
    await recoverGuarded(host, attempt, requestId);
    const latest = getAttempt(host.db, attemptId)!;
    return { action: latest.status === "accepted" ? "needs-lookup" : "settled-orphan", attempt: latest };
  }
  const lookup = attempt.status === "accepted" && attempt.supportsReconcile && attempt.providerTaskId !== null && attempt.stage === "resume-pending";
  return { action: lookup ? "needs-lookup" : "owner-running", attempt };
}
