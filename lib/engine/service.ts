import { config } from "../../config.js";
import { createDbKieTaskStore } from "../kie/dbTaskStore.js";
import { createDbFalReceiptStore } from "../fal/receipt.js";
import { finishJob } from "../inflight.js";
import { logError, logEvent } from "../logger.js";
import { RunCore, type RecoveryReport } from "./core.js";
import type { AttemptRecord } from "./records.js";
import { cleanupOrphanStaging, cleanupReceivedFolders } from "./stagingCleanup.js";

let core: RunCore | undefined;

/** The process-wide engine. Tests that restart the "process" in place swap it with setRunCoreForTests. */
export function getRunCore(): RunCore {
  core ??= new RunCore({ peekProviderTask: peekProviderReceipt });
  return core;
}

export function setRunCoreForTests(next: RunCore | undefined): void {
  core = next;
  recovery = undefined;
}

/**
 * A lane that writes its own receipt before it calls the provider can tell the ledger, after a restart, that the provider did
 * accept the work. KIE keys its receipt by the job id, fal by the attempt id (one attempt, one POST).
 */
export async function peekProviderReceipt(attempt: AttemptRecord, requestId: string | null): Promise<{ taskId: string } | null> {
  if (attempt.provider === "fal") {
    const receipt = createDbFalReceiptStore().read(attempt.id);
    return receipt?.requestId ? { taskId: receipt.requestId } : null;
  }
  if (attempt.provider !== "kie" || !requestId) return null;
  const receipt = await createDbKieTaskStore().read(requestId);
  return receipt?.taskId ? { taskId: receipt.taskId } : null;
}

/**
 * The in-flight registry and the terminal-job cache are views for the UI; the ledger is the
 * record. After a restart settles attempts, the registry is told how they ended so the UI's
 * polling sees the same outcome the ledger holds, instead of waiting for its TTL.
 */
export function syncJobsAfterRecovery(report: RecoveryReport): void {
  for (const { attempt, requestId, how } of report.settled) {
    if (!requestId) continue;
    try {
      if (attempt.status === "succeeded") {
        finishJob(requestId, { status: "completed", httpStatus: 200, meta: { nodeId: attempt.outputNodeId, filename: attempt.resultFilename, recovered: how } });
      } else if (attempt.status === "unknown") {
        // The UI already knows this terminal code as "the provider may have finished; look at the
        // history before trying again" and offers no retry button for it, which is what unknown means.
        finishJob(requestId, { status: "error", httpStatus: 504, errorCode: "JOB_TRACKING_TIMEOUT",
          meta: { outcome: "unknown", reasonCode: attempt.reasonCode, recovered: how } });
      } else {
        finishJob(requestId, { status: "error", httpStatus: 500, errorCode: attempt.reasonCode ?? "ENGINE_RECOVERED",
          meta: { outcome: attempt.status, recovered: how } });
      }
    } catch (error) {
      logError("engine", "recovery_job_sync_failed", error, { requestId });
    }
  }
}

export async function runLedgerRecovery(target: RunCore = getRunCore()): Promise<RecoveryReport> {
  const report = await target.recover();
  syncJobsAfterRecovery(report);
  logEvent("engine", "recovery", { settled: report.settled.length, resumable: report.resumable.length, foreign: report.foreign.length,
    outcomes: report.settled.map((entry) => `${entry.attempt.id}:${entry.how}`).join(",") });
  return report;
}

let recovery: Promise<RecoveryReport | null> | undefined;
let sweepTimer: NodeJS.Timeout | undefined;

/** Starts the one-time recovery pass of this process; later calls share it. Never rejects. */
export function startLedgerRecovery(): Promise<RecoveryReport | null> {
  recovery ??= runLedgerRecovery().catch((error: unknown) => {
    logError("engine", "recovery_failed", error);
    return null;
  });
  return recovery;
}

/** Resolves once the recovery pass finished, or at once if none was started. */
export async function ledgerRecoveryDone(): Promise<void> {
  await recovery;
}

/** Looks again at attempts whose owning process may have died since the last pass. Never rejects. */
export async function runOwnerSweep(): Promise<void> {
  try {
    const report = await getRunCore().recover();
    syncJobsAfterRecovery(report);
    if (report.settled.length) logEvent("engine", "sweep", { settled: report.settled.length, outcomes: report.settled.map((entry) => `${entry.attempt.id}:${entry.how}`).join(",") });
  } catch (error) {
    logError("engine", "sweep_failed", error);
  }
}

/**
 * What the engine does for the life of the process: settle what a previous process left (once,
 * at start), clear staging files nothing refers to (once), and keep re-checking owners that may
 * have died afterwards. The timer is unref'd, so it never keeps the process alive.
 */
export function startEngineMaintenance(generatedDir: string): Promise<RecoveryReport | null> {
  const first = startLedgerRecovery();
  void first.then(async () => {
    await cleanupOrphanStaging(getRunCore().db, generatedDir, { minAgeMs: config.engine.stagingOrphanMinAgeMs });
    await cleanupReceivedFolders(getRunCore().db, config.storage.recoveryDir, { minAgeMs: config.engine.stagingOrphanMinAgeMs });
  })
    .catch((error: unknown) => logError("engine", "staging_cleanup_failed", error));
  sweepTimer ??= setInterval(() => void runOwnerSweep(), config.engine.foreignSweepMs);
  sweepTimer.unref();
  return first;
}

export function stopEngineMaintenanceForTests(): void {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = undefined;
}
