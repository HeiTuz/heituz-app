import type { RuntimeContext } from "../runtimeContext.js";
import type { RunCore } from "../engine/core.js";
import { attemptOfJobRequest, getAttempt } from "../engine/ledger.js";
import { startFalLookup } from "./lookup.js";

/**
 * The explicit "look again" of a client that wants to wait for the answer (a layer decomposition's panel asks `POST /api/inflight/:id/resume` and then reads the
 * library): it asks fal about the request the ledger parked, GET only, and returns when that look-up has ended. Null when the request is not a fal attempt, so the
 * caller can take its other path. A request this process is still waiting on is answered 202 (running) at once, not waited for. It never submits anything: `reconcile` settles what the ledger and the disk can prove and only says that fal has to be asked.
 */
export async function lookAgainAtFal(ctx: RuntimeContext, core: RunCore, requestId: string): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const found = attemptOfJobRequest(core.db, requestId);
  const attempt = found?.attempt;
  if (!attempt || attempt.provider !== "fal") return null;
  const result = await core.reconcile(attempt.id);
  if (result?.action === "needs-lookup" && core.beginLookup(attempt.id)) await startFalLookup(ctx, core, requestId, attempt.id);
  const after = getAttempt(core.db, attempt.id) ?? attempt;
  // This process is still waiting for fal itself: nothing is unavailable, the answer is just not there yet. 202 says so; a 409 would read as a failed look-up.
  if (result?.action === "owner-running") return { status: 202, body: { ok: true, requestId, state: after.status, running: true } };
  if (after.status === "succeeded") return { status: 200, body: { ok: true, requestId, state: after.status } };
  return { status: 409, body: { code: after.reasonCode ?? "FAL_LOOKUP_UNAVAILABLE", error: after.reasonCode ?? "FAL_LOOKUP_UNAVAILABLE", requestId, state: after.status } };
}
