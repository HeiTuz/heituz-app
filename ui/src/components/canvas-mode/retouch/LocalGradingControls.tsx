import { useState } from "react";
import { useI18n } from "../../../i18n";
import { GRADE_ZONES, makeDefaultGrade, type GradeParams, type GradeZone } from "../../../lib/retouch/gradeRecipe";
import { gradeLabels } from "../../../i18n/retouchGrade";
import { RetouchKeySlider } from "./RetouchKeySlider";
import { RetouchSlider } from "./RetouchSlider";
import { updateLocal, type RetouchLocalState } from "./useLocalMaskPointer";

export function LocalGradingControls({ retouch }: { retouch: RetouchLocalState }) {
  const { locale } = useI18n();
  const labels = gradeLabels(locale);
  const [zone, setZone] = useState<GradeZone>("global");
  const local = retouch.recipe.locals.find((item) => item.id === retouch.localId);
  if (!local) return null;
  const grading = local.grading ?? makeDefaultGrade().grading;
  const patchZone = (change: Partial<GradeParams["grading"][GradeZone]>) => retouch.setRecipe(
    (recipe) => updateLocal(recipe, local.id, (item) => ({
      ...item, grading: { ...(item.grading ?? makeDefaultGrade().grading), [zone]: { ...(item.grading ?? makeDefaultGrade().grading)[zone], ...change } },
    })),
  );
  const patch = (change: Partial<Pick<GradeParams["grading"], "balance" | "blending">>) => retouch.setRecipe(
    (recipe) => updateLocal(recipe, local.id, (item) => ({ ...item, grading: { ...(item.grading ?? makeDefaultGrade().grading), ...change } })),
  );
  return <>
    <div className="canvas-retouch__channels" role="group" aria-label={labels.grading.zone}>
      {GRADE_ZONES.map((key) => <button key={key} type="button" disabled={retouch.applying}
        className={`canvas-retouch__chip${zone === key ? " canvas-retouch__chip--active" : ""}`}
        aria-pressed={zone === key} onClick={() => setZone(key)}>
        {labels.zones[key]}{grading[key].sat !== 0 || grading[key].luma !== 0 ? " •" : ""}
      </button>)}
    </div>
    <RetouchKeySlider label={labels.grading.hue} min={0} max={360} value={grading[zone].hue} disabled={retouch.applying} onChange={(value) => patchZone({ hue: value })} />
    <RetouchSlider label={labels.grading.sat} min={0} max={100} step={1} value={grading[zone].sat} disabled={retouch.applying} onChange={(value) => patchZone({ sat: value })} />
    <RetouchSlider label={labels.grading.luma} min={-100} max={100} step={1} value={grading[zone].luma} disabled={retouch.applying} onChange={(value) => patchZone({ luma: value })} />
    <RetouchSlider label={labels.grading.balance} min={-100} max={100} step={1} value={grading.balance} disabled={retouch.applying} onChange={(value) => patch({ balance: value })} />
    <RetouchSlider label={labels.grading.blending} min={0} max={100} step={1} neutral={50} value={grading.blending} disabled={retouch.applying} onChange={(value) => patch({ blending: value })} />
  </>;
}
