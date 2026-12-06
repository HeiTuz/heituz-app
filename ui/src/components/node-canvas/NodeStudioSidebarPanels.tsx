import { useI18n } from "../../i18n";
import { workflowText } from "../../i18n/uiWorkflow";
import { Button } from "../ui";
import { useAppStore } from "../../store/useAppStore";
import { HistoryStrip } from "../HistoryStrip";
import { InFlightList } from "../InFlightList";
import { SessionPicker } from "../SessionPicker";
import { SidebarChrome } from "../SidebarChrome";
import type { NodeCommandDescriptor } from "./NodeCommandPalette";
import { NodeLibraryPanel } from "./NodeLibraryPanel";
import type { useNodeStudioController } from "./useNodeStudioController";

type StudioController = ReturnType<typeof useNodeStudioController>;

export interface NodePanelProps {
  disabled: boolean;
  commands: readonly NodeCommandDescriptor[];
  onAddCommand(type: string): boolean;
}

export function NodePanel({ disabled, commands, onAddCommand }: NodePanelProps) {
  const { t } = useI18n();
  return <>
    <section className="node-studio-sidebar__quick" aria-labelledby="node-studio-quick-add">
      <h3 id="node-studio-quick-add" className="node-studio-sidebar__heading">{t("nodeStudio.sidebar.node.quickAdd")}</h3>
      <div className="node-studio-sidebar__quick-row">
        <Button variant="secondary" disabled={disabled} onClick={() => onAddCommand("text-input")}>{t("workflow.addText")}</Button>
        <Button variant="secondary" disabled={disabled} onClick={() => onAddCommand("image-generate")}>{t("nodeStudio.toolbar.addImage")}</Button>
        <Button variant="secondary" disabled={disabled} onClick={() => onAddCommand("image-save")}>{t("node.saveImages")}</Button>
      </div>
    </section>
    <NodeLibraryPanel commands={commands} onAddCommand={onAddCommand} disabled={disabled} />
  </>;
}

export function ModelPanel() {
  return <SidebarChrome />;
}

/** Opening a workflow and saving one are one place: the templates, the last workflow and the workflows of this session, and the way to keep this one as a template. */
export function WorkflowPanel({ studio, graphEmpty, disabled }: { studio: StudioController; graphEmpty: boolean; disabled: boolean }) {
  const { t, locale } = useI18n();
  return <>
    <section className="node-studio-sidebar__group" aria-labelledby="node-studio-workflow-open">
      <h3 id="node-studio-workflow-open" className="node-studio-sidebar__heading">{workflowText(locale, "workflowGroupOpen")}</h3>
      <Button variant="secondary" disabled={disabled} onClick={studio.openTemplates}>{t("nodeStudio.empty.templateTitle")}</Button>
      <Button variant="secondary" disabled={disabled || !studio.hasRecentGraph} title={studio.hasRecentGraph ? undefined : t("nodeStudio.empty.recentUnavailable")} onClick={() => void studio.resumeRecent()}>{t("nodeStudio.empty.recentAction")}</Button>
    </section>
    <SessionPicker />
    <section className="node-studio-sidebar__group" aria-labelledby="node-studio-workflow-save">
      <h3 id="node-studio-workflow-save" className="node-studio-sidebar__heading">{workflowText(locale, "workflowGroupSave")}</h3>
      <Button variant="secondary" disabled={disabled || graphEmpty} onClick={studio.saveTemplate}>{workflowText(locale, "workflowSaveAsTemplate")}</Button>
    </section>
  </>;
}

export function JobsPanel() {
  const { t } = useI18n();
  const referenceImages = useAppStore((state) => state.referenceImages);
  const clearReferences = useAppStore((state) => state.clearReferences);
  const jobCount = useAppStore((state) => state.inFlight.length);
  return <>
    {referenceImages.length > 0 ? <div className="node-mode-ref-warning" role="status">
      <strong>{t("node.classicRefsParkedTitle")}</strong>
      <span>{t("node.classicRefsParkedBody")}</span>
      <button type="button" onClick={clearReferences}>{t("node.clearParkedRefs")}</button>
    </div> : null}
    {jobCount === 0 ? <p className="node-command-palette__empty">{t("nodeStudio.sidebar.jobs.empty")}</p> : <InFlightList />}
    <section aria-labelledby="node-studio-recent-jobs">
      <h3 id="node-studio-recent-jobs" className="node-studio-sidebar__heading">{t("nodeStudio.sidebar.jobs.recent")}</h3>
      <div className="node-studio-sidebar__history"><HistoryStrip /></div>
    </section>
  </>;
}

export function HelpPanel() {
  const { t } = useI18n();
  const shortcuts: ReadonlyArray<{ keys: string; label: string }> = [
    { keys: "/", label: t("nodeStudio.sidebar.help.keyPalette") },
    { keys: "⌘/Ctrl + Z", label: t("nodeStudio.sidebar.help.keyUndo") },
    { keys: "⌘/Ctrl + Shift + Z", label: t("nodeStudio.sidebar.help.keyRedo") },
    { keys: "Delete", label: t("nodeStudio.sidebar.help.keyDelete") },
    { keys: "Esc", label: t("nodeStudio.sidebar.help.keyClose") },
  ];
  return <>
    <p className="node-studio-sidebar__intro">{t("nodeStudio.sidebar.help.intro")}</p>
    <ul className="node-studio-sidebar__tips">
      <li>{t("nodeStudio.sidebar.help.tipAdd")}</li>
      <li>{t("nodeStudio.sidebar.help.tipRun")}</li>
      <li>{t("nodeStudio.sidebar.help.tipSettings")}</li>
    </ul>
    <h3 className="node-studio-sidebar__heading">{t("nodeStudio.sidebar.help.shortcuts")}</h3>
    <dl className="node-studio-sidebar__keys">
      {shortcuts.map((row) => <div key={row.keys}><dt><kbd>{row.keys}</kbd></dt><dd>{row.label}</dd></div>)}
    </dl>
  </>;
}
