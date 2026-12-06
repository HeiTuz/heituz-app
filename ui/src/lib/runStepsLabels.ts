import { loadSystemLocale, type Locale } from "../i18n/locale";
import { uiCreditText } from "../i18n/uiCredit";
import type { RunStepCharge, RunStepId, RunStepState } from "./runStepsModel";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** One literal key per case, so the dictionary contract can see every key the step bar uses. */

export function stepLabel(t: Translate, id: RunStepId): string {
  if (id === "review") return t("runSteps.review");
  return id === "mpw" ? t("runSteps.mpw") : t("runSteps.image");
}

export function stateLabel(t: Translate, state: RunStepState): string {
  switch (state) {
    case "waiting": return t("runSteps.state.waiting");
    case "running": return t("runSteps.state.running");
    case "done": return t("runSteps.state.done");
    case "skipped": return t("runSteps.state.skipped");
    case "bypassed": return t("runSteps.state.bypassed");
    case "failed": return t("runSteps.state.failed");
    case "unknown": return t("runSteps.state.unknown");
    case "dismissed": return t("runSteps.state.dismissed");
    case "awaiting": return t("runSteps.state.awaiting");
    case "canceled": return t("runSteps.state.canceled");
  }
}

/**
 * The language the screen is in now, for words that live in the credit surfaces' own tables (`uiCredit.ts`) and so cannot come through the bar's `t`: the
 * store keeps the chosen language where `loadLocale` reads it (the bar sits in the form and re-draws when the language changes). A caller that knows the
 * language says it.
 */
export function chargeLabel(t: Translate, charge: RunStepCharge, locale: Locale = loadSystemLocale()): string {
  const n = charge.n ?? 0;
  switch (charge.kind) {
    case "subscription": return t("runSteps.charge.subscription", { n });
    case "text": return t("runSteps.charge.text", { n });
    // The words are the credit surfaces' own ("about N credits used (estimated)"), in the language the screen is in now.
    case "creditsEstimated": return uiCreditText(locale, "stepCredits", { n });
    case "reused": return t("runSteps.charge.reused");
    case "bypassed": return t("runSteps.charge.bypassed");
    case "unknown": return t("runSteps.charge.unknown");
  }
}
