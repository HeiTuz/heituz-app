import { ResultsBody } from "./ResultsBody";
import type { LibraryResults } from "./useLibraryResults";
import { useLibraryDelete } from "./useLibraryDelete";
import { useResultTiles } from "./useResultTiles";

/** The grid view of the results tab: the scrolling list of results under the header. */
export function ResultsStage({ results }: { results: LibraryResults }) {
  const renderTile = useResultTiles(results);
  const { scroll } = results;
  const { onGridKeyDown } = useLibraryDelete(results);
  return (
    <div className="gallery__scroll" ref={scroll.setScrollNode} tabIndex={-1} onScroll={scroll.rememberScroll} onKeyDown={onGridKeyDown}
      data-library-selecting={results.select.active ? "true" : undefined}>
      <ResultsBody results={results} renderTile={renderTile} />
    </div>
  );
}
