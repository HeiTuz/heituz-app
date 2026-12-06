import { logError } from "../logger.js";
import { ownProcessStartTime } from "../engine/processIdentity.js";
import { config } from "../../config.js";
import type { ExecutionReference, ImageExecutionRequest, SingleImageExecutionResult } from "../providers/execution/types.js";
import { collectFalResult, type FalSettings } from "./collect.js";
import { submissionFailure } from "./failure.js";
import { isFalModel } from "./models.js";
import { buildFalRequest, type FalRequestPlan } from "./payload.js";
import type { FalReceipt, FalReceiptStore } from "./receipt.js";
import { refOfReceipt } from "./receipt.js";
import type { FalReceiptPatch } from "./receipt.js";
import { FalError, type FalAck, type FalCheckpoint, type FalExecutionExtras, type FalQueuePort, type FalRef, type FalSidecarContext } from "./types.js";

/**
 * One fal image, from the node runner's request to the bytes of the image. The order of events is the lane's guarantee:
 *
 *   1. the request is built (nothing is sent; a request that cannot be built is a clean failure);
 *   2. the receipt of THIS ATTEMPT is written, once: `INSERT OR IGNORE` on the attempt id. If it was already there, the POST
 *      was made (or started) before, and this call follows that receipt instead of making another;
 *   3. one POST. An answer with a request id is written to the receipt and handed to the ledger (`onAccepted`) at once;
 *   4. GETs only: status until the request is finished, the result, the file; the file is kept before anything is done with it.
 *
 * Whatever goes wrong after step 3 is a failed look-up, never a reason to POST again.
 */

type NodeRequest = Extract<ImageExecutionRequest, { surface: "node" }> & { fal: FalExecutionExtras };

/** Who an attempt is, for its receipt: the same four facts whether the request is a node's image or a layer decomposition. */
export interface FalSubject {
  readonly attemptId: string;
  readonly jobRequestId: string;
  readonly modelId: string;
  readonly context: FalSidecarContext;
}

const subjectOf = (request: NodeRequest): FalSubject => ({ attemptId: request.fal.attemptId, jobRequestId: request.fal.jobRequestId, modelId: request.options.model, context: request.fal.context });

export interface FalExecutionDeps {
  readonly port: FalQueuePort;
  readonly receipts: FalReceiptStore;
  readonly settings: FalSettings;
  /** How long one run waits for fal before the attempt is parked for a look-up. */
  readonly timeoutMs: number;
  readonly checkpoint?: FalCheckpoint | undefined;
}

/** The edit source first, then the references - except in a parent-only step, which sends the source alone. */
function inputImages(request: NodeRequest): Array<{ b64: string; mime?: string | null | undefined }> {
  const references: ExecutionReference[] = request.contextMode === "parent-only" ? [] : request.references;
  return [...(request.sourceImage ? [{ b64: request.sourceImage }] : []), ...references.map((ref) => ({ b64: ref.b64, mime: ref.detectedMime ?? ref.declaredMime }))];
}

function newReceipt(subject: FalSubject, plan: FalRequestPlan, now: number): FalReceipt {
  const startedAt = ownProcessStartTime();
  return { schema: "imggen2.fal-receipt/1", attemptId: subject.attemptId, jobRequestId: subject.jobRequestId, modelId: subject.modelId,
    endpointId: plan.endpointId, fingerprint: plan.fingerprint, submittedAt: now, ownerPid: process.pid, ...(startedAt === null ? {} : { ownerStartedAt: startedAt }),
    lifecycleSeconds: config.fal.objectLifecycleSeconds, context: subject.context, status: "submitting" };
}

/** The receipt an earlier call of this attempt left: the way on if it has a request id, a stop if it does not. */
function followExisting(existing: FalReceipt | null): FalRef {
  const ref = existing ? refOfReceipt(existing) : null;
  if (ref) return ref;
  if (existing?.status === "failed" && existing.failure) throw new FalError(existing.failure.code, "An earlier submission of this attempt was refused", { outcome: "failed" });
  throw new FalError("FAL_SUBMISSION_UNKNOWN", "An earlier submission of this attempt left no request id; it is not sent again", { outcome: "unknown" });
}

/**
 * Writes to the receipt without letting a failed write decide what happened at fal. Tried twice; a write that still fails is
 * logged and reported to the caller, which goes on with what it knows (the request id is also in the ledger, see `onAccepted`).
 */
function writeReceipt(deps: FalExecutionDeps, attemptId: string, patch: FalReceiptPatch): boolean {
  for (let tries = 0; tries < 2; tries++) {
    try {
      deps.receipts.update(attemptId, patch);
      return true;
    } catch (error) {
      logError("fal", "receipt_write_failed", error, { attemptId, tries: tries + 1 });
    }
  }
  return false;
}

/** The one POST. Whatever goes wrong before an answer with a request id says only that the request may exist. */
async function post(deps: FalExecutionDeps, attemptId: string, plan: FalRequestPlan, signal: AbortSignal): Promise<FalAck> {
  try {
    return await deps.port.submit({ endpointId: plan.endpointId, payload: plan.payload, signal, attemptId,
      options: { startTimeoutSeconds: config.fal.requestStartTimeoutSeconds, lifecycleSeconds: config.fal.objectLifecycleSeconds } });
  } catch (error) {
    const failure = submissionFailure(error);
    // A refusal (`failed`) never entered the queue, so nothing was charged; an answer that was lost may have been.
    const refused = failure.outcome === "failed";
    writeReceipt(deps, attemptId, { status: refused ? "failed" : "unknown", failure: { code: failure.code, charge: refused ? "none" : "unknown" } });
    throw failure;
  }
}

export async function submitOnce(deps: FalExecutionDeps, subject: FalSubject, plan: FalRequestPlan, signal: AbortSignal): Promise<FalRef> {
  const { attemptId } = subject;
  if (deps.receipts.read(attemptId) === null) refuseRepeatedChargeableFailure(deps, plan);
  if (!deps.receipts.reserve(newReceipt(subject, plan, deps.settings.now()))) return followExisting(deps.receipts.read(attemptId));
  await deps.checkpoint?.("receipt-reserved");
  const ack = await post(deps, attemptId, plan, signal);
  await deps.checkpoint?.("post-answered");
  // The request exists and has an id. A receipt that cannot be updated must not take the id away from the ledger: the ack is returned
  // either way, `onAccepted` hands it over, and a look-up rebuilds the receipt's address from the ledger's copy of the id.
  writeReceipt(deps, attemptId, { status: "accepted", requestId: ack.requestId, statusUrl: ack.statusUrl, responseUrl: ack.responseUrl,
    cancelUrl: ack.cancelUrl, urlsDerived: ack.urlsDerived });
  await deps.checkpoint?.("receipt-accepted");
  return ack;
}

/**
 * The same request that fal already ended in failure, charged or possibly charged, `chargeableFailureLimit` times within the window
 * is not sent again: each try may cost money and ends the same way. A different prompt, size or model is a different request.
 *
 * This is the whole of the guard as things stand (an open decision for the user): such a failure is fal saying there is no result, so
 * it holds nothing and the user may send a changed request. It bounds the repeat of one request; it does not bound spend across edits
 * (account-level limits belong to the credit policy of P6). Do not mistake it for the I1 hold, which is for a result that is in doubt.
 */
function refuseRepeatedChargeableFailure(deps: FalExecutionDeps, plan: FalRequestPlan): void {
  const since = deps.settings.now() - config.fal.chargeableFailureWindowMs;
  if (deps.receipts.countChargeableFailures(plan.fingerprint, since) < config.fal.chargeableFailureLimit) return;
  throw new FalError("FAL_REPEATED_CHARGEABLE_FAILURE", "fal has refused this same request more than once and may have charged for it; change the request before sending it again", { outcome: "failed" });
}

/** The user stopped waiting. A queued request is removed by fal; one that already runs may still finish, which the ledger keeps holding. */
export async function cancelAtFal(deps: FalExecutionDeps, attemptId: string, ref: FalRef, lastState: string | null): Promise<void> {
  let code = "ERROR";
  try {
    code = (await deps.port.cancel(ref, AbortSignal.timeout(config.fal.cancelTimeoutMs))).code;
  } catch (error) {
    logError("fal", "cancel_failed", error, { attemptId });
  }
  // A failed write is logged, not thrown: it must not replace the abort error the caller is about to rethrow.
  writeReceipt(deps, attemptId, { canceled: true, cancel: { at: deps.settings.now(), code, lastState } });
}

export async function executeFalImage(deps: FalExecutionDeps, request: NodeRequest): Promise<SingleImageExecutionResult> {
  const { options, fal } = request;
  if (!isFalModel(options.model)) throw new FalError("FAL_MODEL_INVALID", "Unsupported fal model", { outcome: "failed" });
  const plan = await buildFalRequest({ model: options.model, size: options.size, quality: options.quality, format: fal.format, prompt: request.prompt,
    images: inputImages(request), referenceMaxB64Bytes: config.fal.referenceMaxB64Bytes, maxBodyBytes: config.fal.maxBodyBytes });
  const local = AbortSignal.any([request.signal, AbortSignal.timeout(deps.timeoutMs)]);
  let ref: FalRef | null = null;
  let lastState: string | null = null;
  try {
    ref = await submitOnce(deps, subjectOf(request), plan, local);
    request.onAccepted?.({ taskId: ref.requestId });
    const collected = await collectFalResult({ port: deps.port, receipts: deps.receipts, settings: deps.settings, attemptId: fal.attemptId, ref, signal: local },
      { keep: fal.keep, onQueue: fal.onQueue, onState: (state) => { lastState = state; }, checkpoint: deps.checkpoint });
    return { b64: collected.b64, mime: collected.mime, usage: null, webSearchCalls: 0, effectiveModel: options.model, providerMeta: { fal: collected.facts } };
  } catch (error) {
    if (request.signal.aborted) {
      if (ref) await cancelAtFal(deps, fal.attemptId, ref, lastState);
      throw error;
    }
    if (ref && local.aborted) throw new FalError("FAL_LOCAL_WAIT_TIMEOUT", "Waited for fal as long as one run may; the request is looked up again later", { outcome: "unknown", cause: error });
    throw error;
  }
}
