import { useEffect, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { selectCreateVisibleImage } from "../../store/createVisibleImage";
import { clearGenerateFocus, useGenerateFocusRequest, usePromptFocusRequest } from "../../store/promptFocus";
import { useI18n } from "../../i18n";
import { useIsMobile } from "../../hooks/useIsMobile";
import { InfoTip } from "../controls/InfoTip";
import { useDismissEndedRunOnFormChange } from "../form/useFormRoute";
import { CreateHeader, CREATE_TITLE_ID } from "./CreateHeader";
import { CreateInputs } from "./CreateInputs";
import { CreateOutput, type CreateView } from "./CreateOutput";
import { PromptBar, PromptSheet } from "./CreatePromptSheet";
import { useRevealOutput } from "./useRevealOutput";
import { useCreateStyleDetail } from "./useCreateStyleDetail";
import "../../styles/studio-home.css";
import "../../styles/ui-create.css";

/**
 * The create screen (flow brief B, S4): the result is the screen and the form is the column beside it (on the left, where the toasts of the bottom-right corner do not
 * cover its generate button); on a phone the result is the screen and the form
 * is the sheet its "edit the prompt" bar opens, so the two are never on screen together. Before a first result the form shows four things (model,
 * prompt, attach, generate) and folds the rest. Reuses the existing store and request paths; view changes never submit work.
 */
export function CreateWorkspace() {
  const { t } = useI18n();
  const phone = useIsMobile();
  const currentImage = useAppStore(selectCreateVisibleImage);
  const activeGenerations = useAppStore(s => s.activeGenerations);
  const multimodePreview = useAppStore(s => s.multimodePreviewFlightId);
  const generate = useAppStore(s => s.generate);
  const firstRun = useAppStore(s => s.history.length === 0);
  const hasGraph = useAppStore(s => s.graphNodes.length > 0);
  const [view, setView] = useState<CreateView>("results");
  const [sheetOpen, setSheetOpen] = useState(false);
  useDismissEndedRunOnFormChange();
  const hasResult = Boolean(currentImage || activeGenerations || multimodePreview);
  const { stageRef, revealWhenStarted } = useRevealOutput();
  const submit = () => {
    const stop = revealWhenStarted(() => { setView("results"); setSheetOpen(false); });
    void generate().finally(stop);
  };
  const style = useCreateStyleDetail(stageRef, () => setSheetOpen(true));
  // Whoever asks for the cursor in the prompt (a variation, a restored setting, a style) is asking for the form: on a phone that is the sheet.
  const promptWanted = usePromptFocusRequest(s => s.pending);
  // The same goes for the generate button (an offer to make a result again with another model ends there): a request that no button took leaves with the screen.
  const generateWanted = useGenerateFocusRequest(s => s.pending);
  useEffect(() => { if (phone && (promptWanted || generateWanted)) setSheetOpen(true); }, [phone, promptWanted, generateWanted]);
  useEffect(() => clearGenerateFocus, []);
  useEffect(() => { if (!phone) setSheetOpen(false); }, [phone]);

  return (
    <section className="create-workspace" aria-labelledby={CREATE_TITLE_ID}>
      <CreateHeader compact={phone} />
      {hasGraph && <p role="status" className="option-help">{t('createWorkspace.graphHintShort')} <InfoTip label={t('createWorkspace.graphHintShort')}>{t('createWorkspace.graphHint')}</InfoTip></p>}
      <div className="create-workspace__body">
        {phone ? null : <CreateInputs submit={submit} firstRun={firstRun} placement="column" />}
        <CreateOutput view={view} onView={setView} hasResult={hasResult} stageRef={stageRef} onOpenStyle={style.open} />
        {phone ? <PromptBar hasResult={hasResult} open={sheetOpen} onOpen={() => setSheetOpen(true)} /> : null}
      </div>
      {phone ? <PromptSheet hasResult={hasResult} open={sheetOpen} submit={submit} firstRun={firstRun} onClose={() => setSheetOpen(false)} /> : null}
      {style.dialog}
    </section>
  );
}
