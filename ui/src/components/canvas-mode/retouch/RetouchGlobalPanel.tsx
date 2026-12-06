import { useState, type ReactNode } from "react";
import { useI18n } from "../../../i18n";
import { globalPanelLabels } from "../../../i18n/retouchSidebar";
import { isColorNeutral, isCurveNeutral, isLevelsNeutral, resetSection, CURVE_CHANNELS, LEVELS_CHANNELS, type RecipeSection } from "../../../lib/retouch/recipe";
import { filterActive } from "../../../lib/retouch/filterRecipe";
import { isCalibrationNeutral, isToningNeutral, makeDefaultGrade } from "../../../lib/retouch/gradeRecipe";
import { HistogramView } from "./HistogramView";
import { RetouchColorTab } from "./RetouchColorTab";
import { RetouchFilterTab } from "./RetouchFilterTab";
import { RetouchLevelsTab } from "./RetouchLevelsTab";
import { RetouchCurvesTab } from "./RetouchCurvesTab";
import { RetouchGradeTab } from "./RetouchGradeTab";
import { RetouchSection } from "./RetouchSection";
import type { RetouchController, RetouchTab } from "./useCanvasRetouch";

type GroupId = "color" | "filter" | "levels" | "curves";

export function RetouchGlobalPanel({ retouch }: { readonly retouch: RetouchController }) {
  const { t, locale } = useI18n();
  const labels = globalPanelLabels(locale);
  const [opened, setOpened] = useState<Partial<Record<GroupId, boolean>>>({ color: true });
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const section = (id: GroupId, title: string, active: boolean, children: ReactNode) => <RetouchSection title={title}
    open={Boolean(opened[id])} active={active} disabled={retouch.applying}
    resetLabel={t("canvas.retouch.groupReset", { group: title })}
    onReset={() => retouch.setRecipe((current) => resetSection(current, id satisfies RecipeSection))}
    onToggle={() => {
      setOpened((current) => ({ ...current, [id]: !current[id] }));
      retouch.setTab(id);
      retouch.setPickMode(null);
    }}>{children}</RetouchSection>;
  const controls = (tab: RetouchTab, content: ReactNode) => {
    const activate = () => {
      if (retouch.tab !== tab) {
        retouch.setPickMode(null);
        retouch.setGradeRange(null);
      }
      retouch.setTab(tab);
    };
    return <div onFocusCapture={activate} onPointerDownCapture={activate}>{content}</div>;
  };
  return <>
    <details className="canvas-retouch__group">
      <summary className="canvas-retouch__group-toggle">{t("canvas.retouch.histogramAria")}</summary>
      <HistogramView histogram={retouch.histogram} channel="rgb" label={t("canvas.retouch.histogramAria")} />
    </details>
    {section("filter", labels.groups[1], filterActive(retouch.recipe.filter), controls("filter", <RetouchFilterTab retouch={retouch} />))}
    {section("color", labels.groups[2], !isColorNeutral(retouch.recipe.color), controls("color", <RetouchColorTab retouch={retouch} />))}
    {section("levels", labels.groups[3], LEVELS_CHANNELS.some((channel) => !isLevelsNeutral(retouch.recipe.levels[channel])),
      controls("levels", <RetouchLevelsTab retouch={retouch} />))}
    {section("curves", labels.groups[4], CURVE_CHANNELS.some((channel) => !isCurveNeutral(retouch.recipe.curves[channel])),
      controls("curves", <RetouchCurvesTab retouch={retouch} />))}
    {controls("grade", <RetouchGradeTab retouch={retouch} sections={["hsl", "grading", "selective"]} />)}
    <RetouchSection title={labels.groups[12]} open={correctionOpen} disabled={retouch.applying}
      active={!isCalibrationNeutral(retouch.recipe.grade) || !isToningNeutral(retouch.recipe.grade)}
      resetLabel={t("canvas.retouch.groupReset", { group: labels.groups[12] })}
      onToggle={() => setCorrectionOpen((current) => !current)} onReset={() => retouch.setRecipe((current) => {
        const defaults = makeDefaultGrade();
        return { ...current, grade: { ...current.grade, calibration: defaults.calibration, toning: defaults.toning } };
      })}>
      {controls("grade", <RetouchGradeTab retouch={retouch} sections={["calibration", "toning"]} />)}
    </RetouchSection>
  </>;
}
