import { useMemo } from "react";
import { useI18n } from "../../../i18n";
import { portraitLabels } from "../../../i18n/retouchPortrait";
import {
  faceRange, faceValue, withFaceLink, withFaceValue, type FaceKey,
} from "../../../lib/retouch/faceKeys";
import { FACE_SPLIT_SUPPORTED_KEYS } from "../../../lib/retouch/supportedKeys";
import { neckAvailable } from "../../../lib/retouch/face/availability";
import { directionHelp, faceKeyLabels, FACE_KEY_DIRECTION } from "./faceRows";
import { RetouchKeySlider } from "./RetouchKeySlider";
import type { RetouchController } from "./useCanvasRetouch";

export function RetouchFaceKeyRow({ retouch, name, ready }: { retouch: RetouchController; name: FaceKey; ready: boolean }) {
  const { t, locale } = useI18n();
  const sides = portraitLabels(locale);
  const { recipe, setRecipe, applying } = retouch;
  const face = recipe.face;
  const label = faceKeyLabels(t)[name];
  const neck = name === "neckLeft" || name === "neckRight";
  const result = retouch.detection.result;
  const neckReady = useMemo(() => name !== "neckLeft" && name !== "neckRight" || neckAvailable(name, face.selected, result), [name, face.selected, result]);
  const help = neck && !neckReady ? t("canvas.retouch.neckPoseRequired") : directionHelp(FACE_KEY_DIRECTION[name], t);
  const { min, max } = faceRange(name);
  const disabled = !ready || applying || !neckReady;
  const edit = (value: number, side: "left" | "right" | "both") =>
    setRecipe((current) => ({ ...current, face: withFaceValue(current.face, name, value, side) }));
  if (!FACE_SPLIT_SUPPORTED_KEYS.has(name)) {
    return <RetouchKeySlider label={label} help={help} value={face.values[name]} min={min} max={max} disabled={disabled} onChange={(v) => edit(v, "both")} />;
  }
  const linked = !face.unlinked.includes(name);
  const toggle = (
    <button type="button" className="canvas-retouch__chip canvas-retouch__link" aria-pressed={linked} disabled={disabled}
      aria-label={t("canvas.retouch.linkSides")} title={t("canvas.retouch.linkSides")}
      onClick={() => setRecipe((current) => ({ ...current, face: withFaceLink(current.face, name, !linked) }))}>⛓&#xFE0E;</button>
  );
  if (linked) {
    return <RetouchKeySlider label={label} help={help} value={face.values[name]} min={min} max={max} disabled={disabled} extra={toggle} onChange={(v) => edit(v, "both")} />;
  }
  return (
    <>
      <RetouchKeySlider label={label + " · " + sides.photoLeft} help={help} value={faceValue(face, name, "right")} min={min} max={max}
        disabled={disabled} extra={toggle} onChange={(v) => edit(v, "right")} />
      <RetouchKeySlider label={label + " · " + sides.photoRight} value={faceValue(face, name, "left")} min={min} max={max}
        disabled={disabled} onChange={(v) => edit(v, "left")} />
    </>
  );
}
