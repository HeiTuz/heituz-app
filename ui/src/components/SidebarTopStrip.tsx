import { useI18n } from "../i18n";
import { isWindowsDesktop } from "../lib/desktopShell";
import { UpdateIndicator } from "./UpdateIndicator";
import { PhosphorIcon } from "./icons/MenuIcons";

interface SidebarTopStripProps {
  collapsed: boolean;
  onToggle: () => void;
  /** Id of the sidebar element the toggle controls; omitted in sidebar-less modes. */
  controlsId?: string;
  /** When provided, renders the right-panel toggle at the same row's far right. */
  panelCollapsed?: boolean;
  onPanelToggle?: () => void;
}

function IconPanelLeft() {
  return <PhosphorIcon name="sidebar-simple" size={17} />;
}

function IconPanelRight() {
  return (
    <span style={{ display: "inline-flex", transform: "scaleX(-1)" }}>
      <PhosphorIcon name="sidebar-simple" size={17} />
    </span>
  );
}

/**
 * Fixed strip across the top of the nav rail + sidebar columns. Inside the
 * desktop shell on macOS it also carries the traffic-light inset (painted by
 * the window itself), so the collapse toggle lines up on the same row. The
 * strip is a window-drag region; the buttons inside it are not.
 */
export function SidebarTopStrip({ collapsed, onToggle, controlsId, panelCollapsed, onPanelToggle }: SidebarTopStripProps) {
  const { t } = useI18n();
  const toggleLabel = collapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar");
  const panelLabel = panelCollapsed ? t("panel.toggleShow") : t("panel.toggleHide");
  return (
    <>
      <div className="sidebar-top" role="toolbar" aria-label={t("nav.ariaLabel")}>
        <button type="button" className="sidebar-top__btn" onClick={onToggle}
          aria-label={toggleLabel} aria-expanded={!collapsed} aria-controls={controlsId} title={toggleLabel}>
          <IconPanelLeft />
        </button>
        <UpdateIndicator variant="strip" trailing />
      </div>
      {/* Windows keeps the strip mounted even without a panel toggle: it is
          the drag surface under the window's overlay caption buttons. */}
      {onPanelToggle || isWindowsDesktop() ? (
        <div className="panel-top" role={onPanelToggle ? "toolbar" : undefined}
          aria-label={onPanelToggle ? t("panel.detailSettings") : undefined} aria-hidden={onPanelToggle ? undefined : true}>
          {onPanelToggle ? (
            <button type="button" className="sidebar-top__btn panel-top__toggle" onClick={onPanelToggle}
              aria-label={panelLabel} aria-expanded={!panelCollapsed} aria-controls="right-panel-body" title={panelLabel}>
              <IconPanelRight />
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
