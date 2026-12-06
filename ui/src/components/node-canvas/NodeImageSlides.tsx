import { useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../i18n";
import { AssetMediaLightbox } from "../assetgen/AssetMediaLightbox";

/** Clamps a stored slide index to the current list; a shorter list (fewer inputs connected) shows its last image. */
export function slideIndex(index: number, total: number) {
  return Math.max(0, Math.min(index, total - 1));
}

export function NodeImageSlides({ images, index, onIndexChange, picked, onTogglePick, emptyLabel, onSaveImage }: {
  readonly images: readonly string[];
  readonly index: number;
  readonly onIndexChange: (index: number) => void;
  readonly picked?: ReadonlySet<string>;
  readonly onTogglePick?: (url: string) => void;
  /** What the empty box says when it is not the plain "nothing connected yet" (the generators are working). */
  readonly emptyLabel?: string;
  /** Saves one image; when given, the enlarged view offers it for the image it shows. */
  readonly onSaveImage?: (url: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const current = slideIndex(index, images.length);
  const image = images[current];
  if (!image) return <div className="node-image-slides node-image-slides--empty" role="status">{emptyLabel ?? t("node.slidesEmpty")}</div>;
  const go = (next: number) => onIndexChange(slideIndex(next, images.length));
  return <div className="node-image-slides nodrag nokey" tabIndex={0} role="group" aria-label={t("node.saveImages")}
    onKeyDown={event => {
      if (!["Escape", "Tab"].includes(event.key)) event.stopPropagation();
      if (open) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        go(current + (event.key === "ArrowLeft" ? -1 : 1));
      }
    }}>
    <button className="node-image-slides__image nodrag" type="button" aria-label={t("node.slideOpen")} onClick={() => setOpen(true)}>
      <img src={image} alt={t("node.slideCounter", { current: current + 1, total: images.length })} />
    </button>
    {images.length > 1 ? <>
      <div className="node-image-slides__controls">
        <button className="nodrag" type="button" aria-label={t("node.slidePrev")} disabled={current === 0} onClick={() => go(current - 1)}>‹</button>
        <span aria-live="polite">{t("node.slideCounter", { current: current + 1, total: images.length })}</span>
        <button className="nodrag" type="button" aria-label={t("node.slideNext")} disabled={current === images.length - 1} onClick={() => go(current + 1)}>›</button>
      </div>
      <div className="node-image-slides__thumbs nowheel">
        {/* The pick box sits under its thumb, never over it: a box on the thumb would take the clicks that move the slide. */}
        {images.map((url, i) => <span key={url} className="node-image-slides__thumb">
          <button className={`nodrag${i === current ? " is-active" : ""}`} type="button"
            aria-label={t("node.slideCounter", { current: i + 1, total: images.length })} aria-current={i === current ? "true" : undefined}
            onClick={() => go(i)}><img src={url} alt="" loading="lazy" /></button>
          {picked && onTogglePick ? <input className="nodrag node-image-slides__pick" type="checkbox" aria-label={t("node.slidePick", { current: i + 1 })}
            checked={picked.has(url)} onChange={() => onTogglePick(url)} /> : null}
        </span>)}
      </div>
    </> : null}
    {open ? createPortal(<div className="nokey" onClick={event => event.stopPropagation()}>
      <AssetMediaLightbox item={{ image, url: image, filename: image.replace(/^\/generated\//, ""), prompt: "", mediaType: "image" }}
        showAssetActions={false} onClose={() => setOpen(false)} onSave={onSaveImage ? () => onSaveImage(image) : undefined} />
    </div>, document.body) : null}
  </div>;
}
