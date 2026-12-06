import type { StepDecision } from "../../lib/api-runs";
import type { ReviewSubject } from "../../lib/reviewHold";
import { respondToReviewImpl } from "../../store/storeReview";
import { useFormRunStore } from "../../store/formRunState";
import { useAppStore } from "../../store/useAppStore";

/**
 * The two answers a review step takes, bound to the store: "continue" asks what the rest of the run will send and may cost, "stop"
 * asks what it skips, and each posts once. `busy` is true while the question is open or the answer is on its way.
 */
export function useReviewActions(): { respond: (subject: ReviewSubject, decision: StepDecision) => void; isBusy: (subject: ReviewSubject) => boolean } {
  const responding = useFormRunStore((state) => state.responding);
  return {
    respond: (subject, decision) => { void respondToReviewImpl(subject, decision, useAppStore.getState); },
    isBusy: (subject) => responding.includes(subject.key),
  };
}
