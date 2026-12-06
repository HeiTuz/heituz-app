import { useI18n } from "../../i18n";
import { imageOptionSupport } from "../../lib/imageOptionSupport";
import { REASONING_EFFORT_OPTIONS, type ReasoningEffort } from "../../lib/reasoning";
import { useAppStore } from "../../store/useAppStore";
import { Select, Toggle } from "../controls";
import { WebSearchToggle, useWebSearchControlShown } from "../WebSearchToggle";
import { InfoTip } from "../controls/InfoTip";

/**
 * What the form's "details" fold holds beyond format, moderation and the image tool model (those are in the generation panel):
 * the reasoning effort, web search and how the prompt is handled. On the other screens these live in the model menu and the
 * composer's toolbar; the form keeps them in one place so the fold is the whole list of options most people never change.
 */
export function FormDetailExtras() {
  const { t } = useI18n();
  const provider = useAppStore((s) => s.provider);
  const imageModel = useAppStore((s) => s.imageModel);
  const webSearchShown = useWebSearchControlShown();
  const reasoningEffort = useAppStore((s) => s.reasoningEffort);
  const setReasoningEffort = useAppStore((s) => s.setReasoningEffort);
  const promptMode = useAppStore((s) => s.promptMode);
  const setPromptMode = useAppStore((s) => s.setPromptMode);
  const support = imageOptionSupport(provider, imageModel);
  const items = REASONING_EFFORT_OPTIONS.map((option) => ({ value: option.value, label: t(option.fullLabelKey) }));
  return (
    <>
      {support.has("reasoningEffort") ? (
        <div className="option-group">
          <div className="section-title">{t("form.field.reasoningEffort")}</div>
          <Select<ReasoningEffort> ariaLabel={t("form.field.reasoningEffort")} items={items} value={reasoningEffort} onChange={setReasoningEffort} />
        </div>
      ) : null}
      {webSearchShown ? (
        <div className="option-group">
          <div className="section-title">{t("form.field.webSearchEnabled")}</div>
          <WebSearchToggle />
        </div>
      ) : null}
      <div className="option-group">
        <div className="section-title">{t("form.field.promptMode")}</div>
        <Toggle checked={promptMode === "direct"} onChange={(on) => setPromptMode(on ? "direct" : "auto")} label={t("prompt.directMode")} /><InfoTip label={t("prompt.directMode")}>{t("prompt.directModeTitle")}</InfoTip>
      </div>
    </>
  );
}
