import { ImagePixelSize } from "../ImagePixelSize";
import { useState, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../i18n";
import { AssetMediaLightbox } from "../assetgen/AssetMediaLightbox";
import { PhosphorIcon } from "../icons/PhosphorIcon";

type Props = {
  imageUrl: string;
  prompt: string;
};

/** Keys the lightbox's document-level focus handling must still receive. */
const DIALOG_KEYS = new Set(["Escape", "Tab"]);

function keepInsideDialog(event: MouseEvent | KeyboardEvent) {
  if ("key" in event && DIALOG_KEYS.has(event.key)) return;
  event.stopPropagation();
}

/**
 * A ready node image with a zoom button that opens the shared lightbox.
 * The lightbox is portalled to document.body: the node sits inside React Flow's
 * scaled viewport, where the panel's percentage width would resolve against the
 * node (~300px) instead of the window. React still bubbles portal events through
 * the node, so the wrapper keeps clicks and graph keys (Delete, arrows, undo)
 * from reaching the node and canvas; .nokey also stops React Flow's own handlers.
 */
export function NodeImagePreview({ imageUrl, prompt }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <img src={imageUrl} alt={t("node.nodeImageAlt")} />
      <ImagePixelSize src={imageUrl} />
      <button
        type="button"
        className="image-node__zoom nodrag"
        title={t("node.zoomImage")}
        aria-label={t("node.zoomImage")}
        onClick={(event) => { event.stopPropagation(); setOpen(true); }}
      >
        <PhosphorIcon name="magnifying-glass-plus" size={16} />
      </button>
      {open ? createPortal(
        <div className="nokey" onClick={keepInsideDialog} onKeyDown={keepInsideDialog}>
          <AssetMediaLightbox
            item={{
              image: imageUrl,
              url: imageUrl,
              prompt,
              filename: imageUrl.replace(/^\/generated\//, ""),
              mediaType: "image",
            }}
            showAssetActions={false}
            onClose={() => setOpen(false)}
          />
        </div>,
        document.body,
      ) : null}
    </>
  );
}
