import { useState } from "react";
import { useI18n } from "../../../i18n";
import { SELECTIVE_CHANNELS, makeDefaultGrade, type CmykAdjust, type GradeParams, type SelectiveChannel } from "../../../lib/retouch/gradeRecipe";
import { gradeLabels } from "../../../i18n/retouchGrade";
import { RetouchSlider } from "./RetouchSlider";
import { updateLocal, type RetouchLocalState } from "./useLocalMaskPointer";

export function LocalSelectiveControls({ retouch }: { retouch: RetouchLocalState }) {
  const { locale } = useI18n();
  const labels = gradeLabels(locale);
  const [channel, setChannel] = useState<SelectiveChannel>("red");
  const local = retouch.recipe.locals.find((item) => item.id === retouch.localId);
  if (!local) return null;
  const selective = local.selective ?? makeDefaultGrade().selective;
  const patch = (change: (current: GradeParams["selective"]) => GradeParams["selective"]) => retouch.setRecipe(
    (recipe) => updateLocal(recipe, local.id, (item) => ({ ...item, selective: change(item.selective ?? makeDefaultGrade().selective) })),
  );
  const patchCmyk = (change: Partial<CmykAdjust>) => patch((current) => ({
    ...current, channels: { ...current.channels, [channel]: { ...current.channels[channel], ...change } },
  }));
  return <>
    <div className="canvas-retouch__channels" role="group" aria-label={labels.selective.channel}>
      {SELECTIVE_CHANNELS.map((key) => <button type="button" key={key} disabled={retouch.applying}
        className={`canvas-retouch__chip${channel === key ? " canvas-retouch__chip--active" : ""}`}
        aria-pressed={channel === key} onClick={() => setChannel(key)}>
        {labels.channels[key]}{Object.values(selective.channels[key]).some((value) => value !== 0) ? " •" : ""}
      </button>)}
    </div>
    <div className="canvas-retouch__channels" role="group" aria-label={labels.selective.mode}>
      {(["relative", "absolute"] as const).map((mode) => <button type="button" key={mode} disabled={retouch.applying}
        className={`canvas-retouch__chip${selective.mode === mode ? " canvas-retouch__chip--active" : ""}`}
        aria-pressed={selective.mode === mode} onClick={() => patch((current) => ({ ...current, mode }))}>{labels.modes[mode]}</button>)}
    </div>
    {(["c", "m", "y", "k"] as const).map((key) => <RetouchSlider key={key} label={labels.selective[key]} min={-100} max={100} step={1}
      value={selective.channels[channel][key]} disabled={retouch.applying} onChange={(value) => patchCmyk({ [key]: value })} />)}
  </>;
}
