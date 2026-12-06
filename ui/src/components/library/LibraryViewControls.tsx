import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import type { LibraryView } from "../../types";

const VIEWS: readonly LibraryView[] = ["viewer", "grid"];

/**
 * The three switches in the header of a library tab: fold the navigation, change between the grid and the viewer, fold the
 * details. Nothing here is remembered across launches (the library opens on the grid). The details follow the selected thumbnail
 * in the grid just as they follow the picture in the viewer; "viewer" opens on the selection, or on the first item.
 */
export function LibraryViewControls() {
  const { t } = useI18n();
  const view = useAppStore((s) => s.libraryView);
  const setView = useAppStore((s) => s.setLibraryView);
  const panels = useAppStore((s) => s.libraryPanels);
  const setPanel = useAppStore((s) => s.setLibraryPanel);
  return (
    <div className="library-controls">
      <button type="button" className="library-controls__button library-controls__button--nav" aria-expanded={panels.nav}
        aria-controls="library-nav" onClick={() => setPanel("nav", !panels.nav)}>{t("library.navToggle")}</button>
      <div className="library-controls__views" role="group" aria-label={t("library.viewAria")}>
        {VIEWS.map((id) => (
          <button key={id} type="button" className={`library-controls__button${view === id ? " is-active" : ""}`} aria-pressed={view === id}
            onClick={() => setView(id)}>{t(id === "viewer" ? "library.viewViewer" : "library.viewGrid")}</button>
        ))}
      </div>
      <button type="button" className="library-controls__button" aria-expanded={panels.info}
        aria-controls="library-info" onClick={() => setPanel("info", !panels.info)}>{t("library.infoToggle")}</button>
    </div>
  );
}
