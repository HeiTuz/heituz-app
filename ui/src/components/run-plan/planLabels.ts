import type { PlanRowAction, PlanRowKind } from "../../lib/runPlanDialogModel";

/** One literal key per case, so the dictionary contract sees every key the plan table uses. */
type Translate = (key: string) => string;

export type PlanColumn = "step" | "kind" | "lane" | "action" | "estimate";
export const PLAN_COLUMNS: readonly PlanColumn[] = ["step", "kind", "lane", "action", "estimate"];

export function columnLabel(t: Translate, column: PlanColumn): string {
  switch (column) {
    case "step": return t("runPlan.col.step");
    case "kind": return t("runPlan.col.kind");
    case "lane": return t("runPlan.col.lane");
    case "action": return t("runPlan.col.action");
    case "estimate": return t("runPlan.col.estimate");
  }
}

export function kindLabel(t: Translate, kind: PlanRowKind): string {
  switch (kind) {
    case "mpw": return t("runPlan.kind.mpw");
    case "image": return t("runPlan.kind.image");
    case "review": return t("runPlan.kind.review");
  }
}

export function actionLabel(t: Translate, action: PlanRowAction): string {
  switch (action) {
    case "run": return t("runPlan.action.run");
    case "reuse": return t("runPlan.action.reuse");
    case "unchanged": return t("runPlan.action.unchanged");
    case "held": return t("runPlan.action.held");
  }
}
