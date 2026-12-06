import { useEffect, useRef, type RefObject } from "react";
import { useI18n } from "../../i18n";
import type { GenerateItem } from "../../types";
import { getCanvasDisplaySrc } from "../canvas-mode/canvasModeHelpers";
import { CanvasRetouchLayer } from "../canvas-mode/retouch/CanvasRetouchLayer";
import { imageKeyOf, type RetouchController } from "../canvas-mode/retouch/useCanvasRetouch";
import { ZOOM_STEP, type PhotoEditZoom } from "./PhotoEditZoom";

/** Ctrl or Cmd with the wheel (a trackpad pinch arrives as one) zooms; a plain wheel and the scrollbars pan. */
function useWheelZoom(viewport: RefObject<HTMLDivElement | null>, zoomBy: (factor: number) => void) {
  const latest = useRef(zoomBy);
  latest.current = zoomBy;
  useEffect(() => {
    const element = viewport.current;
    if (!element) return undefined;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      latest.current(event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [viewport]);
}

/** The photo and the retouch preview laid over it. The photo is fitted by CSS (container units of the viewport) or sized by the zoom. */
export function PhotoEditStage({ image, original, imageElementRef, retouch, zoom }: {
  image: GenerateItem; original: GenerateItem; imageElementRef: RefObject<HTMLImageElement | null>; retouch: RetouchController; zoom: PhotoEditZoom;
}) {
  const { t } = useI18n();
  const viewport = useRef<HTMLDivElement>(null);
  const stretched = Math.abs(retouch.outputScale - 1) > 0.0001;
  useWheelZoom(viewport, zoom.zoomBy);
  const natural = zoom.natural;
  // Fit stays relative to the current viewport; body reshaping only scales its unwarped height.
  const frameStyle = natural && stretched
    ? zoom.scale !== null
      ? { width: natural.width * zoom.scale, height: natural.height * zoom.scale * retouch.outputScale }
      : {
        width: `min(${natural.width}px, 100cqw, ${natural.width / natural.height * 100}cqh)`,
        height: `calc(min(${natural.height}px, ${natural.height / natural.width * 100}cqw, 100cqh) * ${retouch.outputScale})`,
      }
    : zoom.scale !== null && natural ? { width: natural.width * zoom.scale } : undefined;

  return (
    <div ref={viewport} className="photo-edit-stage" tabIndex={0} role="group" aria-label={t("photoEdit.stageAria")}>
      <div className={`photo-edit-stage__frame${zoom.scale === null ? " photo-edit-stage__frame--fit" : ""}${stretched ? " photo-edit-stage__frame--stretched" : ""}`}
        style={frameStyle}>
        <img
          ref={imageElementRef}
          key={imageKeyOf(image)}
          className="photo-edit-stage__img"
          src={getCanvasDisplaySrc(image)}
          alt={t("canvas.resultAlt")}
          decoding="async"
          onLoad={(event) => zoom.setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        />
        <CanvasRetouchLayer retouch={retouch} />
        {retouch.showOriginal ? <img
          src={getCanvasDisplaySrc(original)} alt={t("canvas.retouch.viewOriginalShort")}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain", background: "var(--surface-2)", pointerEvents: "none" }}
        /> : null}
      </div>
    </div>
  );
}
