import { useI18n } from "../../../i18n";
import { withColor, type ColorParams } from "../../../lib/retouch/recipe";
import { EyedropperIcon } from "./RetouchIcons";
import { RetouchSlider } from "./RetouchSlider";
import type { RetouchController } from "./useCanvasRetouch";

interface SliderSpec {
  name: keyof ColorParams;
  label: string;
  min: number;
  max: number;
  step: number;
  digits?: number;
}

function sliderSpecs(t: (key: string) => string): { wb: SliderSpec[]; tone: SliderSpec[] } {
  return {
    wb: [
      { name: "temperature", label: t("canvas.retouch.temperature"), min: -100, max: 100, step: 1 },
      { name: "tint", label: t("canvas.retouch.tint"), min: -100, max: 100, step: 1 },
    ],
    tone: [
      { name: "exposure", label: t("canvas.retouch.exposure"), min: -4, max: 4, step: 0.05, digits: 2 },
      { name: "contrast", label: t("canvas.retouch.contrast"), min: -100, max: 100, step: 1 },
      { name: "brightness", label: t("canvas.retouch.brightness"), min: -100, max: 100, step: 1 },
      { name: "saturation", label: t("canvas.retouch.saturation"), min: -100, max: 100, step: 1 },
    ],
  };
}

export function RetouchColorTab({ retouch }: { retouch: RetouchController }) {
  const { t } = useI18n();
  const { recipe, setRecipe, pickMode, setPickMode, applying } = retouch;
  const picking = pickMode === "wb";
  const { wb, tone } = sliderSpecs(t);
  const render = (spec: SliderSpec) => (
    <RetouchSlider
      key={spec.name}
      label={spec.label}
      min={spec.min}
      max={spec.max}
      step={spec.step}
      digits={spec.digits}
      fine
      value={recipe.color[spec.name]}
      disabled={applying}
      onChange={(value) => setRecipe((current) => withColor(current, { [spec.name]: value }))}
    />
  );
  return (
    <>
      <div className="canvas-retouch__section">
        <div className="canvas-retouch__row">
          <h3 className="canvas-retouch__heading">{t("canvas.retouch.wbTitle")}</h3>
          <button
            type="button"
            className={`canvas-retouch__chip${picking ? " canvas-retouch__chip--active" : ""}`}
            aria-pressed={picking}
            disabled={applying}
            onClick={() => setPickMode(picking ? null : "wb")}
          >
            <EyedropperIcon />
            {t("canvas.retouch.pickNeutral")}
          </button>
        </div>
        {picking ? <p className="canvas-retouch__hint">{t("canvas.retouch.pickNeutralHint")}</p> : null}
        {wb.map(render)}
      </div>
      <div className="canvas-retouch__section">{tone.map(render)}</div>
    </>
  );
}
