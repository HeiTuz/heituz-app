import { useI18n } from "../../../i18n";
import { RetouchSlider } from "./RetouchSlider";
import type { RetouchController } from "./useCanvasRetouch";

export function RetouchBodyControls({ retouch }: { retouch: RetouchController }) {
  const { t } = useI18n();
  const { detection, recipe, setRecipe, applying } = retouch;
  const poses = Boolean(detection.result?.poses?.[0]);
  return (
    <>
      <RetouchSlider
        label={t("canvas.retouch.bodyTorso")}
        min={-15}
        max={25}
        step={1}
        value={Math.round(recipe.body.torso * 100)}
        disabled={applying}
        onChange={(value) => setRecipe((current) => ({
          ...current, body: { ...current.body, torso: value / 100 },
        }))}
      />
      <RetouchSlider
        label={t("canvas.retouch.bodyLegs")}
        min={0}
        max={100}
        step={1}
        value={Math.round(recipe.body.legs * 100)}
        disabled={applying}
        onChange={(value) => setRecipe((current) => ({
          ...current, body: { ...current.body, legs: value / 100 },
        }))}
      />
      <RetouchSlider
        label={t("canvas.retouch.bodyWidth")}
        min={-100}
        max={100}
        step={1}
        value={Math.round(recipe.body.bodyWidth * 100)}
        disabled={applying || !poses}
        onChange={(value) => setRecipe((current) => ({ ...current, body: { ...current.body, bodyWidth: value / 100 } }))}
      />
      <RetouchSlider
        label={t("canvas.retouch.waistLeft")}
        min={-100}
        max={100}
        step={1}
        value={Math.round(recipe.body.waistLeft * 100)}
        disabled={applying || !poses}
        onChange={(value) => setRecipe((current) => ({ ...current, body: { ...current.body, waistLeft: value / 100 } }))}
      />
      <RetouchSlider
        label={t("canvas.retouch.waistRight")}
        min={-100}
        max={100}
        step={1}
        value={Math.round(recipe.body.waistRight * 100)}
        disabled={applying || !poses}
        onChange={(value) => setRecipe((current) => ({ ...current, body: { ...current.body, waistRight: value / 100 } }))}
      />
      <RetouchSlider
        label={t("canvas.retouch.thigh")}
        min={-100}
        max={100}
        step={1}
        value={Math.round(recipe.body.thigh * 100)}
        disabled={applying || !poses}
        onChange={(value) => setRecipe((current) => ({ ...current, body: { ...current.body, thigh: value / 100 } }))}
      />
      <RetouchSlider
        label={t("canvas.retouch.shank")}
        min={-100}
        max={100}
        step={1}
        value={Math.round(recipe.body.shank * 100)}
        disabled={applying || !poses}
        onChange={(value) => setRecipe((current) => ({ ...current, body: { ...current.body, shank: value / 100 } }))}
      />
      <label className="canvas-retouch__body-height">
        <input
          type="checkbox"
          checked={recipe.body.keepHeight}
          disabled={applying}
          onChange={(event) => setRecipe((current) => ({
            ...current, body: { ...current.body, keepHeight: event.target.checked },
          }))}
        />
        {t("canvas.retouch.bodyKeepHeight")}
      </label>
    </>
  );
}
