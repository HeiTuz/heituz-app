import { useMemo } from "react";
import { useI18n } from "../../i18n";
import { resultsText } from "../../i18n/uiResults";
import { useCreditPlan } from "../../hooks/useCreditPlan";
import { useLaneCatalog } from "../../hooks/useLaneCatalog";
import { imagesOfState, limitAlternativeOf, limitCreditsOf, type CreditAlternative } from "../../lib/completionToast";
import { tryOtherModel } from "../../lib/resultActions/otherModel";
import { isVideoItem } from "../../lib/videoMedia";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { Button } from "../ui";

/**
 * The credit model this result could be made with instead, or null. It is offered only to someone who can run it (the credit state is ready or
 * ready for the beta, and the balance covers the model's price), only for an image made on an account lane, and only one model per result.
 */
export function useOtherModelOffer(item: GenerateItem | null): CreditAlternative | null {
  const catalog = useLaneCatalog().catalog;
  const capabilities = useAppStore((state) => state.modelCapabilities);
  const plan = useCreditPlan();
  const images = useAppStore(imagesOfState);
  const provider = item?.provider ?? null;
  const model = item?.model ?? null;
  const video = item ? isVideoItem(item) : true;
  return useMemo(
    () => (provider && model && !video
      ? limitAlternativeOf({ catalog, capabilities, provider, model, onCreateScreen: true, imageRun: true, credits: limitCreditsOf(plan), images })
      : null),
    [catalog, capabilities, provider, model, video, plan, images],
  );
}

/** The one secondary offer under a result's actions: not a main button, and it runs nothing (it moves the settings to the create form and stops at the generate button). */
export function OtherModelCta({ item }: { readonly item: GenerateItem }) {
  const { locale } = useI18n();
  const offer = useOtherModelOffer(item);
  if (!offer) return null;
  const label = resultsText(locale, offer.basis === "provisional" ? "otherModelFrom" : "otherModel", { n: Math.ceil(offer.credits) });
  return (
    <div className="result-actions__offer">
      <Button size="sm" variant="secondary" title={resultsText(locale, "otherModelHint")} onClick={() => void tryOtherModel(item, offer)}>{label}</Button>
    </div>
  );
}
