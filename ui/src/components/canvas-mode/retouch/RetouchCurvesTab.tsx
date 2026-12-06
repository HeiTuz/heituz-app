import { useState } from "react";
import { useI18n } from "../../../i18n";
import { InfoTip } from "../../controls/InfoTip";
import { addPointOnCurve, indexAtX, removePoint, widestGapMiddle } from "../../../lib/retouch/curveEdit";
import { CURVE_CHANNELS, withCurve, type CurveChannel, type CurvePoint } from "../../../lib/retouch/recipe";
import { CurveEditor } from "./CurveEditor";
import { EyedropperIcon } from "./RetouchIcons";
import type { RetouchController } from "./useCanvasRetouch";

function CurveChannelButtons({ retouch }: { retouch: RetouchController }) {
  const { t } = useI18n();
  const labels: Record<CurveChannel, string> = {
    rgb: t("canvas.retouch.channelRgb"),
    luma: t("canvas.retouch.channelLuma"),
    r: t("canvas.retouch.channelR"),
    g: t("canvas.retouch.channelG"),
    b: t("canvas.retouch.channelB"),
  };
  return (
    <div className="canvas-retouch__channels canvas-retouch__channels--sticky" role="group" aria-label={t("canvas.retouch.channel")}>
      {CURVE_CHANNELS.map((channel) => (
        <button
          key={channel}
          type="button"
          className="canvas-retouch__chip"
          data-channel={channel}
          aria-pressed={retouch.curveChannel === channel}
          onClick={() => retouch.setCurveChannel(channel)}
        >
          {labels[channel]}
        </button>
      ))}
    </div>
  );
}

interface ActionsProps {
  retouch: RetouchController;
  points: CurvePoint[];
  selected: number;
  setPoints: (points: CurvePoint[]) => void;
  setSelected: (index: number) => void;
}

function CurveActions({ retouch, points, selected, setPoints, setSelected }: ActionsProps) {
  const { t } = useI18n();
  const { applying, pickMode, setPickMode } = retouch;
  const picking = pickMode === "curve";
  const addPoint = () => {
    const x = widestGapMiddle(points);
    const next = addPointOnCurve(points, x);
    setPoints(next);
    setSelected(Math.max(0, indexAtX(next, x)));
  };
  return (
    <>
      <div className="canvas-retouch__row">
        <button type="button" className="canvas-retouch__chip" disabled={applying} onClick={addPoint}>
          {t("canvas.retouch.curveAddPoint")}
        </button>
        <button
          type="button"
          className="canvas-retouch__chip"
          disabled={applying || selected === 0 || selected === points.length - 1}
          onClick={() => setPoints(removePoint(points, selected))}
        >
          {t("canvas.retouch.curveDeletePoint")}
        </button>
        <button
          type="button"
          className={`canvas-retouch__chip${picking ? " canvas-retouch__chip--active" : ""}`}
          aria-pressed={picking}
          disabled={applying}
          onClick={() => setPickMode(picking ? null : "curve")}
        >
          <EyedropperIcon />
          {t("canvas.retouch.curvePickImage")}
        </button>
      </div>
      {picking ? <p className="canvas-retouch__hint">{t("canvas.retouch.pickHint")}</p> : <InfoTip label={t("canvas.retouch.tabCurves")}>{t("canvas.retouch.curveHint")}</InfoTip>}
    </>
  );
}

export function RetouchCurvesTab({ retouch }: { retouch: RetouchController }) {
  const { recipe, setRecipe, curveChannel: channel, applying } = retouch;
  const [selected, setSelected] = useState(0);
  const points = recipe.curves[channel];
  const setPoints = (next: CurvePoint[]) => setRecipe((current) => withCurve(current, channel, next));
  const index = Math.min(selected, points.length - 1);
  return (
    <>
      <div className="canvas-retouch__section">
        <CurveChannelButtons retouch={retouch} />
        <CurveEditor
          channel={channel}
          points={points}
          histogram={retouch.histogram}
          selected={index}
          disabled={applying}
          onSelect={setSelected}
          onChange={setPoints}
        />
      </div>
      <div className="canvas-retouch__section">
        <CurveActions retouch={retouch} points={points} selected={index} setPoints={setPoints} setSelected={setSelected} />
      </div>
    </>
  );
}
