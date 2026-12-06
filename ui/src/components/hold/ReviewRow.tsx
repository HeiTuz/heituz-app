import { useI18n } from "../../i18n";
import type { StepDecision } from "../../lib/api-runs";
import type { ReviewSubject } from "../../lib/reviewHold";
import { StatusMark } from "../ui";
import { useReviewActions } from "./useReviewActions";

/**
 * One run that waits for the user's decision at a review step, as every screen shows it: the state ("waiting for a check"), what
 * is asked ("look at the result and choose whether to go on"), and the two answers. Nothing was sent for the step and nothing runs
 * while it waits. While a question is open or an answer is on its way both buttons are off. A run the app restarted on has no answer
 * left to give: it says the review was canceled and that the work must be planned again, and offers nothing to press.
 */

export interface ReviewRowProps {
  readonly subject: ReviewSubject;
  readonly variant: "compact" | "full";
  /** Whether the row names the request by its prompt. The step bar already speaks of one request. */
  readonly showPrompt?: boolean;
  readonly busy: boolean;
  readonly onRespond: (decision: StepDecision) => void;
}

export function ReviewRow({ subject, variant, showPrompt = true, busy, onRespond }: ReviewRowProps) {
  const { t } = useI18n();
  const prompt = (subject.prompt ?? "").trim().replace(/\s+/g, " ");
  const restarted = subject.restarted;
  return (
    <li className={`hold-row hold-row--${variant} review-row`} data-state={restarted ? "restarted" : "awaiting"} data-review={subject.stepId}>
      {showPrompt ? (
        <span className="hold-row__prompt" title={prompt || undefined}>
          {prompt ? (prompt.length > 60 ? `${prompt.slice(0, 60)}...` : prompt) : t("hold.noPrompt")}
        </span>
      ) : null}
      <StatusMark tone={restarted ? "stalled" : "info"} label={t(restarted ? "runSteps.state.canceled" : "runSteps.state.awaiting")} live="polite" className="hold-row__status review-row__status" />
      <p className="review-row__text">{t(restarted ? "review.restarted" : "review.prompt")}</p>
      {restarted ? null : (
        <span className="hold-row__actions">
          <button type="button" className="hold-row__action" disabled={busy} onClick={() => onRespond("approve")}>{t("review.continue")}</button>
          <button type="button" className="hold-row__action" disabled={busy} onClick={() => onRespond("reject")}>{t("review.stop")}</button>
        </span>
      )}
    </li>
  );
}

/** The row bound to the store's answers. */
export function ReviewItemRow({ subject, variant, showPrompt }: { subject: ReviewSubject; variant: "compact" | "full"; showPrompt?: boolean }) {
  const { respond, isBusy } = useReviewActions();
  return <ReviewRow subject={subject} variant={variant} {...(showPrompt === undefined ? {} : { showPrompt })} busy={isBusy(subject)} onRespond={(decision) => respond(subject, decision)} />;
}
