import { GENERATION_CANCELED_CODE } from "../generationCancel.js";

/**
 * How a failed dispatch is recorded in the ledger. The question is never "did it error" but
 * "do we KNOW the provider did not produce (and bill) a result":
 *
 *   failed    the provider answered with a rejection, or the request never left this process
 *   unknown   the request may have reached the provider and we lost the answer: a timeout, a
 *             dropped connection, a response we could not read, a receipt that never arrived,
 *             a cancel that came after the request was submitted
 *   canceled  the user stopped it before the request was submitted
 *
 * Anything we cannot place is unknown. A wrong "failed" would invite a resubmission that
 * pays twice; a wrong "unknown" only asks the user to look first. By status that means:
 *
 *   failed    only a 4xx that says the provider looked at the request and refused it
 *             (REFUSED_STATUSES: 400 401 402 403 404 409 413 422 429 and the like)
 *   unknown   every 5xx (500 502 503, Cloudflare's 520-524, and so on: a gateway's error says
 *             nothing about what the origin did), 408, and any 4xx not in that list
 */
export type FailureState = "failed" | "unknown" | "canceled";

export interface Classified {
  readonly state: FailureState;
  readonly code: string;
  readonly reason: string;
  /** The provider accepted the work and gave an id, so it can still be looked up (not resubmitted). */
  readonly resumable: boolean;
}

/** An adapter (or a fake provider) can say outright what happened. */
export interface OutcomeError extends Error {
  outcome?: "failed" | "unknown";
  /**
   * `false` on an unknown that no look-up can settle any more (a result the provider no longer keeps). Without it a task id on a
   * lane that can be asked would send such an attempt back to "look again" for ever; with it the attempt stays unknown.
   */
  lookup?: false;
}

export const UNKNOWN_CODES = new Set([
  "OAUTH_IMAGE_TIMEOUT", "RESPONSES_IMAGE_TIMEOUT", "NETWORK_FAILED", "STREAM_PARSE_FAILED", "RESPONSES_STREAM_ERROR",
  "KIE_SUBMISSION_UNKNOWN", "PROVIDER_OUTCOME_UNKNOWN", "PROVIDER_RECEIPT_LOST",
  // fal: the request may have reached the queue, or a look-up of an accepted request did not answer.
  "FAL_SUBMISSION_UNKNOWN", "FAL_LOCAL_WAIT_TIMEOUT", "FAL_TASK_NOT_FOUND", "FAL_LOOKUP_UNAUTHORIZED", "FAL_LOOKUP_UNAVAILABLE",
  "FAL_LOOKUP_URL_UNAVAILABLE", "FAL_DOWNLOAD_FAILED", "FAL_RESULT_EXPIRED", "FAL_RESULT_RECORD_EXPIRED", "FAL_URL_REJECTED",
  "FAL_STATUS_INVALID", "FAL_RESULT_INVALID", "FAL_RESULT_NO_IMAGE", "FAL_RECEIPT_MISSING", "FAL_TASK_FAILED_OTHER",
]);

/**
 * 4xx answers by which the provider says it examined the request and turned it away, so no
 * result was produced and nothing was billed. 408 (request timeout) and the unlisted 4xx
 * (418, 425, 499 ...) are not here: they do not tell us that.
 */
const REFUSED_STATUSES = new Set([
  400, 401, 402, 403, 404, 405, 406, 409, 410, 411, 412, 413, 414, 415, 416, 417, 421, 422, 423, 424, 426, 428, 429, 431, 451,
]);

/** Whether a status is one of the refusals above. The error-code mapping (lib/generationErrors.ts) reads the same list. */
export function isRefusedStatus(status: unknown): boolean {
  return typeof status === "number" && REFUSED_STATUSES.has(status);
}

/** Codes that mean the request was refused before or without any generation. */
const DEFINITE_FAILURE_CODES = new Set([
  "KIE_SUBMISSION_FAILED", "KIE_TASK_FAILED", "KIE_NOT_CONFIGURED", "GROK_API_KEY_MISSING", "GROK_AUTH_REQUIRED",
  // KIE input images the lane does not take: refused before createTask was called, so nothing was produced or billed.
  "KIE_REF_UNSUPPORTED",
  "API_KEY_REQUIRED", "AUTH_API_KEY_INVALID", "AUTH_CHATGPT_EXPIRED", "AUTH_CHATGPT_REQUIRED", "OAUTH_UNAVAILABLE", "OAUTH_SESSION_REQUIRED",
  // A connected account that could not carry the request at all: its session is gone or expired, it could not be renewed (all raised before
  // anything is sent), or the provider turned the request away for the usage limit (429), or for its token (a Grok 401).
  "OAUTH_SESSION_EXPIRED", "OAUTH_REFRESH_UNAVAILABLE", "OAUTH_RATE_LIMITED", "GROK_AUTH_FAILED", "GROK_ACCESS_DENIED", "GROK_SUBSCRIPTION_REQUIRED", "GROK_USAGE_EXHAUSTED", "OAUTH_ACCESS_DENIED", "GROK_AUTH_REFRESH_FAILED", "GROK_AUTH_ACCESS_DENIED", "GROK_RATE_LIMITED",
  "INVALID_REQUEST", "EMPTY_RESPONSE", "SAFETY_REFUSAL", "MODERATION_REFUSED", "GROK_IMAGE_MODERATION_BLOCKED",
  "CONTENT_POLICY_REJECTED", "MODERATION_UNAVAILABLE",
  // fal: refused by the queue, or ended by fal's own verdict on the job (nothing was produced), or never sent.
  "FAL_NOT_CONFIGURED", "FAL_AUTH_REJECTED", "FAL_RATE_LIMITED", "FAL_ACCOUNT_LOCKED", "FAL_SUBMISSION_REJECTED", "FAL_TASK_FAILED", "FAL_START_TIMEOUT",
  "FAL_INPUT_REJECTED", "FAL_CONTENT_POLICY", "FAL_CANCELED_BY_REQUEST", "FAL_INPUT_UNSUPPORTED",
  "FAL_REQUEST_TOO_LARGE", "FAL_MODEL_INVALID", "FAL_SURFACE_UNSUPPORTED", "FAL_EXECUTION_CONTEXT_MISSING", "FAL_REPEATED_CHARGEABLE_FAILURE",
]);

function fieldsOf(error: unknown): { code?: string; status?: number; name?: string; outcome?: string; lookup?: false; message: string; causeCode?: string } {
  if (!error || typeof error !== "object") return { message: String(error) };
  const record = error as Record<string, unknown>;
  const cause = record.cause && typeof record.cause === "object" ? (record.cause as Record<string, unknown>) : undefined;
  return {
    ...(typeof record.code === "string" ? { code: record.code } : {}),
    ...(typeof record.status === "number" ? { status: record.status } : {}),
    ...(typeof record.name === "string" ? { name: record.name } : {}),
    ...(typeof record.outcome === "string" ? { outcome: record.outcome } : {}),
    ...(record.lookup === false ? { lookup: false as const } : {}),
    ...(typeof cause?.code === "string" ? { causeCode: cause.code } : {}),
    message: typeof record.message === "string" ? record.message : "",
  };
}

const unknown = (code: string, reason: string, resumable = false): Classified => ({ state: "unknown", code, reason, resumable });
const failed = (code: string, reason: string): Classified => ({ state: "failed", code, reason, resumable: false });

/** The reason code of an attempt the user canceled after it was submitted: the provider may have done (and billed) the work. */
export const CANCELED_AFTER_SUBMIT_CODE = "CANCELED_AFTER_SUBMIT";

export interface DispatchContext {
  /** The user asked to stop the job. */
  readonly canceled: boolean;
  readonly hasTaskId: boolean;
  readonly supportsReconcile: boolean;
  /** The attempt has a `submitted_at`: from then on the provider may have received the request. */
  readonly submitted: boolean;
}

/**
 * Order of the verdict:
 *   1. the provider's own definite refusal (an adapter that says `failed`, a refused status, a code that means
 *      "refused") is believed whether or not the user also pressed cancel: nothing was produced;
 *   2. otherwise a cancel: `canceled` only if the request was never submitted; after that the provider may have
 *      received it, so it is `unknown` (CANCELED_AFTER_SUBMIT), and resumable when a task id can be looked up;
 *   3. anything else is classified by what the error says.
 */
export function classifyDispatchError(error: unknown, context: DispatchContext): Classified {
  const fields = fieldsOf(error);
  const code = fields.code ?? fields.name ?? "DISPATCH_ERROR";
  // An error the cancel itself caused (the transports wrap it: a code of their own, the cancel as the cause) says nothing about the provider.
  const causedByCancel = fields.code === GENERATION_CANCELED_CODE || fields.causeCode === GENERATION_CANCELED_CODE;
  const cancelRequested = context.canceled || causedByCancel;
  if (cancelRequested) {
    const refusal = causedByCancel ? null : classifyByEvidence(fields, code, context);
    if (refusal?.state === "failed") return refusal;
    if (!context.submitted) return { state: "canceled", code: GENERATION_CANCELED_CODE, reason: "Canceled by the user", resumable: false };
    return unknown(CANCELED_AFTER_SUBMIT_CODE,
      "The user canceled after the request was submitted; the provider may have received it and billed it",
      context.hasTaskId && context.supportsReconcile && fields.lookup !== false);
  }
  return classifyByEvidence(fields, code, context);
}

function classifyByEvidence(fields: ReturnType<typeof fieldsOf>, code: string, context: DispatchContext): Classified {
  if (fields.outcome === "failed") return failed(code, fields.message);
  const lookUpAgain = context.hasTaskId && context.supportsReconcile && fields.lookup !== false;
  if (fields.outcome === "unknown") return unknown(code, fields.message, lookUpAgain);
  if (fields.code && DEFINITE_FAILURE_CODES.has(fields.code)) return failed(code, fields.message);
  if (fields.code && UNKNOWN_CODES.has(fields.code)) return unknown(code, fields.message, lookUpAgain);
  if (fields.status !== undefined && REFUSED_STATUSES.has(fields.status)) return failed(code, fields.message);
  // Any other error status - every 5xx, 408, an unlisted 4xx - may have been produced behind the answer.
  if (fields.status !== undefined && fields.status >= 400) return unknown(code, fields.message, lookUpAgain);
  const network = fields.name === "AbortError" || fields.name === "TimeoutError" || fields.causeCode !== undefined || fields.name === "TypeError";
  return unknown(code, network ? "The connection ended before the provider answered" : (fields.message || "Outcome could not be determined"), lookUpAgain);
}
