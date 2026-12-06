import type { ReactNode } from "react";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { uiModelPickerText } from "../i18n/uiModelPicker";
import { generationSummary } from "../lib/generationSummary";
import { optionSlotsOf } from "./form/optionChipModel";
import type { JumpTarget } from "./form/optionFocus";
import { CostLine } from "./form/CostLine";
import { useJump } from "./form/OptionChips";
import { InfoTip } from "./controls/InfoTip";
import "../styles/ui-model-picker.css";

/** One item of the summary. It is a button that moves focus to the control it names (never changes it) where there is one; otherwise it is plain text. */
function SummaryItem({ target, name, children, title, className }: { target: JumpTarget | null; name: string; children: ReactNode; title?: string | undefined; className?: string }) {
  const { locale } = useI18n();
  const jump = useJump();
  if (target === null) return <span className={className} title={title}>{children}</span>;
  return (
    <button type="button" className={`generation-summary__item${className ? ` ${className}` : ""}`} data-jump={target} title={title}
      onClick={() => jump(target)} aria-description={uiModelPickerText(locale, "summaryJump", { name })}>
      {children}
    </button>
  );
}

export function GenerationSummary() {
  const state = useAppStore();
  const { t } = useI18n();
  if (state.uiMode !== "classic") return null;
  const view = generationSummary(state, state.getResolvedSize());
  const slots = optionSlotsOf(state);
  return (
    <div className="generation-summary" aria-label={t("generationSummary.label")} aria-live="polite">
      <SummaryItem target="model" name={t("generationSummary.model")} className="generation-summary__model" title={view.model || undefined}>
        {t("generationSummary.model")}: {view.modelLabel || t("generationSummary.unselected")}
      </SummaryItem>
      <SummaryItem target="refs" name={t("generationSummary.references")}>
        {t("generationSummary.references")}: {view.refs === null ? t("generationSummary.unconfirmed") : view.refs}{view.urlReference ? ` · ${t("generationSummary.url")}` : ""}{view.refsUnsupported ? ` · ${t("generationSummary.unsupported")}` : ""}
      </SummaryItem>
      <SummaryItem target={slots.size ? "size" : null} name={t("size.title")}>
        {t(state.videoModelSelected ? "generationSummary.size" : "pixels.requested")}: {view.size === null ? t("generationSummary.providerSettings") : view.size === "auto" ? t("generationSummary.auto") : view.size}
      </SummaryItem>
      <SummaryItem target={slots.count === "free" ? "count" : null} name={t("generationSummary.count")}>
        {t("generationSummary.count")}: {view.count === null ? t("generationSummary.providerSettings") : t(view.maximum ? "generationSummary.maximum" : "generationSummary.images", { count: view.count })}
      </SummaryItem>
      {view.dynamic ? <InfoTip label={t("generationSummary.providerSettings")}>{t("generationSummary.dynamic")}</InfoTip> : null}
      <CostLine />
    </div>
  );
}
