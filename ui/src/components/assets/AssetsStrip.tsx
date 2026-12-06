import { useCallback, useRef, type KeyboardEvent } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { LibraryFilmstrip } from "../library/LibraryFilmstrip";
import { assetStripItem } from "./assetViewMedia";

/** The strip under the shelf's viewer: every asset the filters leave, and the next page of them when the strip's end is reached. */
export function AssetsStrip({ index, onSelect, onKeyDown }: {
  index: number;
  onSelect: (id: string) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  const { t } = useI18n();
  const assets = useAppStore((s) => s.assets);
  const cursor = useAppStore((s) => s.assetsCursor);
  const loading = useAppStore((s) => s.assetsLoading);
  const loadMore = useAppStore((s) => s.loadMoreAssets);
  const askedAt = useRef(-1);
  const count = assets.length;
  const itemAt = useCallback((i: number) => assetStripItem(assets[i]!), [assets]);
  // One request per list length: a page that fails to arrive must not turn into a retry loop.
  const onReachEnd = useCallback(() => {
    if (!cursor || loading || askedAt.current === count) return;
    askedAt.current = count;
    void loadMore();
  }, [cursor, loading, count, loadMore]);
  const label = t(loading ? "common.loading" : "assets.loadMore");
  const tail = cursor
    ? <button type="button" className="library-strip__more" disabled={loading} aria-label={label} title={label} onClick={() => void loadMore()}>{loading ? "…" : "+"}</button>
    : null;
  return <LibraryFilmstrip count={count} itemAt={itemAt} index={index} onSelect={(i) => onSelect(assets[i]!.id)}
    onReachEnd={onReachEnd} onKeyDown={onKeyDown} tail={tail} />;
}
