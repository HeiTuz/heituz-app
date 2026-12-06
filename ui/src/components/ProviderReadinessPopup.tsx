import { useI18n } from "../i18n";
import { IMAGE_MODEL_OPTIONS } from "../lib/imageModels";
import { useAppStore } from "../store/useAppStore";
import { openAccountSettings } from "../lib/settingsFocus";
import { useProviderAvailability } from "../hooks/useProviderAvailability";
import { useLaneCatalog } from "../hooks/useLaneCatalog";
import { deriveComfyDisplay, comfyDisplayMessageKey } from "../lib/comfyDisplay";
import { IS_DEV_UI } from "../lib/devMode";
import { creditLaneLabel, laneLabelOf } from "../lib/laneRows";
import { uiDialogsLaneLabels } from "../i18n/uiDialogs";
import { Button, Modal, StatusNote } from "./ui";
import "../styles/ui-dialogs.css";

export function ProviderReadinessPopup() {
  const { t } = useI18n();
  const open = useAppStore((s) => s.readinessPopupOpen);
  const close = useAppStore((s) => s.closeReadinessPopup);
  const openSettings = useAppStore((s) => s.openSettings);
  const provider = useAppStore((s) => s.provider);
  const imageModel = useAppStore((s) => s.imageModel);
  const reasoningEffort = useAppStore((s) => s.reasoningEffort);
  const webSearchEnabled = useAppStore((s) => s.webSearchEnabled);
  const comfyWorkflow = useAppStore((s) => s.comfyWorkflow);
  const comfyVideoWorkflow = useAppStore((s) => s.comfyVideoWorkflow);
  const availability = useProviderAvailability();
  const laneCatalog = useLaneCatalog();
  const isGrok = provider === "grok";
  const imageModelOption = IMAGE_MODEL_OPTIONS.find((option) => option.value === imageModel);

  if (!open) return null;
  const current = availability[provider];
  const comfyDisplay = deriveComfyDisplay(laneCatalog, { comfyWorkflow, comfyVideoWorkflow });
  const isComfy = provider === "comfy";
  const ready = isComfy ? comfyDisplay.selectedAvailable : current.ok;

  const goAccount = () => {
    close();
    // ComfyUI workflows are managed under the providers section; every other lane's account or key is under account.
    if (isComfy) openSettings("providers");
    else openAccountSettings("connections");
  };

  const heading = isComfy ? t(comfyDisplayMessageKey(comfyDisplay, laneCatalog)) : ready ? t("readiness.ready") : t("readiness.blocked");
  const detail = isComfy ? t("comfy.display.controlsHelp") : ready ? t("readiness.readyBody") : current.reason;

  return (
    <Modal open labelledBy="provider-readiness-title" size="lg" purpose="info" onClose={() => close()}>
      <div className="ui-dialog provider-readiness">
        <h2 id="provider-readiness-title" className="ui-dialog__title">{t("readiness.title")}</h2>
        <div className="ui-dialog__body">
          <StatusNote tone={ready ? "done" : "error"} title={heading}>{detail}</StatusNote>
          {!isComfy && current.hint ? <p className="ui-dialog__hint modal__hint">{current.hint}</p> : null}
          {isComfy ? (
            <dl className="provider-readiness__facts">
              <div><dt>{t("readiness.provider")}</dt><dd>{uiDialogsLaneLabels.comfy}</dd></div>
              <div><dt>{t("comfy.workflowsTitle")}</dt><dd>{comfyDisplay.selected?.label ?? t("comfy.display.chooseWorkflow")}</dd></div>
              {comfyDisplay.selected ? <>
                <div><dt>{t("comfy.colId")}</dt><dd>{comfyDisplay.selected.id}</dd></div>
                <div><dt>{t("comfy.colKind")}</dt><dd>{t(comfyDisplay.selected.kind === "video" ? "comfy.kindVideo" : "comfy.kindImage")}</dd></div>
              </> : null}
              {laneCatalog.observedAt !== null ? <div><dt>{t("comfy.colStatus")}</dt><dd>{t("comfy.display.lastChecked", { time: new Date(laneCatalog.observedAt).toLocaleTimeString() })}</dd></div> : null}
            </dl>
          ) : <dl className="provider-readiness__facts">
            <div>
              <dt>{t("readiness.provider")}</dt>
              <dd>{IS_DEV_UI ? creditLaneLabel(provider, t, true) ?? uiDialogsLaneLabels[provider] ?? "GPT API" : laneLabelOf(provider, t, false)}</dd>
            </div>
            <div>
              <dt>{t("readiness.model")}</dt>
              <dd>{imageModelOption ? t(imageModelOption.fullLabelKey) : imageModel}</dd>
            </div>
            {isGrok ? (
              <div>
                <dt>{t(IS_DEV_UI ? "readiness.grokApi" : "provider.grokCompatTitleProduct")}</dt>
                <dd>{t(IS_DEV_UI ? "readiness.grokApiBody" : "provider.grokCompatBodyProduct")}</dd>
              </div>
            ) : (
              <>
                <div>
                  <dt>{t("readiness.reasoning")}</dt>
                  <dd>{reasoningEffort}</dd>
                </div>
                <div>
                  <dt>{t("readiness.webSearch")}</dt>
                  <dd>{webSearchEnabled ? t("settings.webSearch.on") : t("settings.webSearch.off")}</dd>
                </div>
              </>
            )}
          </dl>}
        </div>
        <div className="ui-dialog__actions">
          <Button onClick={close} data-modal-initial-focus>{t("common.close")}</Button>
          {provider !== "kie" && <Button variant="primary" onClick={goAccount}>
            {t(isComfy ? "comfy.display.manage" : "readiness.openAccount")}
          </Button>}
        </div>
      </div>
    </Modal>
  );
}
