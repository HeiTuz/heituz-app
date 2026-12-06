import type { AssetItem } from "../../store/storeTypes";
import { assetMediaUrl } from "../../lib/assetPreview";
import { elementPreviewPath } from "../../lib/elementMembership";
import type { FilmstripItem } from "../library/LibraryFilmstrip";
import type { ViewerMedia } from "../library/LibraryViewer";

/** The file an asset shows: its own, or for an element made from a result, the first of its references. Null when it has none. */
function assetPath(asset: AssetItem): string | null {
  return asset.kind === "element" && !asset.filePath ? elementPreviewPath(asset) : asset.filePath;
}

/** An asset as the viewer shows it; presets and templates without a picture give null. */
export function assetMedia(asset: AssetItem): ViewerMedia | null {
  const path = assetPath(asset);
  if (!path) return null;
  return { kind: asset.kind === "video" ? "video" : "image", src: assetMediaUrl(path), alt: asset.name };
}

/** An asset as the strip shows it. A clip gets a plain placeholder, never a live video element. */
export function assetStripItem(asset: AssetItem): FilmstripItem {
  const path = assetPath(asset);
  const video = asset.kind === "video";
  return { key: asset.id, label: asset.name, src: path && !video ? assetMediaUrl(path) : null, video };
}
