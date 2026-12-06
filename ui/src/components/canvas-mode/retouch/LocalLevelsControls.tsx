import { useState } from "react";
import { useI18n } from "../../../i18n";
import { DEFAULT_RECIPE, type LevelsChannel, type LevelsParams } from "../../../lib/retouch/recipe";
import { readLevels } from "../../../lib/retouch/presetRecipe";
import { RetouchSlider } from "./RetouchSlider";
import { updateLocal, type RetouchLocalState } from "./useLocalMaskPointer";

const CHANNELS: readonly LevelsChannel[] = ["rgb", "r", "g", "b"];

export function LocalLevelsControls({ retouch }: { retouch: RetouchLocalState }) {
  const { t } = useI18n();
  const [channel, setChannel] = useState<LevelsChannel>("rgb");
  const local = retouch.recipe.locals.find((item) => item.id === retouch.localId);
  if (!local) return null;
  const levels = local.levels ?? DEFAULT_RECIPE.levels;
  const current = levels[channel];
  const patch = (change: Partial<LevelsParams>) => retouch.setRecipe(
    (recipe) => updateLocal(recipe, local.id, (item) => ({
      ...item, levels: { ...(item.levels ?? DEFAULT_RECIPE.levels), [channel]: readLevels({ ...current, ...change }, current) },
    })),
  );
  const labels: Record<LevelsChannel, string> = { rgb: t("canvas.retouch.channelRgb"), r: t("canvas.retouch.channelR"), g: t("canvas.retouch.channelG"), b: t("canvas.retouch.channelB") };
  return <>
    <div className="canvas-retouch__channels" role="group" aria-label={t("canvas.retouch.channel")}>
      {CHANNELS.map((key) => <button key={key} type="button" disabled={retouch.applying}
        className={`canvas-retouch__chip${channel === key ? " canvas-retouch__chip--active" : ""}`}
        aria-pressed={channel === key} onClick={() => setChannel(key)}>{labels[key]}</button>)}
    </div>
    <RetouchSlider label={t("canvas.retouch.inBlack")} min={0} max={255} step={1} value={current.inBlack * 255} disabled={retouch.applying} onChange={(value) => patch({ inBlack: value / 255 })} />
    <RetouchSlider label={t("canvas.retouch.gamma")} min={0.1} max={9.99} step={0.01} neutral={1} value={current.gamma} disabled={retouch.applying} onChange={(value) => patch({ gamma: value })} />
    <RetouchSlider label={t("canvas.retouch.inWhite")} min={0} max={255} step={1} neutral={255} value={current.inWhite * 255} disabled={retouch.applying} onChange={(value) => patch({ inWhite: value / 255 })} />
    <RetouchSlider label={t("canvas.retouch.outBlack")} min={0} max={255} step={1} value={current.outBlack * 255} disabled={retouch.applying} onChange={(value) => patch({ outBlack: value / 255 })} />
    <RetouchSlider label={t("canvas.retouch.outWhite")} min={0} max={255} step={1} neutral={255} value={current.outWhite * 255} disabled={retouch.applying} onChange={(value) => patch({ outWhite: value / 255 })} />
  </>;
}
