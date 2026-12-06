import { ImageModelSelect } from "../ImageModelSelect";
import { ReasoningEffortSelect } from "../ReasoningEffortSelect";
import { WebSearchToggle } from "../WebSearchToggle";
import { GrokPlannerSelect } from "./GrokPlannerSelect";
import { ComfyWorkflowManager } from "./ComfyWorkflowManager";
import { MpwSettings } from "./MpwSettings";
import { PromptBuilderSettings } from "./PromptBuilderSettings";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { IS_DEV_UI } from "../../lib/devMode";
import { Button, InfoTip } from "../ui";

/** The rows of the "providers" section (the tab "생성 기본값"): the work defaults first, then the model and prompt-polish settings. */
export function SettingsProvidersRows({ onOpenWorkSettings }: { onOpenWorkSettings: () => void }) {
  const { t } = useI18n();
  const openReadinessPopup = useAppStore((s) => s.openReadinessPopup);
  const provider = useAppStore((s) => s.provider);

  return (
    <>
      <article className="settings-row">
        <div className="settings-row__copy">
          <h4>{t("workSettings.title")}</h4>
          <p>{t("settings.workDefaults.body")}</p>
        </div>
        <div className="settings-row__control">
          <Button variant="secondary" size="md" className="settings-btn" data-ui-inline onClick={onOpenWorkSettings}>
            {t("workSettings.open")}
          </Button>
        </div>
      </article>
      <article className="settings-row">
        <div className="settings-row__copy">
          <h4>{t("settings.imageModel.title")}</h4>
          <p>{t(IS_DEV_UI ? "settings.imageModel.body" : "settings.imageModel.bodyProduct")}</p>
          {IS_DEV_UI ? (
            <InfoTip label={t("settings.imageModel.title")}>
              {t("settings.imageModel.unsupportedHelp")}
            </InfoTip>
          ) : null}
        </div>
        <div className="settings-row__control">
          <ImageModelSelect variant="settings" />
        </div>
      </article>
      <MpwSettings />
      {provider === "grok" ? (
        <>
          <article className="settings-row">
            <div className="settings-row__copy">
              <h4>{t("settings.grokCompatibility.title")} <InfoTip label={t("settings.grokCompatibility.title")}>{t("settings.grokCompatibility.body")}</InfoTip></h4>
            </div>
          </article>
          <GrokPlannerSelect />
        </>
      ) : provider === "agy" || provider === "gemini-api" ? (
        <article className="settings-row">
          <div className="settings-row__copy">
            <h4>{provider === "gemini-api" ? t("provider.geminiApiCompatTitle") : t("provider.agyCompatTitle")}</h4>
            <InfoTip label={provider === "gemini-api" ? t("provider.geminiApiCompatTitle") : t("provider.agyCompatTitle")}>{provider === "gemini-api" ? t("provider.geminiApiCompatBodyLong") : t("provider.agyCompatBodyLong")}</InfoTip>
          </div>
        </article>
      ) : (
        <>
          <article className="settings-row">
            <div className="settings-row__copy">
              <h4>{t("settings.reasoning.title")} <InfoTip label={t("settings.reasoning.title")}>{t("settings.reasoning.body")}</InfoTip></h4>
            </div>
            <div className="settings-row__control">
              <ReasoningEffortSelect />
            </div>
          </article>
          <article className="settings-row">
            <div className="settings-row__copy">
              <h4>{t("settings.webSearch.title")} <InfoTip label={t("settings.webSearch.title")}>{t("settings.webSearch.body")}</InfoTip></h4>
            </div>
            <div className="settings-row__control">
              <WebSearchToggle />
            </div>
          </article>
        </>
      )}
      <PromptBuilderSettings />
      {IS_DEV_UI ? <ComfyWorkflowManager /> : null}
      <article className="settings-row">
        <div className="settings-row__copy">
          <h4>{t("readiness.settingsTitle")} <InfoTip label={t("readiness.settingsTitle")}>{t("readiness.settingsBody")}</InfoTip></h4>
        </div>
        <div className="settings-row__control">
          <Button variant="secondary" size="md" className="settings-btn" data-ui-inline onClick={openReadinessPopup}>
            {t("readiness.open")}
          </Button>
        </div>
      </article>
    </>
  );
}
