import type { KeyboardEvent } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import type { AssetItem } from "../../store/storeTypes";
import { toggleStarredTag } from "../../lib/favoriteState";
import { FavoriteStarButton } from "../controls";
import type { StripMove } from "../library/filmstrip";
import { LibraryViewer } from "../library/LibraryViewer";
import { AssetElementToggle } from "./AssetElementToggle";
import { assetMedia } from "./assetViewMedia";

/** The star and the "element" switch of the current asset, laid over the picture where the grid's tile has them. */
function AssetTools({ asset }: { asset: AssetItem }) {
  const { t } = useI18n();
  const updateAssetItem = useAppStore((s) => s.updateAssetItem);
  const showToast = useAppStore((s) => s.showToast);
  const starred = asset.tags.includes("starred");
  const toggleStar = async () => {
    if (!await updateAssetItem(asset.id, { tags: toggleStarredTag(asset.tags, starred) })) showToast(t("assets.actionFailed"), true);
  };
  return (
    <div className="assets-tile library-viewer__tools">
      <FavoriteStarButton variant="asset" active={starred} label={starred ? t("assets.unstarAsset") : t("assets.starAsset")} onToggle={toggleStar} />
      <AssetElementToggle item={asset} />
    </div>
  );
}

interface AssetsViewerStageProps {
  readonly asset: AssetItem | null;
  readonly index: number;
  readonly count: number;
  readonly onMove: (move: StripMove) => void;
  readonly onKeyDown: (event: KeyboardEvent) => void;
  /** Opens the large preview (where background removal and vector tracing live). */
  readonly onOpen: (asset: AssetItem) => void;
}

/** The viewer view of the shelf: the current asset large; pressing the picture opens the large preview, which only the viewer reaches. */
export function AssetsViewerStage({ asset, index, count, onMove, onKeyDown, onOpen }: AssetsViewerStageProps) {
  const { t } = useI18n();
  const media = asset ? assetMedia(asset) : null;
  const label = media && asset
    ? t(media.kind === "video" ? "assetGen.previewVideo" : "assetGen.previewImage", { prompt: asset.name.trim() || t(media.kind === "video" ? "assetGen.videoFallback" : "assetGen.imageFallback") })
    : undefined;
  return <LibraryViewer media={media} empty={null} index={index} count={count} onMove={onMove} onKeyDown={onKeyDown}
    onOpen={asset && media ? () => onOpen(asset) : undefined} openLabel={label} overlay={asset ? <AssetTools asset={asset} /> : null} />;
}
