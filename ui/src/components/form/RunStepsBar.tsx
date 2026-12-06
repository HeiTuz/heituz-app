import { useI18n } from "../../i18n";
import { runIsMoving } from "../../lib/nodeRunPlan";
import { chargeLabel, stateLabel, stepLabel } from "../../lib/runStepsLabels";
import { reviewSubjectOf } from "../../lib/reviewHold";
import { runStepRows, type RunStepRow } from "../../lib/runStepsModel";
import { useFormRunStore } from "../../store/formRunState";
import { ReviewItemRow } from "../hold/ReviewRow";
import { RunCreditLine } from "./RunCreditLine";

/**
 * The steps of the form's run (refine the prompt, make the image, and a review when the run has one) with where each one is, and once
 * it has settled what it used. A run that waits at its review step says so and offers "continue" and "stop"; a run the app restarted on
 * says its review was canceled. Reads the run this window follows; nothing here sends anything but those two answers, and they ask
 * first. A step in doubt says to check whether it was billed, never "0". A run that has ended can be put away by hand (`onDismiss`);
 * the create screen also puts it away when the form changes (`useDismissEndedRunOnFormChange`), so the bar does not keep speaking
 * of a request the form no longer describes. What a credit step is estimated to have used is not on its row: the line under the rows says it once, with the balance (`RunCreditLine`).
 */

function StepItem({ row }: { row: RunStepRow }) {
  const { t } = useI18n();
  return (
    <li className="run-steps__step" data-step={row.id} data-state={row.state}>
      <span className="run-steps__name">{stepLabel(t, row.id)}</span>
      <span className="run-steps__state">{stateLabel(t, row.state)}</span>
      {row.charge && row.charge.kind !== "creditsEstimated" ? <span className="run-steps__charge" data-charge={row.charge.kind}>{chargeLabel(t, row.charge)}</span> : null}
      {row.refinedPrompt ? (
        <details className="run-steps__refined">
          <summary>{t("runSteps.showRefined")}</summary>
          <p>{row.refinedPrompt}</p>
        </details>
      ) : null}
    </li>
  );
}

export function RunStepsBar({ onDismiss }: { onDismiss?: () => void } = {}) {
  const { t } = useI18n();
  const run = useFormRunStore((state) => state.run);
  if (!run) return null;
  const review = reviewSubjectOf(run);
  return (
    <section className="run-steps" aria-label={t("runSteps.title")}>
      <div className="run-steps__body">
        <ol className="run-steps__list" aria-live="polite">
          {runStepRows(run).map((row) => <StepItem key={row.id} row={row} />)}
        </ol>
        <RunCreditLine run={run} />
        {review ? <ul className="run-steps__review"><ReviewItemRow subject={review} variant="compact" showPrompt={false} /></ul> : null}
      </div>
      {runIsMoving(run) || !onDismiss ? null : (
        <button type="button" className="run-steps__dismiss" onClick={onDismiss} aria-label={t("runSteps.dismiss")} title={t("runSteps.dismiss")}>×</button>
      )}
    </section>
  );
}
