import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { useI18n } from "../../i18n";
import { useModalFocus } from "../../hooks/useModalFocus";
import type { useNodeStudioController } from "./useNodeStudioController";
import { useNodeSidebarLayout } from "./useNodeSidebarLayout";
import { NodeInspector } from "./NodeInspector";
import { HelpPanel, JobsPanel, ModelPanel, NodePanel, WorkflowPanel } from "./NodeStudioSidebarPanels";
import { PhosphorIcon } from "../icons/PhosphorIcon";

type StudioController = ReturnType<typeof useNodeStudioController>;

export type SidebarTabId = "node" | "model" | "workflow" | "jobs" | "help" | "properties";

const PANEL_ID = "node-studio-sidebar-panel";

/** None of these is an icon the rail already uses (library, workflow, edit): the sidebar and the rail are two lists on one screen. */
const ICON_NAMES: Record<SidebarTabId, "list-bullets" | "cube" | "cpu" | "bookmark-simple" | "clock-counter-clockwise" | "question"> = {
  properties: "list-bullets",
  node: "cube",
  model: "cpu",
  workflow: "bookmark-simple",
  jobs: "clock-counter-clockwise",
  help: "question",
};

export interface SidebarTabProps {
  icon: SidebarTabId;
  label: string;
  /** Set for a tab that opens the panel; left out for a button that opens a dialog. */
  active?: boolean;
  disabled?: boolean;
  onClick(): void;
}

export function SidebarTab({ icon, label, active, disabled = false, onClick }: SidebarTabProps) {
  const opensPanel = active !== undefined;
  // The label is drawn under the icon: a column of bare icons has to be learned, a column of words does not.
  return <button type="button" className={`node-studio-sidebar__tab${active ? " is-active" : ""}`} aria-label={label} disabled={disabled}
    aria-expanded={opensPanel ? active : undefined} aria-controls={opensPanel && active ? PANEL_ID : undefined} aria-haspopup={opensPanel ? undefined : "dialog"} onClick={onClick}>
    <PhosphorIcon name={ICON_NAMES[icon]} size={18} />
    <span className="node-studio-sidebar__tab-label" aria-hidden="true">{label}</span>
  </button>;
}

export interface NodeStudioSidebarProps {
  studio: StudioController;
  graphEmpty: boolean;
  disabled: boolean;
  /** Adds one node of this kind; false when it could not be added. */
  onAddCommand(type: string): boolean;
}

export function NodeStudioSidebar({ studio, graphEmpty, disabled, onAddCommand }: NodeStudioSidebarProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState<SidebarTabId | null>(null);
  const isMobile = useNodeSidebarLayout(setOpen);
  const asideRef = useModalFocus<HTMLElement>(isMobile && Boolean(open), () => setOpen(null), { autoFocus: false });
  const panelRef = useRef<HTMLElement>(null);
  // Opening a tab hands focus to its panel so the keyboard lands in the content it just revealed.
  useEffect(() => { if (open) panelRef.current?.focus({ preventScroll: true }); }, [open]);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || !open || event.defaultPrevented) return;
    // Handled here so the studio's own Escape (palette, templates, branch) does not also run.
    event.preventDefault(); event.stopPropagation();
    asideRef.current?.querySelector<HTMLButtonElement>('.node-studio-sidebar__tab[aria-expanded="true"]')?.focus();
    setOpen(null);
  };
  // On a phone the sheet covers the canvas: a node that was just added is looked for behind it, so the sheet closes once the node is in.
  const addAndClose = (type: string): boolean => {
    const added = onAddCommand(type);
    if (added && isMobile) setOpen(null);
    return added;
  };
  // The sidebar sits inside the canvas; keep drags over it from reaching the canvas drop target.
  const keepDragLocal = (event: DragEvent<HTMLElement>) => event.stopPropagation();
  const labels: Record<SidebarTabId, string> = {
    node: t("nodeStudio.sidebar.tabs.node"), model: t("nodeStudio.sidebar.tabs.model"), workflow: t("nodeStudio.sidebar.tabs.workflow"),
    jobs: t("nodeStudio.sidebar.tabs.jobs"), help: t("nodeStudio.sidebar.tabs.help"), properties: t("nodeStudio.sidebar.tabs.properties"),
  };
  const tab = (id: SidebarTabId) => <SidebarTab icon={id} label={labels[id]} active={open === id} onClick={() => setOpen((current) => (current === id ? null : id))} />;
  return <aside ref={asideRef} className="node-studio-sidebar" role={isMobile && open ? "dialog" : undefined} aria-modal={isMobile && open ? true : undefined} aria-label={isMobile && open ? labels[open] : undefined} data-open={open ?? undefined} onKeyDown={onKeyDown} onDragOver={keepDragLocal} onDrop={keepDragLocal}>
    {isMobile && open ? <button className="node-studio-sidebar__backdrop" type="button" tabIndex={-1} aria-hidden="true" aria-label={t("common.close")} onClick={() => setOpen(null)} /> : null}
    <nav className="node-studio-sidebar__tabs" aria-label={t("nodeStudio.sidebar.ariaLabel")}>
      <div className="node-studio-sidebar__tabs-group">
        {tab("node")}{tab("model")}{tab("workflow")}{tab("jobs")}{isMobile ? tab("properties") : null}
      </div>
      <div className="node-studio-sidebar__tabs-group">{tab("help")}</div>
    </nav>
    {open ? <section ref={panelRef} id={PANEL_ID} className="node-studio-sidebar__panel" tabIndex={-1} aria-labelledby="node-studio-sidebar-title">
      <h2 id="node-studio-sidebar-title" className="node-studio-sidebar__title">{labels[open]}</h2>
      {open === "node" ? <NodePanel disabled={disabled} commands={studio.commands} onAddCommand={addAndClose} /> : null}
      {open === "model" ? <ModelPanel /> : null}
      {open === "workflow" ? <WorkflowPanel studio={studio} graphEmpty={graphEmpty} disabled={disabled} /> : null}
      {open === "jobs" ? <JobsPanel /> : null}
      {open === "help" ? <HelpPanel /> : null}
      {open === "properties" && isMobile ? <NodeInspector /> : null}
    </section> : null}
  </aside>;
}
