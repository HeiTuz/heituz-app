import { useCallback, useId, useState } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { PhosphorIcon } from "../icons/PhosphorIcon";
import { Button, IconButton, Modal } from "../ui";

type Props = {
  item: GenerateItem;
  onClose: () => void;
  /**
   * Keying and vectorize actions open panels that only asset
   * workspaces mount. Surfaces without those panels (Node mode) hide them.
   */
  showAssetActions?: boolean;
  /** Where the viewer is also where a picture is kept (the node save slides), the shown image can be saved from here. */
  onSave?: () => void;
};

function CloseIcon() {
  return <PhosphorIcon name="x" size={18} />;
}

function ZoomIcon({ zoomed }: { zoomed: boolean }) {
  return <PhosphorIcon name={zoomed ? "magnifying-glass-minus" : "magnifying-glass-plus"} size={18} />;
}

export function AssetMediaLightbox({ item, onClose, showAssetActions = true, onSave }: Props) {
  const { t } = useI18n();
  const [zoomed, setZoomed] = useState(false);
  const titleId = useId();
  const setKeyingTarget = useAppStore((s) => s.setKeyingTarget);
  const setVectorizeTarget = useAppStore((s) => s.setVectorizeTarget);
  const close = useCallback(() => onClose(), [onClose]);
  const isVideo = item.mediaType === "video";
  // A transparent asset already carries alpha: there is no matte to key, and
  // keying it would only eat anti-aliased edges.
  const canKey = item.kind !== "edit" && Boolean(item.filename) && item.backgroundPreset !== "transparent";
  // Tracing needs a raster source, so an existing vector is excluded rather than
  // re-traced into itself.
  const canVectorize = !isVideo && Boolean(item.filename) && !/\.svg$/i.test(item.filename ?? "");
  const fallback = t(isVideo ? "assetGen.videoFallback" : "assetGen.imageFallback");
  const prompt = item.prompt?.trim() || fallback;
  const openKeying = useCallback(() => {
    setKeyingTarget(item);
    onClose();
  }, [item, onClose, setKeyingTarget]);
  const openVectorize = useCallback(() => {
    setVectorizeTarget(item);
    onClose();
  }, [item, onClose, setVectorizeTarget]);

  // A viewer: Escape and a press on the scrim both close it. The Modal locks the page behind it and returns focus to what opened it.
  return (
    <Modal open labelledBy={titleId} size="xl" purpose="info" padding={0} className="assetgen-lightbox" onClose={close}>
      <div className="assetgen-lightbox__panel">
        <header className="assetgen-lightbox__header">
          <h2 id={titleId}>{t("assetGen.previewDialogTitle", { prompt })}</h2>
          <IconButton className="assetgen-lightbox__control" label={t("assetGen.closePreview")} icon={<CloseIcon />} onClick={close} />
        </header>
        <div
          className={[
            "assetgen-lightbox__stage",
            item.kind === "edit" ? "is-keyed" : "",
            zoomed ? "is-zoomed" : "",
          ].filter(Boolean).join(" ")}
          tabIndex={zoomed ? 0 : undefined}
        >
          {isVideo ? (
            <video
              src={item.url || item.image}
              poster={item.thumb || undefined}
              controls
              autoPlay
              muted
              playsInline
              preload="metadata"
              aria-label={prompt}
            />
          ) : (
            <img src={item.url || item.image} alt={prompt} />
          )}
        </div>
        {!isVideo || (showAssetActions && canKey) ? (
          <footer className="assetgen-lightbox__footer">
            {onSave && !isVideo ? (
              <Button className="assetgen-lightbox__zoom assetgen-lightbox__save" onClick={onSave}>{t("node.saveThis")}</Button>
            ) : null}
            {showAssetActions && canKey ? (
              <Button variant="primary" className="assetgen-lightbox__zoom assetgen-lightbox__keybtn" onClick={openKeying}>{t("keying.open")}</Button>
            ) : null}
            {showAssetActions && canVectorize ? (
              <Button className="assetgen-lightbox__zoom assetgen-lightbox__vectorbtn" onClick={openVectorize}>{t("vectorize.open")}</Button>
            ) : null}
            {!isVideo ? (
              <Button className="assetgen-lightbox__zoom" aria-pressed={zoomed} label={t(zoomed ? "assetGen.zoomOut" : "assetGen.zoomIn")}
                onClick={() => setZoomed((current) => !current)}>
                <ZoomIcon zoomed={zoomed} />
                <span>{t(zoomed ? "assetGen.zoomOut" : "assetGen.zoomIn")}</span>
              </Button>
            ) : null}
          </footer>
        ) : null}
      </div>
    </Modal>
  );
}
