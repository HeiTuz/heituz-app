import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useLaneCatalog } from "../../hooks/useLaneCatalog";
import { uiCreditFactText, type CreditFactKey } from "../../i18n/uiCreditState";
import { uiModelPickerText } from "../../i18n/uiModelPicker";
import { catalogHintOf } from "../../lib/creditRow";
import { OptionChips } from "./OptionChips";
import "../../styles/ui-model-picker.css";
import type { ModelCapability } from "../../../../shared/capability/schema";
import { useI18n } from "../../i18n";
import { InfoTip } from "../controls/InfoTip";
import { useAppStore } from "../../store/useAppStore";
import { activeCapabilityOf, billingFactLabel, capabilityFactsOf, sizeFactLabel } from "../../lib/capabilityFacts";

/**
 * What the form tells about the model it will use, taken from the server's capability list: three chips (how many reference
 * images, whether the size is what comes back, who pays) and a details panel in the shape of the readiness popup's facts list.
 * A model the list does not know gets nothing, never a guess.
 */

function FactRow({ label, children }: { label: string; children: string }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

export function CapabilityFacts({ capability, defaultOpen = false, limitKey }: { capability: ModelCapability | undefined; defaultOpen?: boolean; limitKey?: CreditFactKey | null }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  const moreRef = useRef<HTMLButtonElement>(null);
  if (!capability) return null;
  const facts = capabilityFactsOf(capability);
  const yesNo = (value: boolean) => t(value ? "capability.fact.yes" : "capability.fact.no");
  // This is a disclosure, not a dialog: Escape closes it and hands focus back to the button that opened it.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !open) return;
    event.stopPropagation();
    setOpen(false);
    moreRef.current?.focus();
  };
  // A credit model that runs as a queued job the app can ask about again (fal): what asking again and canceling do. No claim about
  // credits comes back with it: whether a failed request is charged is the settlement's to say.
  const queued = facts.billing === "credits" && facts.canReconcile;
  const operations = [facts.canEdit ? t("capability.fact.opEdit") : null, facts.canMask ? t("capability.fact.opMask") : null]
    .filter((label): label is string => label !== null);
  return (
    <div className="capability-facts" onKeyDown={onKeyDown}>
      <ul className="capability-facts__chips" aria-label={t("capability.chipsAria")}>
        <li className="capability-chip">{t("capability.maxRefs", { n: facts.maxRefs })}</li>
        <li className="capability-chip" data-size={facts.size}>{sizeFactLabel(t, facts.size)}</li>
        <li className="capability-chip" data-billing={facts.billing}>{billingFactLabel(t, facts.billing)}</li>
        <li>
          <button ref={moreRef} type="button" className="capability-facts__more" aria-expanded={open} aria-controls={panelId}
            onClick={() => setOpen((value) => !value)}>
            {t("capability.details")}
          </button>
        </li>
      </ul>
      {open ? (
        <dl id={panelId} className="capability-facts__panel provider-readiness__facts" aria-label={t("capability.panelAria")}>
          <FactRow label={t("capability.fact.refs")}>{t("capability.fact.refsValue", { image: facts.maxRefs, edit: facts.editRefs })}</FactRow>
          <FactRow label={t("capability.fact.size")}>{sizeFactLabel(t, facts.size)}</FactRow>
          {facts.sizeEvidence ? <FactRow label={t("capability.fact.evidence")}>{t("capability.fact.evidenceValue", facts.sizeEvidence)}</FactRow> : null}
          <FactRow label={t("capability.fact.billing")}>{billingFactLabel(t, facts.billing)}</FactRow>
          {limitKey ? <FactRow label={uiModelPickerText(locale, "limitLabel")}>{uiCreditFactText(locale, limitKey)}</FactRow> : null}
          <FactRow label={t("capability.fact.operations")}>{operations.length > 0 ? operations.join(" · ") : t("capability.fact.opGenerateOnly")}</FactRow>
          <FactRow label={t("capability.fact.reconcile")}>{yesNo(facts.canReconcile)}</FactRow>
          <FactRow label={t("capability.fact.cancel")}>{yesNo(facts.canCancel)}</FactRow>
          {facts.renderer ? <FactRow label={t("capability.fact.renderer")}>{facts.renderer}</FactRow> : null}
          {queued ? <FactRow label={t("capability.fact.queue")}>{`${t("capability.queue.lookup")} ${t("capability.queue.cancel")}`}</FactRow> : null}
        </dl>
      ) : null}
    </div>
  );
}

/** The limit line of the selected model, folded in the details panel: an account row follows the account's limit, a credit row is checked before it runs (a start price says it can cost more). */
function limitKeyOf(billing: ModelCapability["billing"] | undefined, provisional: boolean): CreditFactKey | null {
  if (billing === "subscription") return "limitAccount";
  if (billing === "credits") return provisional ? "limitFrom" : "limitCredits";
  return null;
}

/** Under the model of the create form: the chips of the options a person changes often, then the facts of the model. */
export function SelectedModelFacts() {
  const capability = useAppStore(activeCapabilityOf);
  const provider = useAppStore((state) => state.provider);
  const imageModel = useAppStore((state) => state.imageModel);
  const catalog = useLaneCatalog().catalog;
  const provisional = catalogHintOf(catalog)(provider, imageModel)?.basis === "provisional";
  return (
    <>
      <OptionChips />
      <CapabilityFacts capability={capability} limitKey={limitKeyOf(capability?.billing, provisional)} />
    </>
  );
}

/** Under the size controls: a ratio-only model is asked for a shape, and the pixels it returns may differ. */
export function SizeRatioNote() {
  const { t } = useI18n();
  const capability = useAppStore(activeCapabilityOf);
  if (capability?.outputSize !== "ratio-only") return null;
  return <InfoTip label={t("size.title")} describedById="capability-ratio-help">{t("capability.ratioHelp")}</InfoTip>;
}
