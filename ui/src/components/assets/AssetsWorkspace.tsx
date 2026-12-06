import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "../../i18n";
import { IconButton, Sheet } from "../ui";
import { InfoTip } from "../controls/InfoTip";
import { useAppStore } from "../../store/useAppStore";
import type { AssetItem } from "../../store/storeTypes";
import type { GenerateItem } from "../../types";
import { clearAllAssets as apiClearAll } from "../../lib/api-assets";
import { assetToPreviewItem } from "../../lib/assetPreview";
import { useIsMobile } from "../../hooks/useIsMobile";
import { EditIcon } from "../controls";
import { MenuIcon } from "../icons/MenuIcons";
import { Select, type SelectItem } from "../controls/Select";
import { AssetMediaLightbox } from "../assetgen/AssetMediaLightbox";
import { KeyingPanel } from "../assetgen/KeyingPanel";
import { VectorizePanel } from "../assetgen/VectorizePanel";
import { AssetsFolderTree } from "./AssetsFolderTree";
import { AssetsGrid } from "./AssetsGrid";
import { LibraryShell } from "../library/LibraryShell";
import { LibraryViewControls } from "../library/LibraryViewControls";
import { useViewerKeys } from "../library/useViewerKeys";
import { ElementDetail, type ElementDefinition, type ElementDraft } from "./ElementDetail";
import { AssetDeleteButton } from "./AssetDeleteButton";
import { AssetsStrip } from "./AssetsStrip";
import { AssetsViewerStage } from "./AssetsViewerStage";
import { useAssetsWorkspaceState } from "./useAssetsWorkspaceState";

const kinds = ["image", "video", "element", "preset", "template"] as const;
type KindValue = "" | typeof kinds[number];
function AssetsToolbar({ query, setQuery }: { query: string; setQuery: (query: string) => void }) {
  const { t } = useI18n();
  const assets = useAppStore((s) => s.assets);
  const tags = useAppStore((s) => s.assetsTags);
  const filters = useAppStore((s) => s.assetsFilters);
  const loadAssets = useAppStore((s) => s.loadAssets);
  const setFilters = useAppStore((s) => s.setAssetsFilters);
  const showToast = useAppStore((s) => s.showToast);
  const clearAll = async () => {
    if (!confirm(t("assets.clearConfirm"))) return;
    try { await apiClearAll(); void loadAssets(true); }
    catch { showToast(t("assets.actionFailed"), true); }
  };
  const kindItems = useMemo<SelectItem<KindValue>[]>(() => [
    { value: "", label: t("assets.kindAll") },
    ...kinds.map((k) => ({ value: k, label: t(`assets.kind${k[0].toUpperCase()}${k.slice(1)}`) })),
  ], [t]);
  return <header className="assets-toolbar"><div className="assets-toolbar__title"><h1 id="assets-title" className="sr-only">{t("assets.title")}</h1><span>{t("assets.itemCount", { count: assets.length })}</span><LibraryViewControls /></div>
    <div className="assets-toolbar__controls"><input type="search" value={query} placeholder={t("assets.searchPlaceholder")} aria-label={t("assets.searchPlaceholder")} onChange={(e) => setQuery(e.target.value)} />
      <Select<KindValue> items={kindItems} value={(filters.kind ?? "") as KindValue} onChange={(v) => setFilters({ kind: v || null })} ariaLabel={t("assets.kindAll")} />
      {assets.length > 0 && <button type="button" className="assets-clear-btn" onClick={() => void clearAll()}>{t("assets.clearAll")}</button>}
    </div>
    {tags.length > 0 && <div className="assets-tag-filter">{tags.map((tag) => <button type="button" key={tag} className={filters.tag === tag ? "is-active" : ""} onClick={() => setFilters({ tag: filters.tag === tag ? null : tag })}>{tag}</button>)}</div>}
  </header>;
}

function AssetsLoadError() {
  const { t } = useI18n();
  const loadAssets = useAppStore((s) => s.loadAssets);
  return <div className="assets-empty" role="alert">
    <h2>{t("assets.loadErrorTitle")}</h2>
    <p>{t("assets.loadErrorBody")}</p>
    <button type="button" className="assets-empty__cta" onClick={() => void loadAssets(true)}>{t("assets.retry")}</button>
  </div>;
}

function AssetsLoading() {
  const { t } = useI18n();
  return <div className="assets-empty" role="status" aria-live="polite"><p>{t("common.loading")}</p></div>;
}

function AssetsEmpty() {
  const { t } = useI18n();
  const filters = useAppStore((s) => s.assetsFilters);
  const setUIMode = useAppStore((s) => s.setUIMode);
  const filtered = Boolean(filters.q || filters.kind || filters.tag);
  // The pinned Element Library view (kind=element, no folder/query/tag) gets its
  // own empty state and must be decided BEFORE the generic `filtered` branch —
  // kind alone makes `filtered` true, which would shadow it with emptySearch.
  const elementRootView = filters.kind === "element" && !filters.folderId && !filters.q && !filters.tag;
  const emptyTitle = elementRootView ? "assets.emptyElementsTitle" : filters.folderId ? "assets.emptyFolderTitle" : filtered ? "assets.emptySearchTitle" : "assets.emptyTitle";
  const emptyBody = elementRootView ? "assets.emptyElementsBody" : filters.folderId ? "assets.emptyFolderBody" : filtered ? "assets.emptySearchBody" : "assets.emptyBody";
  return <div className="assets-empty">
    <h2>{t(emptyTitle)}</h2>
    <InfoTip label={t("assets.title")}>{t(emptyBody)}</InfoTip>
    {elementRootView || (!filtered && !filters.folderId) ? (
      <button type="button" className="assets-empty__cta" onClick={() => setUIMode("classic")}>{t("nav.create")}</button>
    ) : null}
  </div>;
}

interface AssetsDetailProps {
  readonly asset: AssetItem;
  readonly isMobile: boolean;
  readonly onClose: () => void;
}

function AssetsDetail({ asset: selectedAsset, isMobile, onClose: closeDetail }: AssetsDetailProps) {
  const { t } = useI18n();
  const updateAssetItem = useAppStore((s) => s.updateAssetItem);
  const deleteAssetItem = useAppStore((s) => s.deleteAssetItem);
  const showToast = useAppStore((s) => s.showToast);
  const selectedElement = selectedAsset.kind === "element" ? toElementDefinition(selectedAsset) : null;
  const saveElement = async (draft: ElementDraft) => {
    if (!draft.id || !await updateAssetItem(draft.id, { name: draft.name, notes: draft.notes })) showToast(t("assets.actionFailed"), true);
  };
  const renameAsset = async (id: string, name: string) => {
    const renamed = await updateAssetItem(id, { name });
    if (!renamed) showToast(t("assets.actionFailed"), true);
    return renamed;
  };
  const deleteElement = async (id: string) => { if (await deleteAssetItem(id)) closeDetail(); else showToast(t("assets.actionFailed"), true); };
  const runTestSheet = async () => showToast(t("assets.testSheetsUnavailable"), true);
  const content = (
    <>
      <IconButton className="assets-workspace__detail-close" label={t("assets.detailClose")} icon={<MenuIcon name="close" />} onClick={closeDetail} />
      {selectedElement ? <ElementDetail element={selectedElement} saving={false} testing={false} onSave={saveElement} onDelete={deleteElement} onRunTestSheet={runTestSheet} /> : <AssetMetaDetail asset={selectedAsset} onRename={(name) => renameAsset(selectedAsset.id, name)} />}
    </>
  );
  const label = t("assets.detailAria", { name: selectedAsset.name });
  // A phone shows the details as a sheet over the shelf (Escape, the scrim and a swipe close it); a laptop keeps them in the page beside the grid.
  if (isMobile) {
    return (
      <Sheet open label={label} purpose="info" className="assets-detail-sheet" onClose={() => closeDetail()}>
        <div className="assets-workspace__detail assets-workspace__detail--sheet">{content}</div>
      </Sheet>
    );
  }
  return <aside className="assets-workspace__detail" aria-label={label}>{content}</aside>;
}

interface AssetsMainProps {
  readonly state: ReturnType<typeof useAssetsWorkspaceState>;
  readonly viewer: boolean;
  readonly onKeyDown: (event: KeyboardEvent) => void;
  readonly onPreview: (asset: AssetItem) => void;
}

/** The middle of the shelf tab: the toolbar over the grid or the viewer, or the reason there is nothing to show. */
function AssetsMain({ state, viewer, onKeyDown, onPreview }: AssetsMainProps) {
  const assets = useAppStore((s) => s.assets);
  const loading = useAppStore((s) => s.assetsLoading);
  const loadError = useAppStore((s) => s.assetsLoadError);
  const { selection, chooseAsset, openAsset, asset } = state;
  return <div className="assets-workspace__main">
    <AssetsToolbar query={state.query} setQuery={state.setQuery} />
    {loadError && assets.length === 0 ? <AssetsLoadError /> : assets.length === 0 ? (loading ? <AssetsLoading /> : <AssetsEmpty />)
      : viewer ? <AssetsViewerStage asset={asset} index={selection.index} count={selection.count} onMove={selection.move}
        onKeyDown={onKeyDown} onOpen={onPreview} />
        : <AssetsGrid selectedId={selection.key ?? undefined} pickedId={selection.picked ? selection.key ?? undefined : undefined} onSelectAsset={chooseAsset} onOpenAsset={openAsset} />}
  </div>;
}

/**
 * The shelf tab of the library: folders on the left, then the grid of assets (or, after a double click on one, that asset large
 * over a strip of the list), and the details of the selected asset on the right in either view.
 */
export function AssetsWorkspace() {
  const state = useAssetsWorkspaceState();
  const viewer = useAppStore((s) => s.libraryView) === "viewer";
  const infoOpen = useAppStore((s) => s.libraryPanels.info);
  const setPanel = useAppStore((s) => s.setLibraryPanel);
  const isMobile = useIsMobile();
  const [previewItem, setPreviewItem] = useState<GenerateItem | null>(null);
  const closeViewer = useAppStore((s) => s.closeLibraryViewer);
  const onKeyDown = useViewerKeys(viewer, state.selection.move, closeViewer);
  const preview = useCallback((asset: AssetItem) => setPreviewItem(assetToPreviewItem(asset)), []);
  const closePreview = useCallback(() => setPreviewItem(null), []);
  const closeDetail = useCallback(() => setPanel("info", false), [setPanel]);
  const { asset, selection, chooseAsset } = state;
  return <LibraryShell nav={<AssetsFolderTree />}
    strip={viewer && selection.count > 0 ? <AssetsStrip index={selection.index} onSelect={chooseAsset} onKeyDown={onKeyDown} /> : undefined}
    info={infoOpen && asset ? <AssetsDetail asset={asset} isMobile={isMobile} onClose={closeDetail} /> : undefined}>
    <AssetsMain state={state} viewer={viewer} onKeyDown={onKeyDown} onPreview={preview} />
    <KeyingPanel />
    <VectorizePanel />
    {previewItem ? <AssetMediaLightbox item={previewItem} onClose={closePreview} /> : null}
  </LibraryShell>;
}

function AssetMetaFields({ asset }: { asset: AssetItem }) {
  const { t, locale } = useI18n();
  const prompt = typeof asset.metadata?.prompt === "string" ? asset.metadata.prompt : null;
  const provider = typeof asset.metadata?.provider === "string" ? asset.metadata.provider : null;
  return (
    <dl>
      <dt>{t("assets.detailKind")}</dt>
      <dd>{t(`assets.kind${asset.kind[0].toUpperCase()}${asset.kind.slice(1)}`)}</dd>
      <dt>{t("assets.detailCreated")}</dt>
      <dd>{new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(asset.createdAt))}</dd>
      {provider ? (<><dt>{t("assets.detailProvider")}</dt><dd>{provider}</dd></>) : null}
      {prompt ? (<><dt>{t("assets.detailPrompt")}</dt><dd className="assets-workspace__detail-prompt">{prompt}</dd></>) : null}
      {asset.tags.length > 0 ? (<><dt>{t("assets.detailTags")}</dt><dd>{asset.tags.join(", ")}</dd></>) : null}
    </dl>
  );
}

function AssetMetaDetail({ asset, onRename }: { asset: AssetItem; onRename: (name: string) => Promise<boolean> }) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(asset.name);
  const renamePendingRef = useRef(false);

  useEffect(() => {
    setName(asset.name);
    setEditing(false);
  }, [asset.id, asset.name]);

  async function commitRename() {
    if (renamePendingRef.current) return;
    const next = name.trim();
    if (!next || next === asset.name) {
      setName(asset.name);
      setEditing(false);
      return;
    }
    renamePendingRef.current = true;
    try {
      if (!await onRename(next)) setName(asset.name);
    } finally {
      renamePendingRef.current = false;
      setEditing(false);
    }
  }

  return (
    <div className="assets-workspace__detail-meta">
      <div className="assets-workspace__detail-title">
        {editing ? (
          <input className="assets-folder-input assets-workspace__detail-name-input" value={name} autoFocus
            aria-label={t("assets.renameAsset")} onChange={(event) => setName(event.target.value)}
            onBlur={() => void commitRename()} onKeyDown={(event) => {
              if (event.key === "Enter") void commitRename();
              if (event.key === "Escape") { setName(asset.name); setEditing(false); }
            }} />
        ) : (
          <><h2>{asset.name}</h2><button type="button" className="assets-workspace__detail-rename"
            aria-label={t("assets.renameAsset")} title={t("assets.renameAsset")}
            onClick={() => setEditing(true)}><EditIcon /></button></>
        )}
      </div>
      <AssetMetaFields asset={asset} />
      <AssetDeleteButton id={asset.id} />
    </div>
  );
}

function toElementDefinition(asset: AssetItem): ElementDefinition {
  const metadata = asset.metadata ?? {};
  const kind = metadata.elementKind;
  const refs = metadata.refs;
  return { id: asset.id, name: asset.name, kind: kind === "product" || kind === "style" || kind === "scene" ? kind : "character", refs: Array.isArray(refs) ? refs.filter((ref): ref is string => typeof ref === "string") : asset.filePath ? [asset.filePath] : [], notes: asset.notes ?? undefined, defaultStrength: typeof metadata.defaultStrength === "number" ? metadata.defaultStrength : undefined };
}
