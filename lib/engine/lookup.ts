import type { RuntimeContext } from "../runtimeContext.js";
import { forgetCanceledTombstone, isJobCanceled } from "../inflight.js";
import { resumeKieJob } from "../kie/recovery.js";
import { clearKieCanceled, markKieCanceled } from "../kie/recoveryStore.js";
import { createDbKieTaskStore } from "../kie/dbTaskStore.js";
import { logError } from "../logger.js";
import type { RunCore } from "./core.js";
import { getAttempt } from "./ledger.js";

/**
 * Lifts the "canceled" marks a user's cancel left on a KIE job (the receipt's flag and the job registry's tombstone)
 * so that the lookup the user asked for can run. The marks exist to keep an automatic restart, or a late retry, from
 * resuming a job the user stopped; the user's own "look again" is the explicit request to ask KIE about the task, and
 * the lookup is GET only. Returns whether there was a mark to lift, so it can be put back if the lookup settles
 * nothing. Failing to read or clear never blocks the lookup.
 */
async function liftUserCancel(requestId: string): Promise<boolean> {
  try {
    const wasCanceled = (await createDbKieTaskStore().read(requestId))?.canceled === true || isJobCanceled(requestId);
    if (wasCanceled) {
      clearKieCanceled(requestId);
      forgetCanceledTombstone(requestId);
    }
    return wasCanceled;
  } catch (error) {
    logError("engine", "lookup_cancel_release_failed", error, { requestId });
    return false;
  }
}

/**
 * The GET-only lookup of an accepted task, in the background. Whatever happens, the attempt is not left looking
 * busy: `beginLookup` took it over (stage `resumed`) before this starts, and it is parked again unless the lookup
 * settled it. A cancel mark lifted for the lookup is put back when the result did not arrive, so the next start does
 * not resume a job the user stopped on its own.
 */
export async function startKieLookup(ctx: RuntimeContext, core: RunCore, requestId: string, attemptId: string): Promise<void> {
  const liftedCancel = await liftUserCancel(requestId);
  try {
    await resumeKieJob(ctx, requestId);
  } catch (error) {
    logError("engine", "reconcile_lookup_failed", error, { requestId });
    core.parkIdleLookup(attemptId, (error as { code?: string } | null)?.code ?? "LOOKUP_FAILED", error instanceof Error ? error.message : String(error));
  } finally {
    core.parkIdleLookup(attemptId, "LOOKUP_NOT_RUN", "The lookup ended without an answer from the provider");
    if (liftedCancel && getAttempt(core.db, attemptId)?.status !== "succeeded") {
      try { markKieCanceled(requestId); } catch (error) { logError("engine", "lookup_cancel_restore_failed", error, { requestId }); }
    }
  }
}
