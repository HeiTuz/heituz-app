/**
 * Why one cell of a batch of images did not succeed, and the one thing that helps the user about it.
 *
 * The cells of a multi-image node are independent steps in the ledger, so each keeps its own outcome and reason code.
 * This file names what a failed cell is: the account or the service is busy (wait and send it again), the account needs
 * the user (logging in again is what changes it), the provider refused the prompt (the prompt has to change), the input
 * was wrong (the node has to change), or the result is in doubt (nothing may be sent again: the image may exist and be
 * billed already, so the cell is looked at, never re-sent).
 *
 * Pure: no store, no network, no run types. `outcome` comes from `stepOutcome` in `ui/src/lib/nodeRunPlan.ts` and is
 * one of its failure sides ("done" and "working" are not failures and are not passed in).
 */
import { STYLING_REFUSAL_CODES } from "../../../shared/workflow/styling";

export type BatchCellKind = "busy" | "login" | "refused" | "other" | "canceled" | "doubt";
export type BatchCellNext = "wait-retry" | "reconnect" | "edit-prompt" | "retry" | "check-result" | "fix-input";
export type BatchCellReason = { kind: BatchCellKind; next: BatchCellNext; retryable: boolean };

/** The action a kind asks for when a rule does not say otherwise. */
const NEXT_OF_KIND: Readonly<Record<BatchCellKind, BatchCellNext>> = {
  busy: "wait-retry", login: "reconnect", refused: "edit-prompt", other: "retry", canceled: "retry", doubt: "check-result",
};

/**
 * Whether sending the cell again can help at all. Doubt and a missing account or a refused prompt cannot be fixed by
 * sending it again; a cell the ledger settled as canceled never reached the provider, so it can.
 */
const RETRYABLE_OF_KIND: Readonly<Record<BatchCellKind, boolean>> = {
  busy: true, login: false, refused: false, other: true, canceled: true, doubt: false,
};

/** A code's kind, and - where the kind's own action is not the useful one - the action and retryability to use instead. */
type KindRule = BatchCellKind | { readonly kind: BatchCellKind; readonly next?: BatchCellNext; readonly retryable?: boolean };

/**
 * The reason codes the lanes use, by what they mean. A code that is not here still gets an answer: a rate limit or a
 * 5xx by its shape, anything else as a plain retry (see `classifyBatchFailure`).
 */
export const KIND_BY_CODE: Readonly<Record<string, KindRule>> = {
  // Busy: the same request a moment later is expected to work. Nothing about the node has to change.
  OAUTH_RATE_LIMITED: "busy", GROK_RATE_LIMITED: "busy", NAI_RATE_LIMITED: "busy", FAL_RATE_LIMITED: "busy",
  // fal's key and account are the operator's: the user cannot reconnect anything, so these wait like an unavailable model.
  FAL_AUTH_REJECTED: "busy", FAL_NOT_CONFIGURED: "busy", FAL_LOOKUP_UNAUTHORIZED: "busy", FAL_ACCOUNT_LOCKED: "busy", FAL_START_TIMEOUT: "busy",
  LANE_COOLDOWN: "busy", UPSTREAM_5XX: "busy", OAUTH_UPSTREAM_ERROR: "busy", NAI_UPSTREAM_ERROR: "busy",
  OAUTH_UNAVAILABLE: "busy", OAUTH_REFRESH_UNAVAILABLE: "busy", GROK_AUTH_REFRESH_FAILED: "busy",
  LOGIN_SERVICE_UNAVAILABLE: "busy", ACCOUNT_TEMPORARY: "busy", MODEL_UNAVAILABLE: "busy", OAUTH_MODEL_UNAVAILABLE: "busy",

  // The account: a session, a key or a quota the user has to put right. Sending it again gives the same answer.
  AUTH_CHATGPT_REQUIRED: "login", GROK_AUTH_REQUIRED: "login", OAUTH_SESSION_REQUIRED: "login", OAUTH_SESSION_EXPIRED: "login",
  AUTH_CHATGPT_EXPIRED: "login", AUTH_EXPIRED: "login", LOGIN_EXPIRED: "login", GROK_AUTH_FAILED: "login",
  ACCOUNT_OFFLINE: "login", ACCOUNT_LOGIN_REQUIRED: "login", ACCOUNT_EXPIRED: "login", NAI_AUTH_FAILED: "login",
  AUTH_API_KEY_INVALID: "login", GROK_API_KEY_MISSING: "login",
  NAI_API_KEY_MISSING: "login", KIE_NOT_CONFIGURED: "login", APIKEY_DISABLED: "login", LAN_TOKEN_REQUIRED: "login",
  ACCOUNT_LIMIT_REACHED: "login", GROK_USAGE_EXHAUSTED: "login", NAI_USAGE_EXHAUSTED: "login", AGY_QUOTA_EXHAUSTED: "login",
  GROK_SUBSCRIPTION_REQUIRED: "login", NAI_SUBSCRIPTION_REQUIRED: "login", OAUTH_ACCESS_DENIED: "login",
  GROK_ACCESS_DENIED: "login", GROK_AUTH_ACCESS_DENIED: "login", ACCOUNT_ACCESS_DENIED: "login",

  // The provider refused the prompt: only a different prompt can succeed.
  MODERATION_REFUSED: "refused", SAFETY_REFUSAL: "refused", GROK_IMAGE_MODERATION_BLOCKED: "refused", MINIMAX_SAFETY_BLOCKED: "refused",
  // fal refused the content (possibly charged); only a different prompt can succeed.
  FAL_CONTENT_POLICY: "refused",
  CONTENT_POLICY_REJECTED: "refused",
  MODERATION_UNAVAILABLE: "busy",

  // The request itself was wrong: the node has to change before a new run is asked for.
  FAL_INPUT_REJECTED: { kind: "other", next: "fix-input", retryable: false },
  FAL_INPUT_UNSUPPORTED: { kind: "other", next: "fix-input", retryable: false },
  FAL_MODEL_INVALID: { kind: "other", next: "fix-input", retryable: false },
  FAL_REQUEST_TOO_LARGE: { kind: "other", next: "fix-input", retryable: false },
  FAL_SUBMISSION_REJECTED: { kind: "other", next: "fix-input", retryable: false },
  FAL_REPEATED_CHARGEABLE_FAILURE: { kind: "other", next: "fix-input", retryable: false },
  INVALID_REQUEST: { kind: "other", next: "fix-input", retryable: false },
  INVALID_MODERATION: { kind: "other", next: "fix-input", retryable: false },
  NAI_BAD_REQUEST: { kind: "other", next: "fix-input", retryable: false },
  REF_TOO_LARGE: { kind: "other", next: "fix-input", retryable: false },
  REF_NOT_BASE64: { kind: "other", next: "fix-input", retryable: false },
  REF_EMPTY: { kind: "other", next: "fix-input", retryable: false },
  REF_TOO_MANY: { kind: "other", next: "fix-input", retryable: false },
  TOO_MANY_INPUT_IMAGES: { kind: "other", next: "fix-input", retryable: false },
  KIE_REF_UNSUPPORTED: { kind: "other", next: "fix-input", retryable: false },
  KIE_COUNT_UNSUPPORTED: { kind: "other", next: "fix-input", retryable: false },
  // Seedream 5.5 left the KIE lane: the node has to move to the fal lane before it is asked again (nothing was sent).
  KIE_MODEL_MOVED: { kind: "other", next: "fix-input", retryable: false },
  KIE_IMAGE_FORMAT_UNSUPPORTED: { kind: "other", next: "fix-input", retryable: false },
  KIE_IMAGE_TOO_LARGE: { kind: "other", next: "fix-input", retryable: false },
  NODE_COUNT_INVALID: { kind: "other", next: "fix-input", retryable: false },
  // A styling node that cannot run (photo slots, extra inputs, a stale prompt): the node has to change first.
  ...Object.fromEntries(STYLING_REFUSAL_CODES.map((code) => [code, { kind: "other", next: "fix-input", retryable: false } as const])),

  // The step before it failed, so this one was never sent. Sending the cell again is safe.
  UPSTREAM_FAILED: "other",
  // The step before it is in doubt: what this cell would read does not exist yet, and nothing may be sent.
  UPSTREAM_UNKNOWN: "doubt",
};

/** A code that is busy by its shape: a rate limit, a 5xx, or a lane waiting out a cooldown. */
const BUSY_CODE = /_RATE_LIMITED$|_5XX$|COOLDOWN/;

function reasonOf(kind: BatchCellKind, rule?: KindRule): BatchCellReason {
  const over = rule !== undefined && typeof rule !== "string" ? rule : undefined;
  return { kind, next: over?.next ?? NEXT_OF_KIND[kind], retryable: over?.retryable ?? RETRYABLE_OF_KIND[kind] };
}

/**
 * A failed cell of a batch, as what it is and what to do about it.
 *
 * A result in doubt is never retryable, whatever code came with it: the provider may have accepted it and billed for it,
 * and the app never sends an image twice. A canceled cell is the opposite: the ledger settled it before it was sent, so
 * sending it again is exactly what the user is asking for.
 */
export function classifyBatchFailure(input: { outcome: "failed" | "skipped" | "canceled" | "doubt"; reasonCode: string | null | undefined }): BatchCellReason {
  if (input.outcome === "doubt") return reasonOf("doubt");
  if (input.outcome === "canceled") return reasonOf("canceled");
  const code = input.reasonCode;
  if (!code) return reasonOf("other");
  const rule = KIND_BY_CODE[code];
  if (rule !== undefined) return reasonOf(typeof rule === "string" ? rule : rule.kind, rule);
  return reasonOf(BUSY_CODE.test(code) ? "busy" : "other");
}
