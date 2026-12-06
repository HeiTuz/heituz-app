// 0.09.8 — centralized catch-block dispatcher.
// Reads `err.code` (set by api.ts jsonFetch / postNodeGenerate), falls back to
// pattern classifier, then routes to showToast or showErrorCard based on the
// spec registered in errorCodes.ts.

import { resolveErrorSpec, type ImaErrorCode } from "./errorCodes";
import { t } from "../i18n";
import { requireLanAuthentication } from "./lanSession";
import { needsPolicyNotice } from "./policyRefusal";
import { notifyAccountChanged } from "./accountConnection";
import { openCloudConsent } from "./cloudConsentPrompt";
import { laneCooldownRemaining, recordLaneCooldown, type LaneRequestIdentity } from "./laneCooldownUi";

export type ErrorStore = {
  showToast: (message: string, error?: boolean) => void;
  showErrorCard: (code: ImaErrorCode, params?: { fallbackMessage?: string; cardKey?: string; cta?: "reauth" | "reload" | "retry" | "dismiss" }) => void;
};

/**
 * A policy refusal of a request that spent credits gets the same one line for every such model: refused requests can use up credits
 * without an image. The caller that knows what the request was billed as marks the error (`billing: "credits"`); nothing here looks at
 * a model, and nothing is blocked or returned because of it.
 */
function withPolicyNotice(code: ImaErrorCode, err: unknown, message: string): string {
  if (!needsPolicyNotice(code, err)) return message;
  return message ? `${message} ${t("credits.policyNotice")}` : t("credits.policyNotice");
}

export function handleError(err: unknown, store: ErrorStore, lane?: LaneRequestIdentity): { code: ImaErrorCode; message: string } {
  if (lane) recordLaneCooldown(err, lane);
  const { code, spec, message } = resolveErrorSpec(err);
  if (lane && code === "ACCOUNT_LIMIT_REACHED" && laneCooldownRemaining(lane.provider) > 0) return { code, message };
  if (code === "LAN_TOKEN_REQUIRED") {
    const epoch = (err as { authEpoch?: unknown } | null)?.authEpoch;
    requireLanAuthentication(typeof epoch === "number" ? epoch : undefined);
    return { code, message };
  }
  // A failure that says the login is gone or ended: the settings, the home screen and the model list must not keep saying "connected".
  if (code === "CLOUD_CONSENT_REQUIRED") openCloudConsent();
  if (code === "ACCOUNT_LOGIN_REQUIRED" || code === "ACCOUNT_EXPIRED") notifyAccountChanged();
  if (spec.surface === "card") {
    const retryAfterMs = (err as { retryAfterMs?: unknown } | null)?.retryAfterMs;
    const retryHint = code === "ACCOUNT_LIMIT_REACHED" && typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs >= 0
      ? t("errorCard.accountLimitRetryAfter", { minutes: Math.max(1, Math.ceil(retryAfterMs / 60_000)) }) : "";
    const fallbackMessage = withPolicyNotice(code, err, message);
    store.showErrorCard(code, { fallbackMessage: [fallbackMessage, retryHint].filter(Boolean).join(" "), cardKey: spec.cardKey, cta: spec.cta });
  } else {
    const toastMsg = spec.toastKey ? t(spec.toastKey) : message || t("toast.generateFailed");
    store.showToast(toastMsg, true);
    if (code === "JOB_TRACKING_TIMEOUT") return { code, message: toastMsg };
  }
  return { code, message };
}
