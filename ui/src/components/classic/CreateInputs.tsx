import { lazy, Suspense, useState, type ReactNode } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { createText } from "../../i18n/uiCreate";
import { IS_DEV_UI } from "../../lib/devMode";
import { GenProviderModelSelect } from "../GenProviderModelSelect";
import { MpwToggle } from "../composer/MpwToggle";
import { ComposerMoreTools } from "../composer/ComposerMoreTools";
import { ReferenceBasisChips } from "../composer/ReferenceBasisChips";
import { SelectedModelFacts } from "../form/CapabilityFacts";
import { ClassicRouteBadge, FormSection, FormTemplateHeader, StepsPreview } from "../form/FormSections";
import { useClassicReasons, useSameRequestInFlight } from "../form/useFormRoute";
import { GenerationControlsPanel } from "../GenerationControlsPanel";
import { PromptComposer } from "../PromptComposer";
import { GenerateButton } from "../GenerateButton";
import { ClassicHoldNotice } from "../ClassicHoldNotice";
import { InFlightList } from "../InFlightList";
import { Button, Collapsible } from "../ui";

const PromptLibrary = lazy(() => import("../PromptLibraryPanel").then(m => ({ default: m.PromptLibraryPanel })));
const PromptBuilder = lazy(() => import("../prompt-builder/PromptBuilderPanel").then(m => ({ default: m.PromptBuilderPanel })));
const CLASSIC_BADGE_ID = "create-classic-badge";

function PromptTools({ kind }: { kind: "library" | "builder" }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <details className="create-workspace__tools" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t(kind === "library" ? "promptLibrary.title" : "createWorkspace.promptTools")}</summary>
    {open && <Suspense fallback={t("common.loading")}>
      {kind === "library" ? <PromptLibrary variant="embedded" forceOpen /> : <PromptBuilder variant="sidebar" />}
    </Suspense>}
  </details>;
}

/** Looking at the readiness of the provider, the account, the model and web search: the "?" beside the generate button once there is a first result. */
function ReadinessAction() {
  const { locale } = useI18n();
  const open = useAppStore(s => s.openReadinessPopup);
  return <Button variant="secondary" size="sm" className="create-workspace__readiness" onClick={open}>{createText(locale, "readinessAction")}</Button>;
}

/**
 * Everything the form has besides the model, the prompt, the attach button and the generate button. Before a first result it is one fold ("More",
 * closed): a person who has made nothing yet sees four things to use. From the first result on it is laid out as it always was, in its own cards.
 */
function MoreSections({ firstRun }: { firstRun: boolean }) {
  const { t, locale } = useI18n();
  const video = useAppStore(s => s.videoModelSelected);
  const rest: ReactNode = <>
    {video ? null : <FormSection id="form-mpw"><MpwToggle /></FormSection>}
    <FormSection id="form-options" title={t("form.section.options")}><GenerationControlsPanel providerStatus={false} foldDetails /></FormSection>
    <StepsPreview />
    <PromptTools kind="library" /><PromptTools kind="builder" />
  </>;
  if (!firstRun) return rest;
  return (
    <Collapsible className="create-workspace__more" defaultIsOpen={false} trigger={createText(locale, "moreSummary")}>
      <SelectedModelFacts />
      <ComposerMoreTools />
      {rest}
      <ReadinessAction />
    </Collapsible>
  );
}

interface CreateInputsProps {
  readonly submit: () => void;
  /** No result has ever been made: only the model, the prompt, the attach button and the generate button show; the rest is folded. */
  readonly firstRun: boolean;
  /** `column`: the side column of a desktop screen, with the pending-check notice and the running list under the generate button. `sheet`: the phone's "edit the prompt" sheet; those two sit on the screen then. */
  readonly placement: "column" | "sheet";
}

/**
 * The form: the values of one template (model, prompt, then what is folded or laid out below), then the footer that stays in view (the cost, the
 * generate button, which is the account step while none is connected). The footer is outside the scrolling part, so the button never leaves the screen
 * on a short window. On a phone the same form is the "edit the prompt" sheet's content.
 */
export function CreateInputs({ submit, firstRun, placement }: CreateInputsProps) {
  const withStatus = placement === "column";
  const { t } = useI18n();
  const sameInFlight = useSameRequestInFlight();
  const classic = useClassicReasons().length > 0;
  return <aside id="create-inputs" className={`create-workspace__inputs ${placement === "column" ? "create-workspace__inputs--column" : "create-workspace__inputs--sheet"}`} aria-label={t("createWorkspace.inputs")}>
    <div className="create-workspace__fields" id="create-inputs-fields">
      <ReferenceBasisChips />
      {IS_DEV_UI ? <FormTemplateHeader /> : null}
      <FormSection id="form-model" title={t("form.section.model")}>
        <div className="create-workspace__model"><GenProviderModelSelect effortInMenu={false} showChips={false} formConnectHint />{firstRun ? null : <SelectedModelFacts />}</div>
      </FormSection>
      <FormSection id="form-prompt" title={t("form.section.prompt")}><PromptComposer onGenerate={submit} inForm firstRun={firstRun} /></FormSection>
      <MoreSections firstRun={firstRun} />
    </div>
    <div className="create-workspace__submit">
      {withStatus ? <ClassicHoldNotice withBar /> : null}
      {IS_DEV_UI && classic ? <ClassicRouteBadge id={CLASSIC_BADGE_ID} /> : null}
      <GenerateButton onGenerate={submit} blocked={sameInFlight} showHolds={false} minimal={firstRun} />
      {withStatus ? <InFlightList /> : null}
    </div>
  </aside>;
}
