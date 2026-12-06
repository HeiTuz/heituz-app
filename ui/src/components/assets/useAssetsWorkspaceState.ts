import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import type { AssetItem } from "../../store/storeTypes";
import { getAssetById } from "../../lib/api-assets";
import { useLibrarySelection } from "../library/useLibrarySelection";
import { overrideOutlived } from "../../lib/assetDetailOverride";

/**
 * Another screen asked for one asset's detail (a double-pressed element node, say): drop the filters that could hide it, make it
 * the current asset in the viewer with the details panel open, and fetch it when the list does not hold it yet.
 */
function usePendingAssetDetail(
  setQuery: (query: string) => void,
  setSelectedAssetId: (id: string) => void,
  setDetailAssetOverride: (asset: AssetItem | null) => void,
) {
  const setFilters = useAppStore((s) => s.setAssetsFilters);
  const pendingAssetDetailId = useAppStore((s) => s.pendingAssetDetailId);
  useEffect(() => {
    if (!pendingAssetDetailId) return;
    const id = pendingAssetDetailId;
    useAppStore.setState({ pendingAssetDetailId: null });
    // Seed/clear the override FIRST: an existing filtered target can still
    // vanish from the reset page, and a stale override from a prior request
    // must never outlive a failed fetch (Socrates round 4).
    const existing = useAppStore.getState().assets.find((asset) => asset.id === id) ?? null;
    setDetailAssetOverride(existing);
    // The target may be outside the current filter/page — reset filters so it
    // becomes visible (local query too, or the debounced effect restores the
    // old search), then upsert it directly when the list lacks it. The
    // override keeps the detail mounted even if a reset load replaces the
    // upserted entry (Socrates round 3).
    setFilters({ kind: null, folderId: null, tag: null, q: "" });
    setQuery("");
    setSelectedAssetId(id);
    if (!existing) {
      void getAssetById(id).then(({ asset }) => {
        useAppStore.setState((state) => ({ assets: [asset, ...state.assets.filter((entry) => entry.id !== asset.id)] }));
        setDetailAssetOverride(asset);
      }).catch(() => {});
    }
  }, [pendingAssetDetailId, setFilters, setQuery, setSelectedAssetId, setDetailAssetOverride]);
}

/** Loads the list when the tab opens, reloads it after a keying panel closes, and applies the search box after a pause. */
function useAssetsLoading(query: string) {
  const loadAssets = useAppStore((s) => s.loadAssets);
  const setFilters = useAppStore((s) => s.setAssetsFilters);
  const keyingTarget = useAppStore((s) => s.keyingTarget);
  const hadKeyingRef = useRef(false);
  useEffect(() => {
    if (keyingTarget) { hadKeyingRef.current = true; return; }
    if (hadKeyingRef.current) {
      hadKeyingRef.current = false;
      void loadAssets(true);
    }
  }, [keyingTarget, loadAssets]);
  useEffect(() => { void loadAssets(true); }, [loadAssets]);
  useEffect(() => { const timer = window.setTimeout(() => setFilters({ q: query }), 300); return () => window.clearTimeout(timer); }, [query, setFilters]);
}

/** Everything the shelf tab keeps: the search text, which asset is current (in the viewer and the grid alike), and its details. */
export function useAssetsWorkspaceState() {
  const assets = useAppStore((s) => s.assets);
  const filters = useAppStore((s) => s.assetsFilters);
  const setView = useAppStore((s) => s.setLibraryView);
  const setPanel = useAppStore((s) => s.setLibraryPanel);
  const [query, setQuery] = useState(filters.q);
  const [detailAssetOverride, setDetailAssetOverride] = useState<AssetItem | null>(null);
  const ids = useMemo(() => assets.map((asset) => asset.id), [assets]);
  const selection = useLibrarySelection("assets", ids);
  const { select } = selection;
  // A click in the grid only selects; opening an asset (double click, Enter, a tap on a phone) brings the viewer up on it. A request
  // from another screen opens the viewer and the details.
  const openAsset = useCallback((id: string) => { select(id); setView("viewer"); }, [select, setView]);
  const openDetail = useCallback((id: string) => { openAsset(id); setPanel("info", true); }, [openAsset, setPanel]);
  usePendingAssetDetail(setQuery, openDetail, setDetailAssetOverride);
  useAssetsLoading(query);
  const selectedAssetId = useAppStore((s) => s.librarySelection.assets);
  const lastDeletedAssetId = useAppStore((s) => s.lastDeletedAssetId);
  useEffect(() => {
    if (overrideOutlived(detailAssetOverride, selectedAssetId, lastDeletedAssetId)) setDetailAssetOverride(null);
  }, [detailAssetOverride, selectedAssetId, lastDeletedAssetId]);
  // The chosen asset, else the one a request from another screen fetched (the list may not hold it), else what is at its old place.
  const asset = assets.find((entry) => entry.id === selectedAssetId)
    ?? (detailAssetOverride?.id === selectedAssetId ? detailAssetOverride : null)
    ?? (selection.index >= 0 ? assets[selection.index]! : null);
  return { query, setQuery, selection, chooseAsset: select, openAsset, asset };
}
