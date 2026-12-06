import type { GenerateItem } from "../../types";
import { isVideoItem } from "../../lib/videoMedia";
import type { FilmstripItem } from "./LibraryFilmstrip";
import type { ViewerMedia } from "./LibraryViewer";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** A result as the viewer shows it: the picture fitted into the stage, or the clip with its still as the poster. */
export function resultMedia(item: GenerateItem, t: Translate): ViewerMedia {
  const src = item.url ?? item.image;
  if (isVideoItem(item)) return { kind: "video", src, alt: item.prompt ?? "", poster: item.thumb ?? undefined };
  return { kind: "image", src, alt: item.prompt ?? t("gallery.imageAltFallback") };
}

/** A result as the strip shows it. A clip with no still yet gets a plain placeholder, never a live video element. */
export function resultStripItem(item: GenerateItem, key: string): FilmstripItem {
  const video = isVideoItem(item);
  return {
    key,
    label: item.prompt || item.filename || key,
    src: item.thumb || (video ? null : item.image),
    video,
  };
}
