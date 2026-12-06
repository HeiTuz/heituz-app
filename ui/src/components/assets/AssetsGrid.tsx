import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import type { AssetItem } from "../../store/storeTypes";
import { AssetElementToggle } from "./AssetElementToggle";
import { CheckIcon, FavoriteStarButton } from "../controls";
import { FavoriteStarIcon } from "../controls/FavoriteStarIcon";
import { toggleStarredTag } from "../../lib/favoriteState";
import { elementPreviewPath } from "../../lib/elementMembership";
import { useAssetTileGesture } from "./useAssetTileGesture";
import { TABLET_QUERY, phoneRowSize, wallColumns } from "../../lib/libraryGridMetrics";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { MenuIcon } from "../icons/MenuIcons";

const GAP = 12;
const MIN_TILE = 180;

function mediaUrl(path: string) {
  return `/generated/${path.split("/").map(encodeURIComponent).join("/")}`;
}

interface AssetTileProps {
  readonly item: AssetItem;
  readonly selected: boolean;
  /** The user chose this tile (the default first tile is `selected` but not `picked`): a phone marks it with a ring and a check. */
  readonly picked?: boolean;
  readonly onSelect?: (id: string) => void;
  readonly onOpen?: (id: string) => void;
  /** The viewer just gave way to the grid: take the keyboard focus back, then say so. */
  readonly restoreFocus?: boolean;
  readonly onFocusRestored?: () => void;
}

function AssetTile({ item, selected, picked = false, onSelect, onOpen, restoreFocus = false, onFocusRestored }: AssetTileProps) {
  const { t } = useI18n();
  const { ref: tileRef, props: gesture } = useAssetTileGesture({ id: item.id, onSelect, onOpen, restoreFocus, onFocusRestored });
  const deleteItem = useAppStore((s) => s.deleteAssetItem);
  const updateAssetItem = useAppStore((s) => s.updateAssetItem);
  const showToast = useAppStore((s) => s.showToast);
  const [armed, setArmed] = useState(false);
  const [starPending, setStarPending] = useState(false);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = tileRef.current;
    if (!node || item.kind !== "video" || typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const observer = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting) setNear(true); }, { rootMargin: "300px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [item.kind, tileRef]);
  const thumbPath = item.kind === "element" && !item.filePath
    ? elementPreviewPath(item as AssetItem)
    : item.filePath;
  const url = thumbPath ? mediaUrl(thumbPath) : null;
  const isVideo = item.kind === "video";
  const fallback = t(isVideo ? "assetGen.videoFallback" : "assetGen.imageFallback");
  const previewLabel = t(isVideo ? "assetGen.previewVideo" : "assetGen.previewImage", { prompt: item.name.trim() || fallback });
  async function remove() {
    if (!armed) { setArmed(true); return; }
    if (!await deleteItem(item.id)) showToast(t("assets.actionFailed"), true);
    setArmed(false);
  }
  const starred = item.tags.includes("starred");
  async function toggleStar() {
    if (starPending) return;
    setStarPending(true);
    try {
      const tags = toggleStarredTag(item.tags, starred);
      if (!await updateAssetItem(item.id, { tags })) {
        showToast(t("assets.actionFailed"), true);
      }
    } finally {
      setStarPending(false);
    }
  }
  return <article ref={tileRef} className={`assets-tile${selected ? " is-selected" : ""}${picked ? " is-picked" : ""}`} tabIndex={0} aria-selected={selected} {...gesture}>
    <div className="assets-tile__media">
      {picked ? <span className="library-tile-check" aria-hidden="true"><CheckIcon /></span> : null}
      {starred ? <span className="library-tile-favorite" aria-hidden="true"><FavoriteStarIcon filled /></span> : null}
      {url ? <button type="button" className="assets-tile__preview" aria-label={previewLabel}>
        {isVideo ? (near ? <video src={url} preload="metadata" muted playsInline aria-hidden="true" /> : null)
          : <img src={url} alt="" loading="lazy" decoding="async" />}
        <span className="assets-tile__preview-hint" aria-hidden="true">{t(isVideo ? "assetGen.openHintVideo" : "assetGen.openHintImage")}</span>
      </button> : <span className="assets-tile__glyph" aria-hidden="true">{item.kind.slice(0, 1).toUpperCase()}</span>}
      <FavoriteStarButton
        variant="asset"
        active={starred}
        busy={starPending}
        label={starred ? t("assets.unstarAsset") : t("assets.starAsset")}
        onToggle={toggleStar}
      />
      <AssetElementToggle item={item} />
      <button type="button" className={`assets-tile__delete${armed ? " is-danger" : ""}`}
        aria-label={armed ? t("assets.confirmDelete") : t("assets.deleteAsset")} onClick={(event) => { event.stopPropagation(); void remove(); }}>
        {armed ? t("assets.confirmDelete") : <MenuIcon name="trash" />}
      </button>
    </div>
    <div className="assets-tile__meta"><div className="assets-tile__title"><strong title={item.name}>{item.name}</strong><span>{item.kind}</span></div>
      {item.tags.length > 0 && <div className="assets-tile__tags">{item.tags.slice(0, 2).map((tag) => <span key={tag}>{tag}</span>)}
        {item.tags.length > 2 && <span>+{item.tags.length - 2}</span>}</div>}</div>
  </article>;
}

/** The selected tile is brought to the middle when the grid opens, and again once the column count has settled. */
function useCentreSelectedRow(virtualizer: Virtualizer<HTMLDivElement, Element>, assets: readonly AssetItem[], columns: number, selectedId?: string) {
  const centredColumns = useRef<number | null>(null);
  useEffect(() => {
    if (!selectedId || centredColumns.current === columns) return;
    const index = assets.findIndex((asset) => asset.id === selectedId);
    if (index < 0) return;
    centredColumns.current = columns;
    virtualizer.scrollToIndex(Math.floor(index / columns), { align: "center" });
  }, [assets, columns, selectedId, virtualizer]);
}

type AssetsGridProps = { onSelectAsset?: (id: string) => void; onOpenAsset?: (id: string) => void; selectedId?: string; pickedId?: string };

/** The shelf as a grid: a click selects a tile, a double click (or Enter, or a tap on a phone) opens it in the viewer. */
export function AssetsGrid({ onSelectAsset, onOpenAsset, selectedId, pickedId }: AssetsGridProps) {
  const { t } = useI18n();
  const assets = useAppStore((s) => s.assets);
  const loading = useAppStore((s) => s.assetsLoading);
  const cursor = useAppStore((s) => s.assetsCursor);
  const loadMore = useAppStore((s) => s.loadMoreAssets);
  const focusReturn = useAppStore((s) => s.libraryFocusReturn);
  const settleFocus = useAppStore((s) => s.settleLibraryFocus);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(960);
  // A phone shows a wall of three squares with no caption, a tablet four (styles/library-mobile-grid.css); other widths keep the auto-fill grid.
  const phone = useIsMobile();
  const tablet = useMediaQuery(TABLET_QUERY);
  const columns = phone ? wallColumns(tablet) : Math.max(1, Math.floor((width + GAP) / (MIN_TILE + GAP)));
  const rows = useMemo(() => Array.from({ length: Math.ceil(assets.length / columns) }, (_, i) => assets.slice(i * columns, (i + 1) * columns)), [assets, columns]);
  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    const update = () => {
      const cs = getComputedStyle(node);
      const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      setWidth(Math.max(0, node.clientWidth - pad));
    };
    update(); const observer = new ResizeObserver(update); observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const rowHeight = phone ? phoneRowSize(width, columns) : Math.max(MIN_TILE, (width - GAP * (columns - 1)) / columns) + 70 + GAP;
  const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => rootRef.current, estimateSize: () => rowHeight, overscan: 4 });
  // Rows are placed from the estimate alone, so a changed estimate (the phone turned, the window resized) must re-place them.
  useEffect(() => virtualizer.measure(), [virtualizer, rowHeight]);
  const virtualRows = virtualizer.getVirtualItems();
  const lastIndex = virtualRows.at(-1)?.index;
  useCentreSelectedRow(virtualizer, assets, columns, selectedId);
  const requestMore = useCallback(() => { if (cursor && !loading) void loadMore(); }, [cursor, loading, loadMore]);
  useEffect(() => { if (lastIndex === rows.length - 1) requestMore(); }, [lastIndex, requestMore, rows.length]);
  return <div ref={rootRef} className="assets-grid-scroll">
    <div className="assets-grid-virtual" style={{ height: virtualizer.getTotalSize() }}>
      {virtualRows.map((row) => <div key={row.key} className="assets-grid-row" style={{ transform: `translateY(${row.start}px)`, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {rows[row.index]?.map((item) => <AssetTile key={item.id} item={item} selected={item.id === selectedId} picked={item.id === pickedId} onSelect={onSelectAsset} onOpen={onOpenAsset}
          restoreFocus={focusReturn && item.id === selectedId} onFocusRestored={settleFocus} />)}
      </div>)}
    </div>
    {cursor && <button type="button" className="assets-load-more" disabled={loading} onClick={requestMore}>{t("assets.loadMore")}</button>}
  </div>;
}
