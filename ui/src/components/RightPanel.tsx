import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { loadRightPanelOpen } from "../store/storePersistence";
import { useI18n } from "../i18n";
import { GenerationControlsPanel } from "./GenerationControlsPanel";
import { NodeInspector } from "./node-canvas/NodeInspector";
import { RenderBoundary } from "./RenderBoundary";
import { isPromptBuilderEnabled } from "../lib/workspaceProfile";
import { useModalFocus } from "../hooks/useModalFocus";
import { useInsertTarget, type PromptInsertTarget } from "../lib/promptInsertTarget";
import { uiFirstRunNodeNoPrompt, uiFirstRunPickNode } from "../i18n/uiFirstRun";

const LazyPromptLibraryPanel = lazy(() =>
  import("./PromptLibraryPanel").then((module) => ({ default: module.PromptLibraryPanel })),
);

const LazyPromptBuilderPanel = lazy(() =>
  import("./prompt-builder/PromptBuilderPanel").then((module) => ({
    default: module.PromptBuilderPanel,
  })),
);

const LazyGenerationRequestLogPanel = lazy(() =>
  import("./GenerationRequestLogPanel").then((module) => ({
    default: module.GenerationRequestLogPanel,
  })),
);

type RightPanelTab = "settings" | "library" | "builder" | "log";

/**
 * In the workflow screen the builder and the library put a prompt into the selected node. When there is none that can take it, one line
 * says what to do, so the buttons that would do nothing are not a mystery.
 */
function InsertHint({ target }: { target: PromptInsertTarget | undefined }) {
  const { locale } = useI18n();
  if (target?.kind !== "blocked") return null;
  return <p className="prompt-library-panel__empty" role="status">{target.reason === "noPrompt" ? uiFirstRunNodeNoPrompt[locale] : uiFirstRunPickNode[locale]}</p>;
}

const WIDE_QUERY = "(min-width: 1181px)";

/**
 * In the workflow screen the right panel is the settings of the node that is chosen: with no node chosen it only takes a fifth of the
 * canvas, so on a wide screen it opens when a node is chosen and closes when none is (the person's own toggle is kept until the choice
 * changes). Below 1181px the panel is a drawer that is closed to begin with, and on a phone a dialog; neither is touched here.
 * Leaving the screen gives the panel back as the person last left it (the saved preference), so the other screens are as they were.
 */
function useNodePanelFollowsSelection(): void {
  const nodeMode = useAppStore((s) => s.uiMode === "node");
  const chosen = useAppStore((s) => s.graphNodes.some((node) => node.selected));
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.matchMedia(WIDE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE_QUERY);
    const onChange = () => setWide(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const following = nodeMode && wide;
  // Layout effect: the panel is not drawn open for one frame and then closed.
  useLayoutEffect(() => {
    if (following && useAppStore.getState().rightPanelOpen !== chosen) useAppStore.setState({ rightPanelOpen: chosen });
  }, [following, chosen]);
  useLayoutEffect(() => {
    if (!following) return;
    return () => useAppStore.setState({ rightPanelOpen: loadRightPanelOpen() });
  }, [following]);
}

export function RightPanel() {
  const open = useAppStore((s) => s.rightPanelOpen), nodeMode = useAppStore((s) => s.uiMode === "node");
  const toggle = useAppStore((s) => s.toggleRightPanel);
  const promptLibraryOpen = useAppStore((s) => s.promptLibraryOpen);
  const setPromptLibraryOpen = useAppStore((s) => s.setPromptLibraryOpen);
  const promptBuilderOpen = useAppStore((s) => s.promptBuilderOpen);
  const togglePromptBuilder = useAppStore((s) => s.togglePromptBuilder);
  const workspaceProfile = useAppStore((s) => s.workspaceProfile);
  const { t } = useI18n();
  const insertTarget = useInsertTarget();
  useNodePanelFollowsSelection();
  const [isMobile, setIsMobile] = useState(
    typeof window !== "undefined" ? window.matchMedia("(max-width: 800px)").matches : false,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 800px)");
    const onChange = () => setIsMobile(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const [logOpen, setLogOpen] = useState(false);
  const builderEnabled = isPromptBuilderEnabled(workspaceProfile) && !isMobile;
  const drawerOpen = isMobile ? open : true;
  const drawerRef = useModalFocus<HTMLElement>(isMobile && open, toggle);

  const activeTab: RightPanelTab = import.meta.env.DEV && logOpen
    ? "log"
    : promptBuilderOpen && builderEnabled
      ? "builder"
      : promptLibraryOpen
        ? "library"
        : "settings";

  const setTab = (tab: RightPanelTab) => {
    setLogOpen(tab === "log");
    if (tab === "builder") {
      if (!promptBuilderOpen) togglePromptBuilder();
      if (promptLibraryOpen) setPromptLibraryOpen(false);
    } else if (tab === "library") {
      if (promptBuilderOpen) togglePromptBuilder();
      if (!promptLibraryOpen) setPromptLibraryOpen(true);
    } else {
      if (promptBuilderOpen) togglePromptBuilder();
      if (promptLibraryOpen) setPromptLibraryOpen(false);
    }
  };

  return (
    <>
      {isMobile && open ? (
        <div
          className="right-panel-backdrop"
          role="button"
          aria-label={t("panel.closeSettings")}
          onClick={toggle}
        />
      ) : null}
      <aside
        ref={drawerRef}
        className={`right-panel${open ? "" : " collapsed"}${isMobile && drawerOpen ? " drawer-open" : ""}`}
        aria-label={t("panel.detailSettings")}
        aria-modal={isMobile && open ? "true" : undefined}
        role={isMobile && open ? "dialog" : undefined}
        tabIndex={isMobile ? -1 : undefined}
      >
        <div
          id="right-panel-body"
          className="right-panel-body"
          hidden={!open}
        >
          <div className="right-panel-tabs" role="tablist" aria-label={t("panel.detailSettings")}>
            {builderEnabled ? (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "builder"}
                aria-controls="right-panel-tab-builder"
                title={t("promptBuilder.title")}
                className={`right-panel-tabs__button${activeTab === "builder" ? " active" : ""}`}
                onClick={() => setTab("builder")}
              >
                {t("promptBuilder.title")}
              </button>
            ) : null}
            {import.meta.env.DEV && <button
              type="button"
              role="tab"
              aria-selected={activeTab === "log"}
              aria-controls="right-panel-tab-log"
              title={t("generationLog.title")}
              className={`right-panel-tabs__button${builderEnabled ? "" : " right-panel-tabs__button--full"}${activeTab === "log" ? " active" : ""}`}
              onClick={() => setTab("log")}
            >
              {t("generationLog.title")}
            </button>}
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "library"}
              aria-controls="right-panel-tab-library"
              title={t("promptLibrary.title")}
              className={`right-panel-tabs__button right-panel-tabs__button--full${activeTab === "library" ? " active" : ""}`}
              onClick={() => setTab("library")}
            >
              {t("panel.promptLibraryTitle")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "settings"}
              aria-controls="right-panel-tab-settings"
              title={t("panel.detailSettings")}
              className={`right-panel-tabs__button right-panel-tabs__button--full${activeTab === "settings" ? " active" : ""}`}
              onClick={() => setTab("settings")}
            >
              {t("panel.detailSettings")}
            </button>
          </div>
          {/* The tabs stay when what a tab shows cannot be drawn: another tab, or the retry, shows something else. */}
          <RenderBoundary scope="panel" resetKeys={[activeTab, nodeMode]}>
          {activeTab === "builder" && builderEnabled ? (
            <div id="right-panel-tab-builder" role="tabpanel">
              <InsertHint target={insertTarget} />
              <Suspense fallback={<div className="prompt-library-panel__loading">{t("common.loading")}</div>}>
                <LazyPromptBuilderPanel variant="sidebar" />
              </Suspense>
            </div>
          ) : activeTab === "library" ? (
            <div id="right-panel-tab-library" role="tabpanel">
              <InsertHint target={insertTarget} />
              <Suspense fallback={<div className="prompt-library-panel__loading">{t("common.loading")}</div>}>
                <LazyPromptLibraryPanel variant="embedded" insertTarget={insertTarget} />
              </Suspense>
            </div>
          ) : activeTab === "log" ? (
            <div id="right-panel-tab-log" role="tabpanel">
              <Suspense fallback={<div className="prompt-library-panel__loading">{t("common.loading")}</div>}>
                <LazyGenerationRequestLogPanel />
              </Suspense>
            </div>
          ) : (
            <div id="right-panel-tab-settings" role="tabpanel">
              {nodeMode ? <NodeInspector /> : <GenerationControlsPanel />}
            </div>
          )}
          </RenderBoundary>
        </div>
      </aside>
    </>
  );
}
