import { BrandMark } from "./BrandMark";
import { GenProviderModelSelect } from "./GenProviderModelSelect";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { desktopBridge, serverHost } from "../lib/desktopShell";
import { useIsMobile } from "../hooks/useIsMobile";
import { PhosphorIcon } from "./icons/PhosphorIcon";

/** The brand row and the model controls at the top of the workflow screen's side panel (the model tab). */
export function SidebarChrome() {
  const isMobile = useIsMobile();
  const desktop = desktopBridge();
  return (
    <>
      <div className="logo">
        <BrandMark className="logo-mark" />
        <div className="logo-copy">
          <div className="logo-title">HeiTuz</div>
          {/* The old desktop titlebar showed the server URL; keep it here. */}
          {desktop ? <div className="logo-host">{serverHost()}</div> : null}
        </div>
      </div>
      {/* Controls get their own row: the 260px column cannot fit brand +
          bookmark + two selects on one line without collapsing the wordmark. */}
      <div className="sidebar-controls">
        <PromptLibraryButton />
        <GenProviderModelSelect compact={isMobile} />
      </div>
    </>
  );
}

function PromptLibraryButton() {
  const { t } = useI18n();
  const toggle = useAppStore((s) => s.togglePromptLibrary);
  const promptLibraryOpen = useAppStore((s) => s.promptLibraryOpen);
  const rightPanelOpen = useAppStore((s) => s.rightPanelOpen);
  const toggleRightPanel = useAppStore((s) => s.toggleRightPanel);
  const openPromptLibrary = () => {
    if (!promptLibraryOpen && !rightPanelOpen) toggleRightPanel();
    toggle();
  };

  return (
    <button
      type="button"
      className="settings-button"
      onClick={openPromptLibrary}
      title={t("promptLibrary.title")}
      aria-label={t("promptLibrary.title")}
    >
      <PhosphorIcon name="bookmark-simple" size={16} />
    </button>
  );
}
