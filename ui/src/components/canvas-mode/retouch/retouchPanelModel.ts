import type { RetouchController, RetouchTab } from "./useCanvasRetouch";
import { resetSection } from "../../../lib/retouch/recipe";
import type { RetouchRecipe } from "../../../lib/retouch/recipe";

export type RetouchPanelId = "color" | "locals" | "portrait";

export const COLOR_PANEL_TABS = ["color", "grade", "filter", "levels", "curves"] as const satisfies readonly RetouchTab[];

export type RetouchGradeSection = "hsl" | "grading" | "selective" | "calibration" | "toning";

export const GRADE_SECTION_ORDER: readonly RetouchGradeSection[] = ["hsl", "grading", "selective", "calibration", "toning"];

export function panelOfTab(tab: RetouchTab): RetouchPanelId {
  return tab === "locals" ? "locals" : tab === "portrait" ? "portrait" : "color";
}

export function resetPanelRecipe(current: RetouchRecipe, panel: RetouchPanelId): RetouchRecipe {
  if (panel === "portrait") {
    return resetSection(resetSection(resetSection(resetSection(current, "face"), "skin"), "body"), "brush");
  }
  if (panel === "locals") {
    return resetSection(current, "locals");
  }
  let next = current;
  for (const tab of COLOR_PANEL_TABS) next = resetSection(next, tab);
  return next;
}

export function resetPanelSections(retouch: RetouchController, panel: RetouchPanelId): void {
  retouch.setRecipe((current) => resetPanelRecipe(current, panel));
}
