import { useEffect } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import type { LibraryTab } from "../../types";
import { Tabs } from "../ui";

/**
 * Each tab brings its own navigation, so switching swaps the whole pane and the tablist is built anew. A tab that had focus
 * when it was pressed (arrow keys move it, a click gives it) hands the focus to its successor, so the keyboard stays on the tabs.
 * Pressing the tab that is already selected changes nothing and mounts nothing, so it never arms the hand-over: an armed flag
 * would outlive the visit and take the focus on the next entry from the rail.
 */
let refocusTab = false;

/** Generated results open directly; the other list is the trash. The tabs are the kit's (role=tab, one tab stop, arrow keys move between them), each naming the panel it opens. */
export function LibraryTabs() {
  const { t } = useI18n();
  const tab = useAppStore((s) => s.libraryTab);
  const setTab = useAppStore((s) => s.setLibraryTab);
  useEffect(() => {
    if (!refocusTab) return;
    refocusTab = false;
    document.querySelector<HTMLElement>(`[data-testid="library-tab-${tab}"]`)?.focus();
    // Only on mount: the tablist of the new pane is the one that takes the focus over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const choose = (next: string): void => {
    if (next === tab) return;
    refocusTab = Boolean(document.activeElement?.closest(".library-tabs"));
    setTab(next as LibraryTab);
  };
  return (
    <Tabs className="library-tabs" label={t("library.tabsAria")} value={tab} onChange={choose}
      items={[
        { value: "results", label: t("library.tabResults"), panelId: "library-panel", testId: "library-tab-results" },
        { value: "trash", label: t("library.tabTrash"), panelId: "library-panel", testId: "library-tab-trash" },
      ]} />
  );
}
