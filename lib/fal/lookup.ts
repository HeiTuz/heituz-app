import { logError, logEvent } from "../logger.js";
import { config } from "../../config.js";
import type { RuntimeContext } from "../runtimeContext.js";
import { forgetCanceledTombstone, finishJob, isJobCanceled, listJobs, registerJobAbortController, startJob } from "../inflight.js";
import { publishJobEvent } from "../ssePublish.js";
import type { RunCore, StepDriver } from "../engine/core.js";
import { getAttempt, jobRequestIdOfAttempt, listAttemptsInStates } from "../engine/ledger.js";
import { resultOrigin } from "../engine/nodeRun.js";
import type { AttemptRecord } from "../engine/records.js";
import { sidecarMetaOf, type SidecarSource } from "../engine/sidecar.js";
import type { ResultToCommit } from "../engine/resultCommit.js";
import { LAYERS_MODEL_ID } from "../../shared/workflow/splitNodes.js";
import { collectFalResult, type FalSettings } from "./collect.js";
import { derivedQueueUrls } from "./models.js";
import { createDbFalReceiptStore, noteFalSaved, refOfReceipt, type FalReceipt, type FalReceiptStore } from "./receipt.js";
import { falConfigured, falSettingsOf, falTimeoutOf, resolveFalPort } from "./runtime.js";
import { FalError, type FalCheckpoint, type FalLookupPort } from "./types.js";

/**
 * Looking a fal request up again, after the wait was given up or the app restarted. It is built from the attempt's request
 * snapshot and the receipt alone: no prompt is rebuilt, no reference file is read, and the driver is handed a `FalLookupPort`,
 * which has no `submit`. A look-up cannot send a new request, and it works after the reference files are gone.
 */

const paramsOf = (attempt: AttemptRecord): Record<string, unknown> => (attempt.requestSnapshot.params ?? {}) as Record<string, unknown>;
const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const optional = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/** Where a rebuilt queue address points when the port does not say (the lane's past fal addresses; no request is sent there). */
const DEFAULT_QUEUE_BASE = "https://queue.fal.run";

/** The sidecar source an attempt's snapshot and receipt can rebuild; the same values the run that submitted it used. */
export function sidecarSourceOfAttempt(attempt: AttemptRecord, receipt: FalReceipt): SidecarSource {
  const p = paramsOf(attempt);
  return {
    nodeId: attempt.outputNodeId, parentNodeId: receipt.context.parentNodeId, sessionId: receipt.context.sessionId, clientNodeId: receipt.context.clientNodeId,
    requestId: receipt.jobRequestId, provider: text(p.provider, attempt.provider), model: text(p.model, attempt.model),
    imageToolModel: optional(p.imageToolModel), reasoningEffort: optional(p.reasoningEffort),
    prompt: text(p.prompt), generationPrompt: text(p.generationPrompt), promptMode: text(p.promptMode, "auto"), quality: text(p.quality, "medium"),
    size: text(p.size), moderation: text(p.moderation, "low"), webSearchEnabled: p.webSearchEnabled === true,
    contextMode: text(p.contextMode, "parent-plus-refs"), searchMode: text(p.searchMode, "off"), kind: p.operation === "edit" ? "edit" : "generate",
    elementIds: Array.isArray(p.elementIds) ? p.elementIds.filter((id): id is string => typeof id === "string") : [],
    elementRevisions: receipt.context.elementRevisions, refsCount: receipt.context.refsCount,
  };
}

/**
 * A receipt that never got its request id (the write after fal's answer failed) while the ledger has it: the ledger's copy came
 * from the same answer, so the receipt's address is rebuilt from it the way a stand-in is, and the receipt says so.
 */
function repaired(receipts: FalReceiptStore, receipt: FalReceipt, requestId: string, queueBase: string): FalReceipt {
  const patch = { status: "accepted" as const, requestId, urlsDerived: true, ...derivedQueueUrls(queueBase, receipt.endpointId, requestId) };
  return receipts.update(receipt.attemptId, patch) ?? { ...receipt, ...patch };
}

/** The receipt, or one the ledger can stand in with should the row be missing: the attempt knows the request id, the snapshot the endpoint. */
function receiptOrStandIn(receipts: FalReceiptStore, attempt: AttemptRecord, queueBase: string): FalReceipt {
  const found = receipts.read(attempt.id);
  if (found) return found.requestId || !attempt.providerTaskId ? found : repaired(receipts, found, attempt.providerTaskId, queueBase);
  const endpointId = text(paramsOf(attempt).falEndpoint);
  if (!attempt.providerTaskId || !endpointId) throw new FalError("FAL_RECEIPT_MISSING", "Nothing records where this request lives at fal", { outcome: "unknown", lookup: false });
  const standIn: FalReceipt = { schema: "imggen2.fal-receipt/1", attemptId: attempt.id, jobRequestId: attempt.id, modelId: attempt.model, endpointId, fingerprint: "",
    status: "accepted", submittedAt: attempt.submittedAt ?? attempt.createdAt, ownerPid: attempt.ownerPid, lifecycleSeconds: config.fal.objectLifecycleSeconds,
    requestId: attempt.providerTaskId, urlsDerived: true, ...derivedQueueUrls(queueBase, endpointId, attempt.providerTaskId),
    context: { sessionId: null, clientNodeId: null, parentNodeId: null, refsCount: 0, elementRevisions: null } };
  receipts.reserve(standIn);
  return standIn;
}

function safeOrigin(core: RunCore, attempt: AttemptRecord): Record<string, unknown> {
  try { return resultOrigin(core, attempt); } catch (error) {
    logError("fal", "result_origin_failed", error, { attemptId: attempt.id });
    return { runId: attempt.runId };
  }
}

export interface FalLookupInput {
  readonly core: RunCore;
  readonly attempt: AttemptRecord;
  readonly receipts: FalReceiptStore;
  readonly port: FalLookupPort;
  readonly settings: FalSettings;
  readonly timeoutMs: number;
  /** Where the port sends its requests; a rebuilt address is derived from it so that the port accepts it. */
  readonly queueBase?: string | undefined;
  readonly checkpoint?: FalCheckpoint | undefined;
}

/** A layer decomposition's attempt. The decomposition is retired: its stored attempts are kept as they are and never looked up. */
export const isFalLayersAttempt = (attempt: Pick<AttemptRecord, "provider" | "model">): boolean => attempt.provider === "fal" && attempt.model === LAYERS_MODEL_ID;

/** The ledger's result of a node's look-up: one image and its sidecar, which the stored snapshot and receipt rebuild. */
async function collectNodeResult(input: FalLookupInput, receipt: FalReceipt, collector: Parameters<typeof collectFalResult>[0], io: Parameters<StepDriver["dispatch"]>[0]): Promise<ResultToCommit> {
  const { attempt } = input;
  const keepMeta = (ext: string) => ({ requestId: receipt.jobRequestId, nodeId: attempt.outputNodeId, provider: "fal", model: attempt.model, format: ext, createdAt: Date.now(), metaIncomplete: true });
  const collected = await collectFalResult(collector, { keep: (b64, ext) => io.keep({ b64, ext, meta: keepMeta(ext) }), checkpoint: input.checkpoint });
  const elapsed = +((input.settings.now() - (attempt.submittedAt ?? receipt.submittedAt)) / 1000).toFixed(1);
  const meta = sidecarMetaOf(sidecarSourceOfAttempt(attempt, receipt), { revisedPrompt: null, resultFormat: collected.ext, elapsed, usage: null, webSearchCalls: 0 },
    safeOrigin(input.core, attempt), { fal: collected.facts });
  return { b64: collected.b64, ext: collected.ext, meta };
}

export function falLookupDriver(input: FalLookupInput): StepDriver {
  const { attempt, receipts } = input;
  return { async dispatch(io) {
    const receipt = receiptOrStandIn(receipts, attempt, input.queueBase ?? DEFAULT_QUEUE_BASE);
    const ref = refOfReceipt(receipt);
    if (!ref) throw new FalError("FAL_LOOKUP_URL_UNAVAILABLE", "The receipt has no usable queue address", { outcome: "unknown" });
    const local = AbortSignal.any([io.signal, AbortSignal.timeout(input.timeoutMs)]);
    try {
      const collector = { port: input.port, receipts, settings: input.settings, attemptId: attempt.id, ref, signal: local };
      return await collectNodeResult(input, receipt, collector, io);
    } catch (error) {
      if (io.signal.aborted) receipts.update(attempt.id, { canceled: true, cancel: { at: input.settings.now(), code: "LOOKUP_CANCELED", lastState: null } });
      else if (local.aborted) throw new FalError("FAL_LOCAL_WAIT_TIMEOUT", "Waited for fal as long as one look-up may; the request is looked up again later", { outcome: "unknown", cause: error });
      throw error;
    }
  } };
}

/**
 * The user's own "look again" is the explicit request to ask fal about a request they stopped waiting for. It lifts the cancel
 * marks (the receipt's flag and the job registry's tombstone) for the GET; they are put back when nothing was settled.
 */
function liftUserCancel(receipts: FalReceiptStore, attemptId: string, jobId: string): boolean {
  const wasCanceled = receipts.read(attemptId)?.canceled === true || isJobCanceled(jobId);
  if (wasCanceled) {
    receipts.update(attemptId, { canceled: undefined });
    forgetCanceledTombstone(jobId);
  }
  return wasCanceled;
}

function trackJob(attempt: AttemptRecord, jobId: string, controller: AbortController): void {
  if (!listJobs().some((job) => job.requestId === jobId)) {
    startJob({ requestId: jobId, kind: "node", prompt: "", respectCanceledTombstone: true, meta: { kind: "node", fal: { requestId: attempt.providerTaskId, state: "lookup" } } });
  }
  registerJobAbortController(jobId, controller);
}

function reportSucceeded(jobId: string, attempt: AttemptRecord): void {
  const filename = attempt.resultFilename ?? "";
  if (filename) noteFalSaved(attempt.id, filename, attempt.resultSha256);
  publishJobEvent(jobId, "done", { requestId: jobId, nodeId: attempt.outputNodeId, filename, image: `/generated/${filename}`, url: `/generated/${filename}`,
    provider: "fal", model: attempt.model, runId: attempt.runId, attemptId: attempt.id, recovered: "lookup" });
  finishJob(jobId, { status: "completed", httpStatus: 200, meta: { nodeId: attempt.outputNodeId, filename, recovered: "lookup" } });
}

function reportOpen(jobId: string, attempt: AttemptRecord): void {
  const definite = attempt.status === "failed" || attempt.status === "canceled";
  finishJob(jobId, { status: "error", httpStatus: definite ? 422 : 409, errorCode: attempt.reasonCode ?? "FAL_LOOKUP_UNAVAILABLE",
    meta: { outcome: definite ? attempt.status : "unknown", recovered: "lookup" } });
}

/**
 * The GET-only look-up of an accepted request, in the background. `beginLookup` took the attempt over before this starts; whatever
 * happens, it is parked again unless the look-up settled it, so it never stays looking busy.
 */
export async function startFalLookup(ctx: RuntimeContext, core: RunCore, jobId: string, attemptId: string): Promise<void> {
  const receipts = createDbFalReceiptStore();
  const attempt = getAttempt(core.db, attemptId);
  if (!attempt) return;
  const lifted = liftUserCancel(receipts, attemptId, jobId);
  const controller = new AbortController();
  try {
    // A layer decomposition has no transport any more: it is parked, never looked up. No port is asked for.
    if (isFalLayersAttempt(attempt)) {
      core.parkIdleLookup(attemptId, "FAL_LAYERS_RETIRED", "The layer decomposition is retired; this request is not looked up");
      return;
    }
    // The port is resolved before the job is opened: a port that cannot be had must not leave a running job behind.
    const port = resolveFalPort(ctx);
    trackJob(attempt, jobId, controller);
    const lookupPort: FalLookupPort = { status: (ref, signal) => port.status(ref, signal), result: (ref, signal) => port.result(ref, signal),
      download: (url, signal) => port.download(url, signal) };
    const driver = falLookupDriver({ core, attempt, receipts, port: lookupPort, settings: falSettingsOf(ctx), timeoutMs: falTimeoutOf(ctx),
      queueBase: DEFAULT_QUEUE_BASE, checkpoint: ctx.falCheckpoint });
    const outcome = await core.drive({ attemptId, driver, signal: controller.signal, isCanceled: () => isJobCanceled(jobId),
      generatedDir: ctx.config.storage.generatedDir, resume: true });
    if (outcome.state === "succeeded") reportSucceeded(jobId, outcome.attempt); else reportOpen(jobId, outcome.attempt);
    logEvent("fal", "lookup_settled", { attemptId, state: outcome.state });
  } catch (error) {
    logError("fal", "lookup_failed", error, { attemptId });
    core.parkIdleLookup(attemptId, (error as { code?: string } | null)?.code ?? "LOOKUP_FAILED", error instanceof Error ? error.message : String(error));
  } finally {
    core.parkIdleLookup(attemptId, "LOOKUP_NOT_RUN", "The lookup ended without an answer from fal");
    if (lifted && getAttempt(core.db, attemptId)?.status !== "succeeded") {
      try { receipts.update(attemptId, { canceled: true }); } catch (error) { logError("fal", "lookup_cancel_restore_failed", error, { attemptId }); }
    }
  }
}

/**
 * At start: every fal request that was accepted and is only waiting to be looked up is asked about, GET only. A request the user
 * stopped waiting for is left alone until the user asks. Never throws.
 */
export async function resumeFalJobs(ctx: RuntimeContext, core: RunCore): Promise<void> {
  if (!falConfigured(ctx)) return;
  try {
    const receipts = createDbFalReceiptStore();
    const parked = listAttemptsInStates(core.db, ["accepted"])
      .filter((attempt) => attempt.provider === "fal" && attempt.stage === "resume-pending" && attempt.providerTaskId !== null);
    const lookups = parked.flatMap((attempt) => {
      const jobId = jobRequestIdOfAttempt(core.db, attempt.id) ?? attempt.id;
      // A layer decomposition is retired: it stays parked as the ledger has it, and no port is asked.
      if (isFalLayersAttempt(attempt)) return [];
      if (receipts.read(attempt.id)?.canceled || isJobCanceled(jobId) || !core.beginLookup(attempt.id)) return [];
      return [startFalLookup(ctx, core, jobId, attempt.id)];
    });
    await Promise.all(lookups);
  } catch (error) {
    logError("fal", "resume_failed", error);
  }
}
