import { errorCodes, resolveErrorSpec, type ImaErrorCode } from "./errorCodes";
import { needsPolicyNotice } from "./policyRefusal";
import { STYLING_REFUSAL_CODES } from "../../../shared/workflow/styling";

export type NodeRetryAction = "retry" | "auth" | "fix-input";

export type NodeErrorInfo = {
  message: string;
  code: ImaErrorCode;
  retryable: boolean;
  action: NodeRetryAction;
  occurredAt: number;
  /** A policy refusal of a request billed in credits: the node card adds the one-line credits notice (decision 21). */
  creditsPolicy?: true;
};

/**
 * Inline node-card action per error code (020, wp2 audit blocker #1).
 * Differs from the global ErrorCard CTA: node-local recovery for
 * reload-class failures is a retry, and account/key/quota failures point
 * to auth remediation instead of dismiss.
 */
const AUTH_CODES: readonly ImaErrorCode[] = [
  "AUTH_CHATGPT_EXPIRED",
  "AUTH_API_KEY_INVALID",
  "APIKEY_DISABLED",
  "AGY_QUOTA_EXHAUSTED",
];
const RETRY_EXTRA_CODES: readonly ImaErrorCode[] = ["EMPTY_RESPONSE", "DB_ERROR", "UNKNOWN"];

export function nodeRetryAction(code: ImaErrorCode): NodeRetryAction {
  if (AUTH_CODES.includes(code)) return "auth";
  const cta = errorCodes[code]?.cta;
  if (cta === "reauth") return "auth";
  if (cta === "retry" || cta === "reload" || RETRY_EXTRA_CODES.includes(code)) return "retry";
  return "fix-input";
}

/**
 * Refusals made before anything was sent. The server's sentence for them is English and addressed to
 * a client, so the node card shows the app's own wording instead: this is its i18n key (undefined for
 * every other code). Kept as a key, not text, so this module stays free of the translation tables.
 */
const REFUSAL_CODES: readonly ImaErrorCode[] = [
  "WORKFLOW_INVALID", "RUN_STEP_UNCERTAIN", "RUN_STEP_IN_PROGRESS",
  "UPSTREAM_FAILED", "UPSTREAM_UNKNOWN", "RUN_BLOCKED_UNKNOWN", "SPEND_CAP_EXCEEDED", "SPEND_ESTIMATE_UNAVAILABLE", "CREDIT_ESTIMATE_UNAVAILABLE", "CREDIT_INSUFFICIENT_BALANCE", "PLAN_CHANGED", "GRAPH_VERSION_MISMATCH",
  // Seedream 5.5 left the KIE lane: the server's sentence names the lane, which the customer text policy would replace with "the service is unavailable".
  "KIE_MODEL_MOVED", "KIE_RECOVERY_MODEL_MOVED",
  // The server sentence for a missing consent is English; the node card says the terms changed.
  "CLOUD_CONSENT_REQUIRED",
  // 서버 문장은 영어라 노드 카드는 앱 문구를 쓴다.
  "CREDIT_QUOTE_EXCEEDS_ESTIMATE", "CLOUD_CREDIT_BETA_REQUIRED", "CLOUD_SESSION_REQUIRED",
  // A styling node that cannot run: the node card tells what to fix in the app's words.
  ...STYLING_REFUSAL_CODES,
];

export function refusalMessageKey(code: ImaErrorCode | undefined): string | undefined {
  return code && REFUSAL_CODES.includes(code) ? errorCodes[code].toastKey : undefined;
}

export function buildNodeErrorInfo(err: unknown): NodeErrorInfo {
  const { code, message } = resolveErrorSpec(err);
  const action = nodeRetryAction(code);
  return {
    message,
    code,
    retryable: action === "retry",
    action,
    occurredAt: Date.now(),
    ...(needsPolicyNotice(code, err) ? { creditsPolicy: true as const } : {}),
  };
}
