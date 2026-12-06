import { useState, type KeyboardEvent } from "react";
import { useI18n } from "../../i18n";
import type { GenerateItem } from "../../types";
import { AssetMediaLightbox } from "../assetgen/AssetMediaLightbox";
import { FavoriteStarButton } from "../controls";
import { LibraryViewer } from "./LibraryViewer";
import { ResultsEmpty } from "./ResultsEmpty";
import { resultMedia } from "./resultViewMedia";
import type { LibraryResults } from "./useLibraryResults";

/** The viewer view of the results tab: the current result large, fitted into the stage. Looking is all it does. */
interface ResultsViewerProps {
  readonly results: LibraryResults;
  readonly onKeyDown: (event: KeyboardEvent) => void;
}

export function ResultsViewer({ results, onKeyDown }: ResultsViewerProps) {
  const { t } = useI18n();
  const [previewItem, setPreviewItem] = useState<GenerateItem | null>(null);
  const { view, favorites } = results;
  const item = view.current;
  const media = item ? resultMedia(item, t) : null;
  const openLabel = item && media?.kind === "image"
    ? t("assetGen.previewImage", { prompt: item.prompt?.trim() || t("gallery.imageAltFallback") })
    : undefined;
  const star = item?.filename ? (
    <FavoriteStarButton variant="result" active={Boolean(item.isFavorite)} busy={favorites.favoritePending.has(item.filename)}
      label={item.isFavorite ? t("gallery.unfavoriteAria") : t("gallery.favoriteAria")} onToggle={() => void favorites.toggleFavorite(item)} />
  ) : null;
  return (
    <>
      <LibraryViewer media={media} empty={<ResultsEmpty results={results} />} index={view.index}
        count={view.count} onMove={view.move} onKeyDown={onKeyDown} overlay={star}
        onOpen={item && media?.kind === "image" ? () => setPreviewItem(item) : undefined} openLabel={openLabel} />
      {previewItem ? (
        <AssetMediaLightbox item={previewItem} showAssetActions={false} onClose={() => setPreviewItem(null)} />
      ) : null}
    </>
  );
}
