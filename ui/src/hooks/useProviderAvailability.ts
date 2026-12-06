// 060 — provider availability hook, extracted verbatim from the retired
// ProviderSelect grid so readiness surfaces share one source of truth.
import { useOAuthStatus } from "./useOAuthStatus";
import { useBilling } from "./useBilling";
import { useGrokStatus } from "./useGrokStatus";
import { useKeyStatus } from "./useKeyStatus";
import type { Provider } from "../types";
import { useI18n } from "../i18n";
import { useLaneCatalog } from "./useLaneCatalog";
import { deriveComfyDisplay, comfyDisplayMessageKey } from "../lib/comfyDisplay";
import { IS_DEV_UI } from "../lib/devMode";

export type ProviderAvailability = {
  ok: boolean;
  reason: string;
  hint?: string;
  transient?: "loading" | "error";
  retry?: () => void;
};

export function useProviderAvailability(): Record<Provider, ProviderAvailability> {
  const { t } = useI18n();
  const oauth = useOAuthStatus();
  const billing = useBilling();
  const grok = useGrokStatus();
  const { data: keyStatus } = useKeyStatus();

  const oauthReady = oauth?.status === "ready";
  let oauthReason = t("provider.oauthNotReady");
  let oauthHint: string | undefined;
  if (oauth?.status === "auth_required") {
    oauthReason = t("provider.codexLoginRequired");
    oauthHint = t("provider.codexLoginHint");
  } else if (oauth?.status === "starting") {
    oauthReason = t("provider.oauthStarting");
  } else if (!oauth) {
    oauthReason = t("provider.serverUnreachable");
  }

  const apiOk = !billing.loading && !billing.error && billing.data?.apiKeyValid === true;
  const apiTransient = billing.loading ? "loading" : billing.error ? "error" : undefined;
  const apiReason = billing.loading
    ? t("settings.account.status.checking")
    : billing.error
      ? t("provider.statusCheckFailed")
      : apiOk ? "" : t("provider.apiInvalid");

  const grokReady = grok?.status === "ready";
  const grokReason = !grok
    ? t("provider.grokNotReady")
    : grok.status === "offline"
      ? t("provider.grokOffline")
      : grok.status === "no_image_model"
        ? t("provider.grokNoImageModel")
        : grok.status === "error"
          ? t("provider.grokNotReady")
          : "";

  const xaiKeyOk = keyStatus?.xai?.valid === true;
  const geminiKeyOk = keyStatus?.gemini?.valid === true || keyStatus?.vertex?.valid === true;
  const atlasCloudKeyOk = keyStatus?.atlascloud?.valid === true;
  const minimaxKeyOk = keyStatus?.minimax?.valid === true;
  const naiKeyOk = keyStatus?.nai?.valid === true;
  const laneCatalog = useLaneCatalog();
  const comfyDisplay = deriveComfyDisplay(laneCatalog, null);

  return {
    kie: { ok: laneCatalog.catalog?.kie?.status === "ready",
      reason: laneCatalog.catalog?.kie?.status === "ready" ? "" : t("provider.kieApiKeyRequired") },
    fal: { ok: laneCatalog.catalog?.fal?.status === "ready",
      // The development key is a development fact: a product build has no credit plan yet, which is all a user needs to read.
      reason: laneCatalog.catalog?.fal?.status === "ready" ? "" : t(IS_DEV_UI ? "provider.falNotReady" : "model.soon") },
    oauth: { ok: oauthReady, reason: oauthReason, hint: oauthHint },
    api: {
      ok: apiOk,
      reason: apiReason,
      ...(apiTransient ? { transient: apiTransient } : {}),
      retry: billing.retry,
    },
    grok: {
      ok: grokReady,
      reason: grokReason,
      hint: grokReady ? undefined : t("provider.grokOfflineHint"),
    },
    "grok-api": {
      ok: xaiKeyOk,
      reason: xaiKeyOk ? "" : t("provider.xaiApiKeyRequired"),
    },
    agy: {
      ok: true,
      reason: "",
    },
    "gemini-api": {
      ok: geminiKeyOk,
      reason: geminiKeyOk ? "" : t("provider.geminiApiKeyRequired"),
    },
    atlascloud: {
      ok: atlasCloudKeyOk,
      reason: atlasCloudKeyOk ? "" : t("provider.atlasCloudApiKeyRequired"),
    },
    minimax: {
      ok: minimaxKeyOk,
      reason: minimaxKeyOk ? "" : t("provider.minimaxApiKeyRequired"),
    },
    nai: {
      ok: naiKeyOk,
      reason: naiKeyOk ? "" : t("provider.naiApiKeyRequired"),
    },
    comfy: {
      ok: comfyDisplay.laneAvailable,
      reason: t(comfyDisplay.laneAvailable ? "comfy.display.available" : comfyDisplayMessageKey(comfyDisplay, laneCatalog)),
      hint: t("comfy.display.chooseWorkflow"),
    },
  };
}
