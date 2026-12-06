import type { Locale } from "../i18n/locale";
import { uiFeedbackHoldCreditsNext, uiFeedbackText } from "../i18n/uiFeedback";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/**
 * For a request in doubt, why the app cannot look at it again and what the user can do next. A request that "check again" can still
 * settle says so and sends the user there. One it cannot settle (the service gave no task number to ask about, the wait ran out, the app
 * restarted in between, the result is past its period) is explained by what happened, and the next step depends on how it is paid: the
 * place to see whether it was billed is the account's own history for a subscription, the credit usage for credits.
 *
 * Pure: the reason code is the ledger's (`lib/engine/classify.ts`, `lib/engine/recovery.ts`); a code the app does not know falls to
 * `other`, never shown raw. Every key is a literal so the dictionary contract can see it.
 */

export type GuidanceKind =
  | "lookup" | "sentNoAnswer" | "timeout" | "canceledAfterSend" | "restarted" | "resultGone" | "providerUnnamed" | "lookupFailed" | "other";

const SENT_NO_ANSWER = new Set([
  "NETWORK_FAILED", "PROVIDER_RECEIPT_LOST", "PROVIDER_OUTCOME_UNKNOWN", "RESPONSES_STREAM_ERROR", "STREAM_PARSE_FAILED",
  "KIE_SUBMISSION_UNKNOWN", "FAL_SUBMISSION_UNKNOWN", "GROK_UPSTREAM_ERROR",
]);
const TIMEOUT = new Set(["OAUTH_IMAGE_TIMEOUT", "RESPONSES_IMAGE_TIMEOUT", "JOB_TRACKING_TIMEOUT", "FAL_LOCAL_WAIT_TIMEOUT"]);
const CANCELED = new Set(["CANCELED_AFTER_SUBMIT", "CANCEL_AFTER_RESULT", "FAL_CANCELED_BY_REQUEST"]);
const RESTARTED = new Set(["ENGINE_RESTARTED_DURING_SUBMISSION", "ENGINE_RESTARTED_NOT_RECONCILABLE", "RECOVERY_FAILED", "ENGINE_RECOVERED", "ENGINE_RUN_ABORTED"]);
const RESULT_GONE = new Set(["FAL_RESULT_EXPIRED", "FAL_RESULT_RECORD_EXPIRED", "ENGINE_COMMIT_EVIDENCE_MISSING", "RESULT_PARTIAL", "RESULT_COMMIT_FAILED"]);
const LOOKUP_FAILED = new Set([
  "FAL_TASK_NOT_FOUND", "FAL_LOOKUP_UNAUTHORIZED", "FAL_LOOKUP_UNAVAILABLE", "FAL_LOOKUP_URL_UNAVAILABLE", "FAL_DOWNLOAD_FAILED", "FAL_URL_REJECTED",
  "FAL_STATUS_INVALID", "FAL_RESULT_INVALID", "FAL_RESULT_NO_IMAGE", "FAL_RECEIPT_MISSING",
]);

export function guidanceKindOf(reasonCode: string | null, reconcilable: boolean): GuidanceKind {
  if (reconcilable) return "lookup";
  if (reasonCode === null) return "other";
  if (SENT_NO_ANSWER.has(reasonCode)) return "sentNoAnswer";
  if (TIMEOUT.has(reasonCode)) return "timeout";
  if (CANCELED.has(reasonCode)) return "canceledAfterSend";
  if (RESTARTED.has(reasonCode)) return "restarted";
  if (RESULT_GONE.has(reasonCode)) return "resultGone";
  if (reasonCode === "FAL_TASK_FAILED_OTHER") return "providerUnnamed";
  if (LOOKUP_FAILED.has(reasonCode)) return "lookupFailed";
  return "other";
}

function whyText(t: Translate, kind: GuidanceKind): string {
  switch (kind) {
    case "lookup": return t("hold.guide.why.lookup");
    case "sentNoAnswer": return t("hold.guide.why.sentNoAnswer");
    case "timeout": return t("hold.guide.why.timeout");
    case "canceledAfterSend": return t("hold.guide.why.canceledAfterSend");
    case "restarted": return t("hold.guide.why.restarted");
    case "resultGone": return t("hold.guide.why.resultGone");
    case "providerUnnamed": return t("hold.guide.why.providerUnnamed");
    case "lookupFailed": return t("hold.guide.why.lookupFailed");
    case "other": return t("hold.guide.why.other");
  }
}

function nextText(t: Translate, kind: GuidanceKind, billing: string | undefined, locale: Locale | undefined): string {
  if (kind === "lookup") return t("hold.guide.next.recheck");
  if (billing === "subscription") return t("hold.guide.next.subscription");
  // Credits: the balance is read in the settings' credits block (there is no usage history screen). The words are the redesign's own
  // (uiFeedback.ts); a caller that does not say its language gets the dictionary's older line.
  if (billing === "credits") return locale ? uiFeedbackText(uiFeedbackHoldCreditsNext, locale) : t("hold.guide.next.credits");
  if (billing === "dev") return t("hold.guide.next.dev");
  return t("hold.guide.next.generic");
}

export interface HoldGuidance {
  readonly kind: GuidanceKind;
  readonly why: string;
  readonly next: string;
}

export function holdGuidance(t: Translate, hold: { readonly reasonCode: string | null; readonly reconcilable: boolean; readonly billing?: string | undefined }, locale?: Locale): HoldGuidance {
  const kind = guidanceKindOf(hold.reasonCode, hold.reconcilable);
  return { kind, why: whyText(t, kind), next: nextText(t, kind, hold.billing, locale) };
}
