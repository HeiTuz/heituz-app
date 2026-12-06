import { useState, type RefObject } from "react";
import { useI18n } from "../../i18n";
import { Button, ToggleButton } from "../ui";

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
export const ZOOM_STEP = 1.25;

export interface Box {
  width: number;
  height: number;
}

export interface PhotoEditZoom {
  /** `null` is "fit the window"; a number is a size relative to the picture's own pixels (1 is 100%). */
  scale: number | null;
  /** The picture's own size, known once it has loaded. */
  natural: Box | null;
  setNatural: (box: Box) => void;
  zoomBy: (factor: number) => void;
  fit: () => void;
  actual: () => void;
}

/** The stage's own zoom. The canvas zooms by transforming its whole frame; here the frame gets the size, so the preview buffer matches the pixels on screen. */
export function usePhotoEditZoom(imageElementRef: RefObject<HTMLImageElement | null>): PhotoEditZoom {
  const [scale, setScale] = useState<number | null>(null);
  const [natural, setNatural] = useState<Box | null>(null);
  const zoomBy = (factor: number): void => {
    const image = imageElementRef.current;
    const fitted = image && natural ? image.offsetWidth / natural.width : 1;
    setScale(Math.min(MAX_SCALE, Math.max(MIN_SCALE, (scale ?? fitted) * factor)));
  };
  return { scale, natural, setNatural, zoomBy, fit: () => setScale(null), actual: () => setScale(1) };
}

export function PhotoEditZoomBar({ zoom }: { zoom: PhotoEditZoom }) {
  const { t } = useI18n();
  return (
    <div className="photo-edit-editor__zoom" role="group" aria-label={t("photoEdit.zoomGroup")}>
      <Button size="sm" onClick={() => zoom.zoomBy(1 / ZOOM_STEP)}>{t("photoEdit.zoomOut")}</Button>
      <Button size="sm" onClick={() => zoom.zoomBy(ZOOM_STEP)}>{t("photoEdit.zoomIn")}</Button>
      <ToggleButton size="sm" label={t("photoEdit.zoomFit")} isPressed={zoom.scale === null} onPressedChange={() => zoom.fit()} />
      <ToggleButton size="sm" label={t("photoEdit.zoomActual")} isPressed={zoom.scale === 1} onPressedChange={() => zoom.actual()} />
    </div>
  );
}
