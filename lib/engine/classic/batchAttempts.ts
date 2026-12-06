import { isJobCanceled } from "../../inflight.js";
import type { BatchImageExecutionResult, SingleImageExecutionResult } from "../../providers/execution/index.js";
import type { RuntimeContext } from "../../runtimeContext.js";
import { classifyDispatchError } from "../classify.js";
import type { AttemptOutcome, RunCore } from "../core.js";
import { BATCH_SHORT_CODE, beginBatch, openBatch, settleBatch, settleBatchShort, type BatchOutcome } from "../ledgerBatch.js";
import type { AttemptRecord } from "../records.js";

/**
 * One request for k images of the same prompt (`n: k`) instead of k requests (plan S10b, `imageLane.batchN`, off by default).
 *
 * Which jobs: Grok classic and GPT account Direct mode, k from 2 to 10 (the most either provider takes in one request). The planner
 * modes of GPT, multimode, and a job past 10 images keep one request per image. What a batch changes in the ledger is only the link:
 * the k attempts stay ordinary rows (one step each), opened as a batch (`ledgerBatch.ts`) and moved to `submitting` together before
 * the request's first byte leaves, and the one outcome of the request settles them:
 *  - the answer carried j images: the first j attempts store them through their own commit, as a single image is stored; the other
 *    k - j are `failed` (BATCH_SHORT, the provider answered and made fewer). A download of one of the images that failed ends the
 *    reading there; the unread ones are `unknown` (the answer was billed whole).
 *  - the request ended without a definite answer (a dropped connection, a timeout, a cancel after sending): all k are `unknown`
 *    (decision 17), because the one request may have been billed for any number of them.
 *  - the provider refused the request: all k are `failed`.
 * The request is sent once and never resent, as a single image's request is not.
 */

export const MAX_BATCH_IMAGES = 10;

type ClassicAttempt = AttemptOutcome["attempt"];

/** What the decision to batch and the batch itself need of a classic job. */
export interface BatchJob {
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly attempts: readonly ClassicAttempt[];
  readonly requestId: string;
  readonly signal: AbortSignal;
  readonly resuming: boolean;
  readonly provider: string;
  readonly result: { readonly promptMode: "auto" | "direct" };
}

/** Whether this job asks the provider for all its images at once: the switch, a job of 2 to 10 same-prompt images, and a lane that can. */
export function wantsBatch(job: BatchJob): boolean {
  const count = job.attempts.length;
  if (!job.ctx.config?.imageLane?.batchN || job.resuming || count < 2 || count > MAX_BATCH_IMAGES) return false;
  return job.provider === "grok" || job.provider === "grok-api" || (job.provider === "oauth" && job.result.promptMode === "direct");
}

/**
 * Links the job's attempts into a batch and moves them all to `submitting` in one transaction, before anything is prepared or sent.
 * Null when the job is not batched, or was canceled first (then nothing is linked and the attempts are started one by one, which
 * settles each as a plain cancel).
 */
export async function startBatch(job: BatchJob): Promise<string | null> {
  if (!wantsBatch(job) || job.signal.aborted || isJobCanceled(job.requestId)) return null;
  const db = job.core.db;
  const batch = openBatch(db, { attemptIds: job.attempts.map((attempt) => attempt.id) });
  beginBatch(db, batch.id);
  for (const attempt of job.attempts) await job.core.checkpoint("submitting-committed", attempt.id);
  return batch.id;
}

export interface BatchRun {
  readonly job: BatchJob;
  readonly batchId: string;
  /** The attempts of the batch, in order. */
  readonly attempts: readonly ClassicAttempt[];
  /** Stores one delivered image through its attempt's own commit. */
  readonly storeOne: (attempt: ClassicAttempt, image: () => Promise<SingleImageExecutionResult>) => Promise<AttemptOutcome>;
}

/** Sends the batch's one request and settles all its attempts from how it ended. `send` is called once. */
export async function runBatchRequest(run: BatchRun, send: () => Promise<BatchImageExecutionResult>): Promise<AttemptOutcome[]> {
  let answer: BatchImageExecutionResult;
  try {
    answer = await send();
  } catch (error) {
    return settleWholeBatch(run, error);
  }
  return deliver(run, answer);
}

async function deliver(run: BatchRun, answer: BatchImageExecutionResult): Promise<AttemptOutcome[]> {
  const { images, unreadable } = answer;
  const stored = await Promise.all(images.map((image, index) => run.storeOne(run.attempts[index]!, async () => image)));
  const rest = run.attempts.slice(images.length);
  if (rest.length === 0) return stored;
  if (unreadable !== undefined) {
    const canceled = isJobCanceled(run.job.requestId);
    return [...stored, ...rest.map((attempt) => run.job.core.settleFailure(attempt.id, unreadable, canceled))];
  }
  const failed = settleBatchShort(run.job.core.db, run.batchId, images.length);
  return [...stored, ...failed.map((attempt) => shortOutcome(attempt, images.length, run.attempts.length))];
}

function shortOutcome(attempt: AttemptRecord, delivered: number, asked: number): AttemptOutcome {
  const reason = `The response carried ${delivered} of ${asked} images; this one was not delivered`;
  const error = Object.assign(new Error(reason), { status: 502, code: BATCH_SHORT_CODE, outcome: "failed" as const });
  return { state: "failed", attempt, error, classified: { state: "failed", code: BATCH_SHORT_CODE, reason, resumable: false }, phase: "dispatch" };
}

/** The 4xx a definite refusal stands for in the ledger's batch rule: the answer's own, else the upstream's, else a plain 400. */
function refusalStatus(error: unknown): number {
  const fields = (error ?? {}) as { status?: unknown; upstreamStatus?: unknown };
  for (const status of [fields.status, fields.upstreamStatus]) {
    if (typeof status === "number" && status >= 400 && status <= 499) return status;
  }
  return 400;
}

/** The request produced no usable answer: the ledger decides all k from the one verdict (refused: failed; anything else: unknown). */
function settleWholeBatch(run: BatchRun, error: unknown): AttemptOutcome[] {
  const { core, requestId } = run.job;
  const classified = classifyDispatchError(error, { canceled: isJobCanceled(requestId), hasTaskId: false, supportsReconcile: false, submitted: true });
  const refused = classified.state === "failed";
  const outcome: BatchOutcome = refused
    ? { kind: "rejected", status: refusalStatus(error), code: classified.code, reason: classified.reason }
    : { kind: "ambiguous", code: classified.code, reason: classified.reason };
  const verdict = { ...classified, state: refused ? "failed" as const : "unknown" as const };
  return settleBatch(core.db, run.batchId, outcome).map((attempt) => ({ state: verdict.state, attempt, error, classified: verdict, phase: "dispatch" as const }));
}
