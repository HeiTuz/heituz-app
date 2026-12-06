import { useI18n } from "../../i18n";
import type { ReviewDialogModel } from "../../lib/reviewDialogModel";
import { DialogActions } from "./DialogActions";
import { PlanContent } from "./PlanContent";

/**
 * The two questions asked before a review step is answered. "Continue" is the plan table for what is left of the run (PlanContent in
 * its continue mode: the same rows, totals and credit verdict, and a confirm button that stays off while the plan is blocked);
 * "stop" is one sentence and sends nothing. Focus starts on "cancel" in both, so a habitual Enter answers nothing.
 */

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export const reviewTitle = (t: Translate, model: ReviewDialogModel): string => t(model.decision === "approve" ? "runPlan.titleContinue" : "review.stopTitle");

interface ReviewContentProps {
  readonly model: ReviewDialogModel;
  readonly onSettle: (ok: boolean) => void;
  readonly onOpenHolds?: (() => void) | undefined;
}

function StopContent({ onSettle }: { onSettle: (ok: boolean) => void }) {
  const { t } = useI18n();
  return (
    <>
      <div id="run-plan-body" className="run-plan__body">
        <p className="run-plan__warning">{t("review.stopBody")}</p>
      </div>
      <DialogActions onCancel={() => onSettle(false)} confirm={{ label: t("review.stop"), onClick: () => onSettle(true) }} />
    </>
  );
}

export function ReviewContent({ model, onSettle, onOpenHolds }: ReviewContentProps) {
  if (model.decision === "approve" && model.plan) return <PlanContent key={model.plan.planHash} model={model.plan} mode="continue" onSettle={onSettle} onOpenHolds={onOpenHolds} />;
  return <StopContent onSettle={onSettle} />;
}
