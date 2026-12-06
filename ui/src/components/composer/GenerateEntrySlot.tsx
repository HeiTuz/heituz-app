import { useMemo } from "react";
import { useCreditPlan } from "../../hooks/useCreditPlan";
import { useKeyStatus } from "../../hooks/useKeyStatus";
import { useLaneCatalog } from "../../hooks/useLaneCatalog";
import { useI18n } from "../../i18n";
import { createText } from "../../i18n/uiCreate";
import { effectiveCoreGenerationMode } from "../../lib/coreGenerationMode";
import { imagesOfState, limitAlternativeOf, limitCreditsOf, type CreditAlternative } from "../../lib/completionToast";
import { openAccountSettings } from "../../lib/settingsFocus";
import { requestGenerateFocus } from "../../store/promptFocus";
import { useAppStore } from "../../store/useAppStore";
import type { ImageModel, Provider } from "../../types";
import { Button } from "../ui/Button";
import type { GenerateEntry } from "./generateEntry";

type Waiting = Exclude<GenerateEntry, "ready">;

/**
 * The generate slot while the user's own account is what pays and no account is connected: the one step that frees the button, in its place.
 * "connect" opens the account settings; "checking" and "unreadable" are the button held off, saying why (`GenerateEntryReason` is the line below).
 * Nothing here sends a request; the generate press is the only thing that does, and it is back as soon as the answer is in.
 */
export function GenerateEntrySlot({ entry }: { readonly entry: Waiting }) {
  const { t, locale } = useI18n();
  if (entry === "connect") {
    return <button type="button" className="generate-btn generate-btn--entry" aria-describedby="generate-reason" onClick={() => openAccountSettings("connections")}>{t("home.connect.action")}</button>;
  }
  return <button type="button" className="generate-btn generate-btn--entry" disabled aria-describedby="generate-reason">{createText(locale, entry === "checking" ? "entryChecking" : "entryUnreadable")}</button>;
}

/**
 * The credit model the create form could make this image with while no account is connected: only for someone who can run it (the credit read is ready, or
 * ready for the beta, and the balance covers the model's price), and only one. A person who holds credits is not stopped by a missing account: the slot's own
 * step is still "connect", and this is the second way, never the main one.
 */
function useCreditSwitch(): CreditAlternative | null {
  const catalog = useLaneCatalog().catalog;
  const capabilities = useAppStore((state) => state.modelCapabilities);
  const provider = useAppStore((state) => state.provider);
  const model = useAppStore((state) => state.imageModel);
  const video = useAppStore((state) => effectiveCoreGenerationMode(state) === "video");
  const plan = useCreditPlan();
  const images = useAppStore(imagesOfState);
  return useMemo(
    () => (video ? null : limitAlternativeOf({ catalog, capabilities, provider, model, onCreateScreen: true, imageRun: true, credits: limitCreditsOf(plan), images })),
    [catalog, capabilities, provider, model, video, plan, images],
  );
}

/** Switches the form to that credit model and stops at the generate button: nothing is sent, the run goes through its plan dialog as ever. */
function switchToCredits(alternative: CreditAlternative): void {
  const state = useAppStore.getState();
  state.setProvider(alternative.provider as Provider);
  state.setImageModel(alternative.modelId as ImageModel);
  requestGenerateFocus();
}

/** "Connect" for a person who holds credits: the line says both ways, and the credit model is one press away (it only changes the model). */
function ConnectReason() {
  const { t, locale } = useI18n();
  const alternative = useCreditSwitch();
  if (!alternative) return <p role="status" id="generate-reason" className="generate-row__reason">{t("form.connectFirst")}</p>;
  const label = createText(locale, alternative.basis === "provisional" ? "entryCreditSwitchFrom" : "entryCreditSwitch", { n: Math.ceil(alternative.credits) });
  return (
    <div className="generate-row__reason generate-row__reason--recheck">
      <p role="status" id="generate-reason">{createText(locale, "entryCreditsReason")}</p>
      <Button variant="secondary" size="sm" className="generate-row__credit-switch" onClick={() => switchToCredits(alternative)}>{label}</Button>
    </div>
  );
}

/** The line under the slot: why the button is not there, and for an unreadable state the one way to ask again. */
export function GenerateEntryReason({ entry }: { readonly entry: Waiting }) {
  const { t, locale } = useI18n();
  const { mutate } = useKeyStatus();
  if (entry === "connect") return <ConnectReason />;
  if (entry === "checking") return <p role="status" id="generate-reason" className="generate-row__reason">{createText(locale, "entryCheckingReason")}</p>;
  return (
    <div className="generate-row__reason generate-row__reason--recheck">
      <p role="status" id="generate-reason">{createText(locale, "entryUnreadableReason")}</p>
      <Button variant="secondary" size="sm" onClick={() => { void mutate(); }}>{t("provider.retryStatusCheck")}</Button>
    </div>
  );
}
