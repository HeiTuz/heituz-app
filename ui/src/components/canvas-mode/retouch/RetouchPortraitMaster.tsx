import { useState } from "react";
import { useI18n } from "../../../i18n";
import { portraitMasterKey, withPortraitMaster } from "../../../lib/retouch/portraitMaster";
import type { RetouchRecipe } from "../../../lib/retouch/recipe";
import { portraitPanelLabels } from "../../../i18n/retouchPortraitPanel";
import { RetouchSlider } from "./RetouchSlider";
import type { RetouchController } from "./useCanvasRetouch";

type MasterState = { readonly baseline: RetouchRecipe; readonly applied: RetouchRecipe; readonly amount: number };

export function RetouchPortraitMaster({ retouch }: { readonly retouch: RetouchController }) {
  const { locale } = useI18n();
  const [state, setState] = useState<MasterState | null>(null);
  const current = state && portraitMasterKey(state.applied) === portraitMasterKey(retouch.recipe) ? state : null;
  const change = (amount: number) => {
    const baseline = current?.baseline ?? retouch.recipe;
    const applied = withPortraitMaster(baseline, amount, retouch.recipe);
    setState({ baseline, applied, amount });
    retouch.setRecipe(applied);
  };
  return <RetouchSlider label={portraitPanelLabels(locale).master} value={current?.amount ?? 100}
    min={0} max={100} step={1} neutral={100} disabled={retouch.applying || (!current && retouch.neutral)}
    onChange={change} />;
}
