import { useState } from "react";
import { useI18n } from "../../../i18n";
import { HSL_BANDS, makeDefaultGrade, type GradeParams, type HslBand } from "../../../lib/retouch/gradeRecipe";
import { gradeLabels } from "../../../i18n/retouchGrade";
import { RetouchSlider } from "./RetouchSlider";
import { updateLocal, type RetouchLocalState } from "./useLocalMaskPointer";

export function LocalHslControls({ retouch }: { retouch: RetouchLocalState }) {
  const { locale } = useI18n();
  const labels = gradeLabels(locale);
  const [band, setBand] = useState<HslBand>("red");
  const local = retouch.recipe.locals.find((item) => item.id === retouch.localId);
  if (!local) return null;
  const hsl = local.hsl ?? makeDefaultGrade().hsl;
  const patch = (change: Partial<GradeParams["hsl"][HslBand]>) => retouch.setRecipe(
    (recipe) => updateLocal(recipe, local.id, (item) => ({
      ...item, hsl: { ...(item.hsl ?? makeDefaultGrade().hsl), [band]: { ...(item.hsl ?? makeDefaultGrade().hsl)[band], ...change } },
    })),
  );
  return <>
    <div className="canvas-retouch__channels" role="group" aria-label={labels.hsl.band}>
      {HSL_BANDS.map((key) => <button key={key} type="button" disabled={retouch.applying}
        className={`canvas-retouch__chip${band === key ? " canvas-retouch__chip--active" : ""}`}
        aria-pressed={band === key} onClick={() => setBand(key)}>
        {labels.bands[key]}{Object.values(hsl[key]).some((value) => value !== 0) ? " •" : ""}
      </button>)}
    </div>
    <RetouchSlider label={labels.hsl.hue} min={-100} max={100} step={1} value={hsl[band].hue} disabled={retouch.applying} onChange={(value) => patch({ hue: value })} />
    <RetouchSlider label={labels.hsl.sat} min={-100} max={100} step={1} value={hsl[band].sat} disabled={retouch.applying} onChange={(value) => patch({ sat: value })} />
    <RetouchSlider label={labels.hsl.lum} min={-100} max={100} step={1} value={hsl[band].lum} disabled={retouch.applying} onChange={(value) => patch({ lum: value })} />
  </>;
}
