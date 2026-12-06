import { WorkSettingsPopup } from "./components/WorkSettingsPopup";
import { markWorkDefaultsSeen, takeWorkSettingsRequest, useWorkSettingsRequest, type WorkSettingsRequest } from "./store/workSettingsRequest";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Canvas } from "./components/Canvas";
import { CreateWorkspace } from "./components/classic/CreateWorkspace";
import { RightPanel } from "./components/RightPanel";
import { Toast } from "./components/Toast";
import { RenderBoundary } from "./components/RenderBoundary";
import { UpdateNoticeHost } from "./components/UpdateNoticeHost";
import { DesktopSettingsRequestHost } from "./components/DesktopSettingsRequestHost";
import { ConnectionStatusBanner } from "./components/ConnectionStatusBanner";
import "./styles/update-indicator.css";
import "./styles/ui-shell.css";
import { ErrorCard } from "./components/ErrorCard";
import { CloudConsentHost } from "./components/CloudConsentHost";
import { CustomSizeConfirmModal } from "./components/CustomSizeConfirmModal";
import { MetadataRestoreDialog } from "./components/MetadataRestoreDialog";
import { SettingsRestoreDialog } from "./components/restore/SettingsRestoreDialog";
import { ConfirmHost } from "./components/run-plan/ConfirmHost";
import { ProviderReadinessPopup } from "./components/ProviderReadinessPopup";
import { OnboardingPopup } from "./components/OnboardingPopup";
import { TrashUndoToast } from "./components/TrashUndoToast";
import { HoldUndoToast } from "./components/hold/HoldUndoToast";
import { NavRail } from "./components/NavRail";
import { HoldCenter } from "./components/hold/HoldCenter";
import { installRouteSync, navigateTo } from "./lib/navigate";
import { installViewerHistory } from "./lib/installViewerHistory";
import { useAppStore, flushGraphSaveBeacon } from "./store/useAppStore";
import { stopInFlightPollingImpl } from "./store/storeInflightImpl";
import { isLanSessionLocked } from "./lib/lanSession";
import {
  GENERATION_DEFAULTS_STORAGE_KEY, IMAGE_MODEL_STORAGE_KEY, VIDEO_DEFAULTS_STORAGE_KEY,
} from "./store/persistenceRegistry";
import {
  ensureConnected, onConnectionStateChange, onResync, restartEventChannel,
} from "./lib/eventChannel";
import type { ConnectionState } from "./lib/eventChannel";
import { ENABLE_AGENT_MODE, ENABLE_NODE_MODE } from "./lib/devMode";
import { normalizeUIMode } from "./lib/uiMode";
import { screenLayoutOf } from "./lib/screenLayout";
import { useGalleryViewerNavigation } from "./hooks/useGalleryViewerNavigation";
import { useBrowserAttentionBadge } from "./hooks/useBrowserAttentionBadge";
import { useIsMobile } from "./hooks/useIsMobile";
import { useRightPanelShortcut, useSidebarCollapse, useSidebarShortcut } from "./hooks/useSidebarCollapse";
import { useVisualViewportInset } from "./hooks/useVisualViewportInset";
import { SidebarTopStrip } from "./components/SidebarTopStrip";
import { CommandMenuHost } from "./components/shell/CommandMenuHost";
import { ShellTray } from "./components/shell/ShellTray";
import { desktopBridge, isMacDesktop, isWindowsDesktop, syncDesktopChromeZoom } from "./lib/desktopShell";
import "./styles/create-workspace.css";
import { useI18n } from "./i18n";

const LazyNodeCanvas = lazy(() =>
  import("./components/NodeCanvas").then((module) => ({ default: module.NodeCanvas })),
);
const LazySettingsWorkspace = lazy(() =>
  import("./components/SettingsWorkspace").then((module) => ({ default: module.SettingsWorkspace })),
);
const LazyAgentWorkspace = lazy(() =>
  import("./components/agent/AgentWorkspace").then((module) => ({ default: module.AgentWorkspace })),
);
const LazyLibraryWorkspace = lazy(() =>
  import("./components/library/LibraryWorkspace").then((module) => ({ default: module.LibraryWorkspace })),
);
const LazyAssetGenWorkspace = lazy(() =>
  import("./components/assetgen/AssetGenWorkspace").then((module) => ({ default: module.AssetGenWorkspace })),
);
const LazyPhotoEditWorkspace = lazy(() =>
  import("./components/photo-edit/PhotoEditWorkspace").then((module) => ({ default: module.PhotoEditWorkspace })),
);
const LazyStylesWorkspace = lazy(() =>
  import("./components/styles/StylesWorkspace").then((module) => ({ default: module.StylesWorkspace })),
);
const HomeWorkspace = lazy(() =>
  import("./components/home/HomeWorkspace").then((module) => ({ default: module.HomeWorkspace })),
);

function WorkspaceFallback() {
  return <main className="canvas canvas--lazy-loading" aria-busy="true" />;
}

export default function App() {
  const [workSettings, setWorkSettings] = useState<{ returnHash: string; first: boolean; then: (() => void) | null } | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>("connected");
  // The work defaults open from the settings, from the first-create plan dialog's "change settings", and before a first create that has no plan dialog.
  const openWorkSettings = useCallback((request: WorkSettingsRequest | null) => {
    setWorkSettings({ returnHash: location.hash || "#home", first: request?.first ?? false, then: request?.then ?? null });
    history.pushState(null, "", "#work-settings");
  }, []);
  const closeWorkSettings = () => {
    if (workSettings) history.replaceState(null, "", workSettings.returnHash);
    setWorkSettings(null);
  };
  // Saved or skipped: the defaults are seen, and the run the person pressed generate for (when there is one) goes on.
  const finishWorkSettings = () => {
    markWorkDefaultsSeen();
    if (workSettings) history.replaceState(null, "", workSettings.returnHash);
    const then = workSettings?.then ?? null;
    setWorkSettings(null);
    then?.();
  };
  const workSettingsAsked = useWorkSettingsRequest((s) => s.pending !== null);
  useEffect(() => {
    if (!workSettingsAsked) return;
    const request = takeWorkSettingsRequest();
    if (request) openWorkSettings(request);
  }, [workSettingsAsked, openWorkSettings]);
  useGalleryViewerNavigation();
  useVisualViewportInset();
  const { locale } = useI18n();
  const hydrateHistory = useAppStore((s) => s.hydrateHistory);
  const loadSessions = useAppStore((s) => s.loadSessions);
  const syncCapabilities = useAppStore((s) => s.syncCapabilities);
  const startInFlightPolling = useAppStore((s) => s.startInFlightPolling);
  const reconcileInflight = useAppStore((s) => s.reconcileInflight);
  const refreshClassicHolds = useAppStore((s) => s.refreshClassicHolds);
  const refreshTemplateHolds = useAppStore((s) => s.refreshTemplateHolds);
  const syncFromStorage = useAppStore((s) => s.syncFromStorage);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const unseenGeneratedCount = useAppStore((s) => s.unseenGeneratedCount);
  const workspaceProfile = useAppStore((s) => s.workspaceProfile);
  const uiModeRaw = useAppStore((s) => s.uiMode);
  const uiMode = normalizeUIMode(uiModeRaw);
  const isMobile = useIsMobile();
  const { collapsed: navCollapsed, toggle: toggleNav } = useSidebarCollapse();
  useSidebarShortcut(toggleNav);
  const rightPanelOpen = useAppStore((s) => s.rightPanelOpen);
  const toggleRightPanel = useAppStore((s) => s.toggleRightPanel);
  useRightPanelShortcut(toggleRightPanel);
  const desktop = desktopBridge();
  const layout = screenLayoutOf(uiMode, settingsOpen, isMobile);
  const isCreateMode = layout.create;
  const noSidebarMode = layout.noSidebar;
  const hasRightPanel = layout.rightPanel;

  useBrowserAttentionBadge(unseenGeneratedCount);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => syncDesktopChromeZoom(), []);

  useEffect(() => installRouteSync(), []);

  useEffect(() => installViewerHistory(), []);

  useEffect(() => {
    if (isLanSessionLocked()) return;
    void syncCapabilities();
    hydrateHistory();
    if (ENABLE_AGENT_MODE || ENABLE_NODE_MODE) loadSessions(); // eslint-disable-line @typescript-eslint/no-floating-promises -- loadSessions reports its own failures
    void reconcileInflight();
    void refreshClassicHolds();
    void refreshTemplateHolds();
    startInFlightPolling();
    onConnectionStateChange((state) => {
      setConnectionState(state);
      if (state === "failed") console.warn("[SSE] connection failed after multiple retries");
    });
    ensureConnected();
    onResync(() => { void refreshClassicHolds(); void refreshTemplateHolds(); void reconcileInflight(); });
    return () => {
      stopInFlightPollingImpl();
      onResync(() => {});
      onConnectionStateChange(() => {});
    };
  }, [hydrateHistory, loadSessions, reconcileInflight, refreshClassicHolds, refreshTemplateHolds, startInFlightPolling, syncCapabilities]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (!e.key) return;
      if (e.key === "imggen2.inFlight" || e.key === "imggen2.selectedFilename"
        || e.key === GENERATION_DEFAULTS_STORAGE_KEY || e.key === IMAGE_MODEL_STORAGE_KEY
        || e.key === VIDEO_DEFAULTS_STORAGE_KEY) {
        syncFromStorage();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [syncFromStorage]);

  useEffect(() => {
    const onHide = () => {
      flushGraphSaveBeacon(useAppStore.getState);
    };
    window.addEventListener("beforeunload", onHide);
    return () => {
      window.removeEventListener("beforeunload", onHide);
    };
  }, []);

  return (
    <>
      <div
        className={`app${isCreateMode ? " app--create" : ""}${workspaceProfile === "prompt-studio" ? " app--prompt-studio" : ""}${settingsOpen ? " app--settings-open" : ""}${desktop ? " app--desktop" : ""}${isMacDesktop() ? " app--macos" : ""}${
          isWindowsDesktop() ? " app--windows" : ""
        }${
          !navCollapsed && !isMobile ? " app--rail-open" : ""
        }${noSidebarMode ? " app--no-sidebar" : ""}${!rightPanelOpen && hasRightPanel ? " app--rp-collapsed" : ""}`}
        data-mobile={isMobile ? "1" : undefined}
        data-ui-mode={uiMode}
      >
        {isMobile ? null : (
          <SidebarTopStrip
            collapsed={navCollapsed}
            onToggle={toggleNav}
            panelCollapsed={!rightPanelOpen}
            onPanelToggle={hasRightPanel && !settingsOpen ? toggleRightPanel : undefined}
          />
        )}
        <NavRail />
        {/* A screen that cannot be drawn leaves the navigation, the right panel and the dialogs working; opening another screen tries again. */}
        <RenderBoundary scope="screen" resetKeys={[uiMode, settingsOpen]}>
        <Suspense fallback={<WorkspaceFallback />}>
          {settingsOpen ? (
            <LazySettingsWorkspace onOpenWorkSettings={() => openWorkSettings(null)} />
          ) : uiMode === "classic" ? (
            <CreateWorkspace />
          ) : uiMode === "node" ? (
            <LazyNodeCanvas />
          ) : uiMode === "agent" ? (
            <LazyAgentWorkspace />
          ) : uiMode === "library" ? (
            <LazyLibraryWorkspace />
          ) : uiMode === "asset-gen" ? (
            <LazyAssetGenWorkspace />
          ) : uiMode === "photo-edit" ? (
            <LazyPhotoEditWorkspace />
          ) : uiMode === "styles" ? (
            <LazyStylesWorkspace />
          ) : uiMode === "home" ? (
            <HomeWorkspace onStart={() => navigateTo("classic")} />
          ) : (
            <Canvas />
          )}
        </Suspense>
        </RenderBoundary>
        <ShellTray />
        {hasRightPanel ? <RightPanel /> : null}
      </div>
      <CommandMenuHost />
      <ConnectionStatusBanner state={connectionState} onReconnect={restartEventChannel} />
      <CustomSizeConfirmModal />
      <TrashUndoToast />
      <HoldUndoToast />
      <Toast />
      <UpdateNoticeHost />
      <DesktopSettingsRequestHost />
      <ErrorCard />
      <CloudConsentHost />
      <MetadataRestoreDialog />
      <SettingsRestoreDialog />
      <ConfirmHost />
      <HoldCenter />
      <ProviderReadinessPopup />
      {!workSettings && <OnboardingPopup />}
      {workSettings && <WorkSettingsPopup first={workSettings.first} onClose={closeWorkSettings} onBack={() => setWorkSettings(null)} onSaved={finishWorkSettings} />}
    </>
  );
}
