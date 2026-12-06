import { useI18n } from "../../../i18n";
import type { BrushMode } from "../../../lib/retouch/brushWarp";
import { RetouchSlider } from "./RetouchSlider";
import type { RetouchController } from "./useCanvasRetouch";

const MODES: readonly BrushMode[] = ["push", "bloat", "pinch", "restore"];

export function RetouchBrushControls({ retouch }: { retouch: RetouchController }) {
  const { t } = useI18n();
  const labels: Record<BrushMode, string> = {
    push: t("canvas.retouch.brushPush"),
    bloat: t("canvas.retouch.brushBloat"),
    pinch: t("canvas.retouch.brushPinch"),
    restore: t("canvas.retouch.brushRestore"),
  };
  return (
    <>
      <div className="canvas-retouch__channels" role="group" aria-label={t("canvas.retouch.brushModes")}>
        {MODES.map((mode) => (
          <button key={mode} type="button"
            className={"canvas-retouch__chip" + (retouch.brushMode === mode ? " canvas-retouch__chip--active" : "")}
            aria-pressed={retouch.brushMode === mode}
            disabled={retouch.applying || (mode === "restore" && retouch.recipe.brush.length === 0)}
            onClick={() => {
              if (mode !== "restore") retouch.setBrushOpen(true);
              retouch.setBrushMode(mode);
            }}
          >{labels[mode]}</button>
        ))}
      </div>
      <RetouchSlider label={t("canvas.retouch.brushSize")} min={2} max={18} step={1}
        value={retouch.brushSize} disabled={retouch.applying} onChange={retouch.setBrushSize} />
      <RetouchSlider label={t("canvas.retouch.brushStrength")} min={1} max={100} step={1}
        value={retouch.brushStrength} disabled={retouch.applying} onChange={retouch.setBrushStrength} />
      <button type="button" className="canvas-retouch__chip"
        disabled={retouch.recipe.brush.length === 0 || retouch.applying}
        onClick={() => retouch.setRecipe((current) => ({ ...current, brush: current.brush.slice(0, -1) }))}
      >{t("canvas.retouch.brushUndo")}</button>
    </>
  );
}
