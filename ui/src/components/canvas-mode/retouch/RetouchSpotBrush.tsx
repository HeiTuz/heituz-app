import { useI18n } from "../../../i18n";
import { RetouchSlider } from "./RetouchSlider";
import { SPOT_SIZE_STEP } from "./useRetouchSkinTool";
import type { RetouchController } from "./useCanvasRetouch";

export function RetouchSpotBrush({ retouch }: { retouch: RetouchController }) {
  const { t } = useI18n();
  const { recipe, applying, spotOn, spotSize } = retouch;
  return (
    <>
      <button type="button" className={"canvas-retouch__chip" + (spotOn ? " canvas-retouch__chip--active" : "")}
        aria-pressed={spotOn} disabled={applying}
        onClick={() => { retouch.setSpotOn(!spotOn); if (!spotOn) retouch.setBrushOpen(false); }}
      >{t("canvas.retouch.skinSpotBrush")}</button>
      {spotOn ? <p className="canvas-retouch__hint">{t("canvas.retouch.skinSpotHint")}</p> : null}
      <RetouchSlider label={t("canvas.retouch.skinSpotSize")} min={1} max={10} step={1} neutral={4}
        value={spotSize} disabled={applying} onChange={retouch.setSpotSize} />
      <p className="canvas-retouch__hint">{(spotSize * SPOT_SIZE_STEP).toFixed(1)}%</p>
      <button type="button" className="canvas-retouch__chip"
        disabled={recipe.skin.spots.length === 0 || applying}
        onClick={() => retouch.setRecipe((current) => ({ ...current, skin: { ...current.skin, spots: current.skin.spots.slice(0, -1) } }))}
      >{t("canvas.retouch.skinSpotUndo")}</button>
    </>
  );
}
