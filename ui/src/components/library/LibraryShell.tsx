import type { ReactNode } from "react";
import { useI18n } from "../../i18n";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useAppStore } from "../../store/useAppStore";
import { LibraryTabs } from "./LibraryTabs";
import "../../styles/ui-results.css";

interface LibraryShellProps {
  /** The tab's own navigation (filters, folder tree); the tabs themselves sit above it. */
  readonly nav: ReactNode;
  /** The centre of the screen. */
  readonly children: ReactNode;
  /** The row under the centre (the thumbnail strip); left out, the row takes no room. */
  readonly strip?: ReactNode;
  /** The panel on the right (details of the current item); left out, the centre takes its room. */
  readonly info?: ReactNode;
}

/**
 * The frame of the library, laid out like a photo editor: navigation on the left, the stage in the middle, a strip under the
 * stage and an information panel on the right. Both tabs fill the same four places, so switching tabs keeps the screen's shape.
 * The navigation folds away (the header's switch; on a phone the tabs stay); whether the information panel is shown is each tab's call.
 */
export function LibraryShell({ nav, children, strip, info }: LibraryShellProps) {
  const { t } = useI18n();
  const tab = useAppStore((s) => s.libraryTab);
  const navOpen = useAppStore((s) => s.libraryPanels.nav);
  // On a phone the tabs are the only way to the other list, so folding the navigation folds what is under them and keeps them.
  const phone = useIsMobile();
  const panelName = tab === "trash" ? t("library.tabTrash") : t("library.tabResults");
  return (
    <section className={`library${info ? " library--info" : ""}${navOpen ? "" : " library--nav-closed"}`} aria-label={t("library.title")} data-library-tab={tab}>
      <div className="library__nav" id="library-nav" hidden={!navOpen && !phone}>
        <LibraryTabs />
        <div className="library__nav-body" hidden={!navOpen && phone}>{nav}</div>
      </div>
      <div className="library__stage" id="library-panel" role="tabpanel" aria-label={panelName}>{children}</div>
      {strip ? <div className="library__strip">{strip}</div> : null}
      {info}
    </section>
  );
}
