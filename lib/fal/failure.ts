import { sanitizeLogString } from "../logger.js";
import { FalError, FalHttpError, type FalCharge, type FalStatus } from "./types.js";

/**
 * What a failure of the lane means for the ledger. Three kinds of evidence, and they are not weighed the same way:
 *
 *  - fal's verdict on the JOB (a COMPLETED request that carries `error_type`) is final and about this request: the
 *    request ended in failure and no result exists. It is `failed`, whatever HTTP status the error type resembles. A
 *    server-class verdict is not charged ("Server errors (HTTP 500+) are never charged", fal's FAQ); a rejection of the
 *    input or the content may have been charged when the GPU ran. An error type nobody has classified is `unknown`
 *    (final), not `failed`: a failure that releases the node must be one this lane understands.
 *    The same verdict can arrive as the 4xx answer of the result GET (a model-level error: `detail[].type`, or `error_type`); it is
 *    read from the types the port found in the answer, and from nothing else. A 5xx never is a verdict here: it says nothing
 *    about what the job did. A result that holds no image this lane can read is no verdict either (see collect.ts).
 *  - an HTTP answer to OUR call (a POST) says what the queue did with the request: a refusal in the 4xx list is
 *    `failed`; anything else, and every transport error, leaves open whether the request was accepted: `unknown`.
 *  - a failed look-up (status, result, file) is never a verdict about the job. The task id is kept and the attempt is
 *    parked for another GET, until what is being asked for can no longer exist (expiry), which is `unknown` for good.
 *
 * Errors raised here carry `outcome` themselves and never carry an HTTP `status`, so the engine's status rule (every 5xx
 * is unknown) cannot reinterpret them. What fal wrote in an error is never stored as it came: the ledger keeps the error type
 * (a plain token or nothing) and a short, masked excerpt, because fal may echo the request (signed addresses, inline images).
 */

export interface FalFailureSettings {
  readonly expiryGraceMs: number;
  readonly recordRetentionMs: number;
}

export interface FalFailureReceipt {
  readonly submittedAt: number;
  readonly lifecycleSeconds: number;
  readonly firstCompletedAt?: number | undefined;
  readonly urlsDerived?: boolean | undefined;
}

const EXCERPT_CHARS = 160;
const PLAIN_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;

/** fal's words about an error, made safe to store: addresses and inline images masked, long opaque runs masked, short. */
function excerpt(text: string | undefined): string {
  const masked = sanitizeLogString(text ?? "").replace(/[A-Za-z0-9+/=_-]{32,}/g, "[blob]");
  return masked.length > EXCERPT_CHARS ? `${masked.slice(0, EXCERPT_CHARS)}...` : masked;
}

const SUBMISSION_REFUSED: ReadonlySet<number> = new Set([400, 404, 405, 413, 422]);
const POLICY_TYPE = /^(?:kie_(?:content_policy|nsfw|safety|moderation)(?:_[a-z0-9_]+)?|content_policy_rejected|nsfw(?:_[a-z0-9_]+)?|safety_(?:blocked|rejected|filter|violation)|moderation_(?:blocked|refused|rejected)|model_moderated)$/;
const POLICY_MESSAGE = /\b(?:nsfw|content[\s_-]*policy|safety[\s_-]*(?:policy|filter|check|checker|block(?:ed)?|reject(?:ed)?|violat(?:ed|ion))|policy[\s_-]*(?:violat(?:ed|ion)|reject(?:ed)?|block(?:ed)?)|moderation[\s_-]*(?:block(?:ed)?|refus(?:ed|al)|reject(?:ed)?)|sensitive[\s_-]*content|inappropriate[\s_-]*content|prohibited[\s_-]*content|explicit[\s_-]*content|sexual[\s_-]*content|nudity|minor[\s_-]*risk)\b/i;

export function isContentPolicyMessage(text: string | undefined): boolean {
  return typeof text === "string" && text.length > 0 && POLICY_MESSAGE.test(text);
}

export function isContentPolicyType(type: string | undefined): boolean {
  return typeof type === "string" && type.length > 0 && POLICY_TYPE.test(type);
}

/** An error of the POST: refused by the queue (nothing was accepted) or not known. */
export function submissionFailure(error: unknown): FalError {
  if (error instanceof FalError) return error;
  if (error instanceof FalHttpError) {
    const { httpStatus: status } = error;
    if (status === 429) return new FalError("FAL_RATE_LIMITED", "fal refused the request: too many requests", { outcome: "failed", cause: error });
    const locked = status === 402 || ((status === 401 || status === 403) && /locked|exhausted|balance/i.test(error.detail));
    if (locked) return new FalError("FAL_ACCOUNT_LOCKED", "fal refused the request: the account is locked or out of balance", { outcome: "failed", cause: error });
    if (status === 401 || status === 403) return new FalError("FAL_AUTH_REJECTED", `fal refused the key (HTTP ${status})`, { outcome: "failed", cause: error });
    if ((SUBMISSION_REFUSED.has(status) || status === 451)
      && (error.errorTypes.some(t => t === "content_policy_violation" || isContentPolicyType(t)) || isContentPolicyMessage(error.detail))) {
      return new FalError("CONTENT_POLICY_REJECTED", `fal refused the request for content policy (HTTP ${status})`, { outcome: "failed", cause: error });
    }
    if (SUBMISSION_REFUSED.has(status)) return new FalError("FAL_SUBMISSION_REJECTED", `fal refused the request (HTTP ${status})`, { outcome: "failed", cause: error });
    return new FalError("FAL_SUBMISSION_UNKNOWN", `fal answered the submission with HTTP ${status}; whether it was accepted is not known`, { outcome: "unknown", cause: error });
  }
  return new FalError("FAL_SUBMISSION_UNKNOWN", "The connection ended before fal answered the submission", { outcome: "unknown", cause: error });
}

const SERVER_TYPE = /^(?:runner_.+|internal_error|request_timeout|startup_timeout)$/;
const CANCEL_TYPE = /^client_(?:cancelled|canceled|disconnected)$/;
const INPUT_TYPE = /^(?:bad_request|image_.+|file_.+|face_detection_error|.+_than(?:_equal)?|multiple_of|sequence_item_count|one_of|feature_not_supported|invalid_.+|unsupported_.+)$/;

export interface JobVerdict {
  readonly error: FalError;
  readonly charge: FalCharge;
  /** The error type fal named, when it is a plain token; otherwise "". The only fal-supplied string besides the excerpt that is stored. */
  readonly errorType: string;
}

/**
 * fal's verdict on a request that ended with an error. A type this lane knows is `failed`. A type it has never seen is not
 * guessed at: it may or may not have been charged and may be a kind of failure that a retry repeats, so the attempt ends
 * `unknown` and final (no look-up can say more; the verdict is already in), and the node stays held until the user decides.
 */
export function jobFailure(status: Pick<FalStatus, "error" | "errorType">): JobVerdict {
  const type = PLAIN_TOKEN.test(status.errorType ?? "") ? status.errorType! : "";
  const text = excerpt(status.error);
  const ended = (code: string, charge: FalCharge, final = false): JobVerdict => ({
    error: new FalError(code, `fal ended the request with an error (${type || "unspecified"})${text ? `: ${text}` : ""}`,
      final ? { outcome: "unknown", lookup: false } : { outcome: "failed" }), charge, errorType: type });
  if (type === "kie_failed_uncharged") {
    return isContentPolicyMessage(status.error)
      ? ended("CONTENT_POLICY_REJECTED", "none")
      : ended("FAL_TASK_FAILED", "none");
  }
  if (isContentPolicyType(type)) {
    return ended("CONTENT_POLICY_REJECTED", type.endsWith("_uncharged") ? "none" : "possible");
  }
  if ((type === "kie_failed" || type === "") && isContentPolicyMessage(status.error)) {
    return ended("CONTENT_POLICY_REJECTED", "possible");
  }
  if (SERVER_TYPE.test(type)) return ended(type === "startup_timeout" ? "FAL_START_TIMEOUT" : "FAL_TASK_FAILED", "none");
  if (CANCEL_TYPE.test(type)) return ended("FAL_CANCELED_BY_REQUEST", "unknown");
  if (type === "content_policy_violation") return ended("FAL_CONTENT_POLICY", "possible");
  if (INPUT_TYPE.test(type)) return ended("FAL_INPUT_REJECTED", "possible");
  return ended("FAL_TASK_FAILED_OTHER", "unknown", true);
}

/** The answers of a result GET that are not about the job: credentials, an unknown or expired record, a timeout, a rate limit. */
const NOT_A_VERDICT: ReadonlySet<number> = new Set([401, 403, 404, 408, 410, 429]);

/**
 * fal's verdict on the job, read from a 4xx answer of the result GET that names an error type. Null when the answer is not one
 * (a 5xx, a status that is about the look-up itself, or no type to read): the caller then treats it as a failed look-up.
 */
export function resultVerdict(error: unknown): JobVerdict | null {
  if (!(error instanceof FalHttpError) || error.operation !== "result") return null;
  const { httpStatus: status, errorTypes } = error;
  if (status < 400 || status >= 500 || NOT_A_VERDICT.has(status) || errorTypes.length === 0) return null;
  return jobFailure({ errorType: errorTypes[0] });
}

const expiredUnknown = (code: string, message: string): FalError => new FalError(code, message, { outcome: "unknown", lookup: false });

/** A status or result GET that did not give an answer. */
export function lookupFailure(error: unknown, receipt: FalFailureReceipt, now: number, settings: FalFailureSettings): FalError {
  if (error instanceof FalError) return error;
  if (error instanceof FalHttpError) {
    const { httpStatus: status } = error;
    if (status === 404 || status === 410) {
      if (now > receipt.submittedAt + settings.recordRetentionMs) {
        return expiredUnknown("FAL_RESULT_RECORD_EXPIRED", "fal no longer keeps the record of this request; its result cannot be fetched again (it may have been charged)");
      }
      const code = receipt.urlsDerived ? "FAL_LOOKUP_URL_UNAVAILABLE" : "FAL_TASK_NOT_FOUND";
      return new FalError(code, `fal does not know this request (HTTP ${status}); it is looked up again later`, { outcome: "unknown", cause: error });
    }
    if (status === 401 || status === 403) return new FalError("FAL_LOOKUP_UNAUTHORIZED", `fal refused the look-up (HTTP ${status})`, { outcome: "unknown", cause: error });
    return new FalError("FAL_LOOKUP_UNAVAILABLE", `fal could not be asked (HTTP ${status})`, { outcome: "unknown", cause: error });
  }
  return new FalError("FAL_LOOKUP_UNAVAILABLE", "fal could not be reached", { outcome: "unknown", cause: error });
}

/** A result file that could not be fetched. Gone for good only well after its lifecycle ran out. */
export function downloadFailure(error: unknown, receipt: FalFailureReceipt, now: number, settings: FalFailureSettings): FalError {
  if (error instanceof FalError) return error;
  const gone = error instanceof FalHttpError && (error.httpStatus === 403 || error.httpStatus === 404 || error.httpStatus === 410);
  if (gone && receipt.firstCompletedAt !== undefined) {
    const expiresAt = receipt.firstCompletedAt + receipt.lifecycleSeconds * 1000;
    if (now > expiresAt + settings.expiryGraceMs) {
      return expiredUnknown("FAL_RESULT_EXPIRED", "The result file expired at fal and cannot be fetched again (it was produced and may have been charged)");
    }
  }
  return new FalError("FAL_DOWNLOAD_FAILED", "The result file could not be fetched; it is fetched again later", { outcome: "unknown", cause: error });
}
