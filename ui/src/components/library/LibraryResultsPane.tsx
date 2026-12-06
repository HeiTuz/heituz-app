import { useCallback, useEffect } from "react";
import { useAppStore } from "../../store/useAppStore";
import { LibraryShell } from "./LibraryShell";
import { ResultsHeader } from "./ResultsHeader";
import { ResultsInfo } from "./ResultsInfo";
import { ResultsNav } from "./ResultsNav";
import { ResultsStage } from "./ResultsStage";
import { ResultsStorageBar } from "./ResultsStorageBar";
import { ResultsStrip } from "./ResultsStrip";
import { ResultsViewer } from "./ResultsViewer";
import type { DeleteIntent } from "./deleteKeys";
import { useLibraryDelete } from "./useLibraryDelete";
import { useLibraryResults } from "./useLibraryResults";
import { useViewerKeys } from "./useViewerKeys";

/**
 * The results tab: everything that was generated, by date or by session. It opens on the grid of thumbnails; a double click on
 * one (Enter, or a tap on a phone) brings up the viewer, the result large over a strip of the whole list. The details sit beside
 * either view and show the selected result. Neither view sends a generation request. The header stays mounted when the view
 * changes, so the switch that was pressed keeps the keyboard focus.
 */
export function LibraryResultsPane() {
  const results = useLibraryResults();
  const viewer = useAppStore((s) => s.libraryView) === "viewer";
  const infoOpen = useAppStore((s) => s.libraryPanels.info);
  const closeViewer = useAppStore((s) => s.closeLibraryViewer);
  const { current, count } = results.view;
  const { remove } = useLibraryDelete(results);
  const onDelete = useCallback((intent: DeleteIntent) => { if (current) void remove([current], intent === "permanent"); }, [current, remove]);
  const onKeyDown = useViewerKeys(viewer, results.view.move, closeViewer, onDelete);
  const leaveSelect = results.select.exit;
  // Select mode is for the grid: opening the viewer ends it.
  useEffect(() => { if (viewer) leaveSelect(); }, [viewer, leaveSelect]);
  return (
    <LibraryShell nav={<ResultsNav results={results} />}
      strip={viewer && count > 0 ? <ResultsStrip results={results} onKeyDown={onKeyDown} /> : undefined}
      info={infoOpen && current ? <ResultsInfo item={current} /> : undefined}>
      <ResultsHeader results={results} />
      <ResultsStorageBar results={results} />
      {viewer ? <ResultsViewer results={results} onKeyDown={onKeyDown} /> : <ResultsStage results={results} />}
    </LibraryShell>
  );
}
