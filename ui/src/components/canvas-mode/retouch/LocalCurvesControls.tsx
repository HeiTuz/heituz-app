import { useState } from "react";
import { useI18n } from "../../../i18n";
import { addPointOnCurve, indexAtX, removePoint, widestGapMiddle } from "../../../lib/retouch/curveEdit";
import { CURVE_CHANNELS, DEFAULT_RECIPE, type CurveChannel, type CurvePoint } from "../../../lib/retouch/recipe";
import { CurveEditor } from "./CurveEditor";
import { updateLocal, type RetouchLocalState } from "./useLocalMaskPointer";

export function LocalCurvesControls({ retouch }: { retouch: RetouchLocalState }) {
  const { t } = useI18n();
  const [channel, setChannel] = useState<CurveChannel>("rgb");
  const [selected, setSelected] = useState(0);
  const local = retouch.recipe.locals.find((item) => item.id === retouch.localId);
  if (!local) return null;
  const curves = local.curves ?? DEFAULT_RECIPE.curves;
  const points = curves[channel];
  const setPoints = (next: CurvePoint[]) => retouch.setRecipe(
    (recipe) => updateLocal(recipe, local.id, (item) => ({ ...item, curves: { ...(item.curves ?? DEFAULT_RECIPE.curves), [channel]: next } })),
  );
  const addPoint = () => {
    const x = widestGapMiddle(points);
    const next = addPointOnCurve(points, x);
    setPoints(next);
    setSelected(Math.max(0, indexAtX(next, x)));
  };
  const labels: Record<CurveChannel, string> = { rgb: t("canvas.retouch.channelRgb"), luma: t("canvas.retouch.channelLuma"), r: t("canvas.retouch.channelR"), g: t("canvas.retouch.channelG"), b: t("canvas.retouch.channelB") };
  return <>
    <div className="canvas-retouch__channels" role="group" aria-label={t("canvas.retouch.channel")}>
      {CURVE_CHANNELS.map((key) => <button key={key} type="button" disabled={retouch.applying}
        className={`canvas-retouch__chip${channel === key ? " canvas-retouch__chip--active" : ""}`}
        aria-pressed={channel === key} onClick={() => setChannel(key)}>{labels[key]}</button>)}
    </div>
    <CurveEditor channel={channel} points={points} histogram={null} selected={Math.min(selected, points.length - 1)} disabled={retouch.applying} onSelect={setSelected} onChange={setPoints} />
    <div className="canvas-retouch__row">
      <button type="button" className="canvas-retouch__chip" disabled={retouch.applying} onClick={addPoint}>{t("canvas.retouch.curveAddPoint")}</button>
      <button type="button" className="canvas-retouch__chip" disabled={retouch.applying || selected === 0 || selected === points.length - 1} onClick={() => setPoints(removePoint(points, selected))}>{t("canvas.retouch.curveDeletePoint")}</button>
    </div>
  </>;
}
