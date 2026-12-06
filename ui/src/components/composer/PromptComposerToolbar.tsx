import { useState } from "react";
import { continueFromItem } from "../../lib/continueFromItem";
import { confirmReplaceDraft } from "../../lib/resultReference";
import { DEFAULT_IMAGE_MODEL } from "../../lib/imageModels";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { selectCreateVisibleImage } from "../../store/createVisibleImage";
import { SavePromptPopover } from "../SavePromptPopover";
import { WebSearchToggle } from "../WebSearchToggle";
import { MpwToggle } from "./MpwToggle";
import { useMpwStore } from "../../store/mpwStore";
import { isMpwFinal } from "../../lib/mpwPreferences";
import { PhosphorIcon } from "../icons/PhosphorIcon";

type PromptComposerToolbarProps = {
  canAddMore: boolean;
  onAttach: () => void;
  /** In the create form the MPW switch, web search and prompt handling have a place of their own, so the toolbar does not repeat them. */
  inForm?: boolean;
  /**
   * The create form's first run shows the attach button alone under the prompt (`attach`) and keeps the other tools in its folded "more" part (`rest`).
   * The toolbar is one wrapping group everywhere else (`all`).
   */
  part?: "all" | "attach" | "rest";
};

export function PromptComposerToolbar({ canAddMore, onAttach, inForm = false, part = "all" }: PromptComposerToolbarProps) {
  const { t } = useI18n();
  const prompt = useAppStore((s) => s.prompt);
  const currentImage = useAppStore(selectCreateVisibleImage);
  const videoModelSelected = useAppStore((s) => s.videoModelSelected);
  const selectVideoModel = useAppStore((s) => s.selectVideoModel);
  const setImageModel = useAppStore((s) => s.setImageModel);
  const promptMode = useAppStore((s) => s.promptMode);
  const setPromptMode = useAppStore((s) => s.setPromptMode);
  const storyboardActive = useAppStore((s) => s.storyboardActive);
  const toggleStoryboard = useAppStore((s) => s.toggleStoryboard);
  const [saveOpen, setSaveOpen] = useState(false);
  const isDirectMode = promptMode === "direct";
  const mpwEnabled = useMpwStore((s) => s.enabled);
  const canSavePrompt = !mpwEnabled || isMpwFinal(prompt);
  // Starting from the current result replaces the prompt and the images: asked first when there is a draft to lose.
  const continueFromCurrent = async () => {
    if (!currentImage || !await confirmReplaceDraft(currentImage)) return;
    await continueFromItem(currentImage).catch(() => useAppStore.getState().showToast(t("toast.forkFailed"), true));
  };

  const attach = (
    <button
      type="button"
      className="composer__tool"
      onClick={onAttach}
      disabled={!canAddMore}
      title={t("prompt.attachTitle")}
      aria-label={t("prompt.attachTitle")}
    >
      <PhosphorIcon name="paperclip" size={14} />
      {t("prompt.attach")}
    </button>
  );
  if (part === "attach") return <div className="composer__toolbar">{attach}</div>;

  return (
    <>
      <div className="composer__toolbar">
        {part === "rest" ? null : attach}
        <button
          type="button"
          className="composer__tool"
          onClick={() => void continueFromCurrent()}
          disabled={!currentImage || !canAddMore}
          title={t("prompt.continueTitle")}
        >
          {t("prompt.continue")}
        </button>
        <button
          type="button"
          className={`composer__tool${videoModelSelected ? " composer__tool--on" : ""}`}
          onClick={() => {
            if (videoModelSelected) {
              setImageModel(DEFAULT_IMAGE_MODEL);
            } else {
              selectVideoModel("grok-imagine-video-1.5");
            }
          }}
          title={t("prompt.videoToggleTitle")}
          aria-label={t("prompt.videoToggleTitle")}
          aria-pressed={!!videoModelSelected}
        >
          <PhosphorIcon name="video-camera" size={14} />
          {t("prompt.video")}
        </button>
        {inForm ? null : (
          <>
            <button
              type="button"
              className={`composer__tool${isDirectMode ? " composer__tool--on" : ""}`}
              onClick={() => setPromptMode(isDirectMode ? "auto" : "direct")}
              title={t("prompt.directModeTitle")}
              aria-label={t("prompt.directModeTitle")}
              aria-pressed={isDirectMode}
            >
              <span aria-hidden="true" style={{ fontWeight: 700, fontSize: 'var(--fs-caption)' }}>1:1</span>
            </button>
            <WebSearchToggle variant="compact" />
          </>
        )}
        <div className="composer__tool-wrap">
          <button
            type="button"
            className="composer__tool composer__tool--full"
            onClick={() => setSaveOpen((v) => !v)}
            disabled={!prompt.trim() || !canSavePrompt}
            title={t("promptLibrary.saveTitle")}
            aria-label={t("promptLibrary.saveTitle")}
          >
            {t("prompt.savePrompt")}
          </button>
          {saveOpen && canSavePrompt && (
            <SavePromptPopover
              text={prompt}
              mode={promptMode}
              onClose={() => setSaveOpen(false)}
            />
          )}
        </div>
        <button
          type="button"
          className={`composer__tool composer__tool--storyboard${storyboardActive ? " composer__tool--on" : ""}`}
          onClick={toggleStoryboard}
          title={t("prompt.storyboardTitle")}
          aria-pressed={storyboardActive}
        >
          {t("prompt.storyboard")}
        </button>
      </div>
      {!videoModelSelected && !inForm ? <MpwToggle /> : null}
    </>
  );
}
