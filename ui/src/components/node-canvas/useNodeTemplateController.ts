import { useCallback, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  createNodeTemplate,
  deleteNodeTemplate,
  exportNodeTemplate,
  importNodeTemplate,
  instantiateNodeTemplate,
  listNodeTemplates,
  NODE_TEMPLATE_FILE_MAX_BYTES,
  nodeTemplateFileName,
  renameNodeTemplate,
} from "../../lib/api-node-templates";
import { askName, askTemplateDetails } from "../../lib/confirmQueue";
import { pickTemplateThumbnail } from "../../lib/templateThumbnail";
import { renameTemplateDialog, saveTemplateDialog } from "../../lib/manageDialogModel";
import { reuseNodeTemplate } from "../../lib/reuseNodeTemplate";
import { laneTakesTemplate } from "../../lib/basicImageForm";
import { openBlankBasicImage } from "../../store/openCreateWorkflow";
import { useAppStore, type GraphEdge, type GraphNode } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import type { NodeTemplateSummary } from "./NodeTemplatePicker";
import type { FitViewOptions } from "@xyflow/react";
import { canvasFitViewCall } from "../../lib/canvasFitPadding";
import { quietOf, type FormBannerQuiet } from "../../lib/formBannerQuiet";

/** The create form's own workflow, listed first by the picker. The server does not list it: the app carries it. */
function useBuiltInTemplates(): NodeTemplateSummary[] {
  const { t } = useI18n();
  const provider = useAppStore((state) => state.provider);
  const lane = laneTakesTemplate(provider);
  return useMemo(() => [{
    id: "builtin:basic-image@1", name: t("nodeStudio.templates.basicImage.name"), description: t("nodeStudio.templates.basicImage.description"),
    source: "builtin", tags: [t("nodeStudio.templates.basicImage.tag")], nodeCount: 3, terminalCount: 1,
    // The card follows the form's model: a lane the template does not take stays on the classic path (openBlankBasicImage says no).
    ...(lane ? {} : { unavailable: t("workflowOpen.laneNotTaken") }),
    preview: [{ id: "text", x: 18, y: 50, label: t("nodeStudio.templates.basicImage.previewText") },
      { id: "mpw", x: 50, y: 50, label: t("nodeStudio.templates.basicImage.previewMpw") },
      { id: "image", x: 82, y: 50, label: t("nodeStudio.templates.basicImage.previewImage") }],
  }], [t, lane]);
}

type TemplateOptions = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  fitView(options: { maxZoom?: number; minZoom?: number; padding: FitViewOptions["padding"]; duration: number }): Promise<boolean>;
  restoreFocus(): void;
  showToast(message: string, error?: boolean): void;
  /** The canvas's status line (role="status"): the sighted counterpart of the toast for what just happened. */
  announce(message: string): void;
};

type TemplateSetters = {
  setTemplates: Dispatch<SetStateAction<NodeTemplateSummary[]>>;
  setTemplateError: Dispatch<SetStateAction<string | null>>;
  setImportError: Dispatch<SetStateAction<string | null>>;
};

export function useNodeTemplateState(options: TemplateOptions) {
  const { t } = useI18n();
  const [templateOpen, setTemplateOpen] = useState(false);
  const [templateLoading, setTemplateLoading] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [templates, setTemplates] = useState<NodeTemplateSummary[]>([]);
  // The session a template was just opened into: its setup checklist shows there until closed, and not in any other session.
  const [setupSessionId, setSetupSessionId] = useState<string | null>(null);
  const markOpened = useCallback(() => setSetupSessionId(useAppStore.getState().activeSessionId), []);
  // The canvas the built-in card last opened: its "same as the form" banner stays quiet until the user edits it.
  const [bannerQuiet, setBannerQuiet] = useState<FormBannerQuiet | null>(null);
  const endBannerQuiet = useCallback(() => setBannerQuiet(null), []);
  // One open at a time: a card's Enter or double click and the footer button reach the same copy, and a second one while the
  // first is still creating its session would make another.
  const opening = useRef(false);
  const openTemplates = useCallback(async () => {
    setTemplateOpen(true); setTemplateLoading(true); setTemplateError(null); setImportError(null);
    try { setTemplates(await listNodeTemplates()); }
    catch { setTemplateError(t("nodeStudio.templates.loadError")); }
    finally { setTemplateLoading(false); }
  }, [t]);
  const builtIn = useBuiltInTemplates();
  const listed = useMemo(() => [...builtIn, ...templates], [builtIn, templates]);
  const copyTemplate = useCallback(async (template: NodeTemplateSummary) => {
    if (template.source === "builtin") {
      // A session of its own, so nothing the user has on the canvas is replaced and no confirmation is needed.
      setTemplateLoading(true); setTemplateError(null);
      try {
        if (!await openBlankBasicImage()) { setTemplateError(t("nodeStudio.templates.copyError")); return; }
        // Which template the fresh session came from is only visible here, so the status line says it.
        options.announce(t("nodeStudio.templates.openedNew", { name: template.name }));
        const opened = useAppStore.getState();
        setBannerQuiet(quietOf(opened.activeSessionId, { nodes: opened.graphNodes, edges: opened.graphEdges }));
        setTemplateOpen(false); markOpened(); options.restoreFocus();
        requestAnimationFrame(() => void options.fitView(canvasFitViewCall()));
      } finally { setTemplateLoading(false); }
      return;
    }
    setTemplateLoading(true); setTemplateError(null);
    // A session of its own, as the built-in card does (openBasicImageInNewSession), so nothing on the canvas is replaced and no
    // confirmation is needed: the current graph is saved first, and a session that could not be filled is removed again.
    let created: string | null = null, previous: string | null = null;
    try {
      const graph = await instantiateNodeTemplate(template.id);
      const state = useAppStore.getState();
      if (state.activeGenerations || state.sessionLoading) { setTemplateError(t("nodeStudio.templates.copyError")); return; }
      previous = state.activeSessionId;
      await state.flushGraphSave("switch-session");
      await state.createAndSwitchSession(template.name);
      const opened = useAppStore.getState().activeSessionId;
      if (!opened || opened === previous) { setTemplateError(t("nodeStudio.templates.copyError")); return; }
      created = opened;
      if (!await reuseNodeTemplate(graph)) { await leaveCreated(created, previous); setTemplateError(t("nodeStudio.templates.invalidGraph")); return; }
      options.announce(t("nodeStudio.templates.openedNew", { name: template.name }));
      setTemplateOpen(false); markOpened(); options.restoreFocus();
      requestAnimationFrame(() => void options.fitView(canvasFitViewCall()));
    } catch {
      if (created) await leaveCreated(created, previous).catch(() => {});
      setTemplateError(t("nodeStudio.templates.copyError"));
    }
    finally { setTemplateLoading(false); }
  }, [markOpened, options, t]);
  const copyTemplateOnce = useCallback(async (template: NodeTemplateSummary) => {
    if (opening.current) return;
    opening.current = true;
    try { await copyTemplate(template); } finally { opening.current = false; }
  }, [copyTemplate]);
  return { templateOpen, templateLoading, templateError, importError, templates: listed, setTemplateOpen,
    openTemplates, copyTemplate: copyTemplateOnce, setupSessionId, bannerQuiet, endBannerQuiet,
    closeSetup: () => setSetupSessionId(null), setters: { setTemplates, setTemplateError, setImportError } };
}

/** The session made for a template that could not be filled is removed, and the one the user was in is shown again. */
async function leaveCreated(created: string, previous: string | null): Promise<void> {
  await useAppStore.getState().deleteSessionById(created);
  if (previous && useAppStore.getState().activeSessionId !== previous) await useAppStore.getState().switchSession(previous);
}

function downloadJson(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoking in the same task can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One literal t() call per code so the dictionary contract sees every key. */
function importErrorMessage(t: (key: string) => string, code: string | undefined): string {
  switch (code) {
    case "TEMPLATE_FILE_KIND":
    case "TEMPLATE_FILE_INVALID": return t("nodeStudio.templates.importNotTemplate");
    case "TEMPLATE_FILE_VERSION": return t("nodeStudio.templates.importNewerVersion");
    case "TEMPLATE_FILE_TOO_LARGE": return t("nodeStudio.templates.importTooLarge");
    case "INVALID_TEMPLATE_GRAPH": return t("nodeStudio.templates.importInvalidGraph");
    case "INVALID_TEMPLATE_NAME": return t("nodeStudio.templates.importBadName");
    default: return t("nodeStudio.templates.importError");
  }
}

export function useNodeTemplateMutations(options: TemplateOptions, setters: TemplateSetters) {
  const { t } = useI18n();
  // A second click while the first save is still open (dialog on screen or request going) must not ask twice or double-create.
  const saveInFlight = useRef(false);
  const saveTemplate = useCallback(async () => {
    if (saveInFlight.current) return;
    // Snapshot at click time: the graph must not shift under the dialog while the user types the name.
    const nodes = options.nodes;
    const edges = options.edges;
    if (nodes.length === 0) return;
    saveInFlight.current = true;
    try {
      const details = await askTemplateDetails(saveTemplateDialog());
      if (!details) return;
      const thumbnail = pickTemplateThumbnail(nodes);
      const template = await createNodeTemplate({
        name: details.name,
        description: details.description,
        graph: { nodes, edges },
        ...(thumbnail ? { thumbnail } : {}),
      });
      setters.setTemplates((current) => [...current.filter((item) => item.id !== template.id), template]);
      options.showToast(t("nodeStudio.templates.saved"));
    } catch { options.showToast(t("nodeStudio.templates.saveError"), true); }
    finally { saveInFlight.current = false; }
  }, [options, setters, t]);
  const renameTemplate = useCallback(async (template: NodeTemplateSummary) => {
    const name = await askName(renameTemplateDialog(template.name));
    if (!name) return;
    try {
      const updated = await renameNodeTemplate(template.id, name);
      setters.setTemplates((current) => current.map((item) => item.id === updated.id ? updated : item));
    } catch { setters.setTemplateError(t("nodeStudio.templates.renameError")); }
  }, [setters, t]);
  const removeTemplate = useCallback(async (template: NodeTemplateSummary) => {
    try { await deleteNodeTemplate(template.id); setters.setTemplates((current) => current.filter((item) => item.id !== template.id)); }
    catch { setters.setTemplateError(t("nodeStudio.templates.deleteError")); }
  }, [setters, t]);
  const exportTemplate = useCallback(async (template: NodeTemplateSummary) => {
    try {
      const file = await exportNodeTemplate(template.id);
      downloadJson(nodeTemplateFileName(template.name), JSON.stringify(file, null, 2));
      options.showToast(t("nodeStudio.templates.exported", { name: template.name }));
    } catch { options.showToast(t("nodeStudio.templates.exportError"), true); }
  }, [options, t]);
  const importTemplate = useCallback(async (file: File) => {
    if (file.size > NODE_TEMPLATE_FILE_MAX_BYTES) { setters.setImportError(t("nodeStudio.templates.importTooLarge")); return; }
    try {
      const template = await importNodeTemplate(await file.text());
      setters.setTemplates((current) => [template, ...current.filter((item) => item.id !== template.id)]);
      setters.setImportError(null);
      options.showToast(t("nodeStudio.templates.imported", { name: template.name }));
    } catch (error) {
      setters.setImportError(importErrorMessage(t, (error as { code?: string } | null)?.code));
    }
  }, [options, setters, t]);
  return { saveTemplate, renameTemplate, removeTemplate, exportTemplate, importTemplate };
}
