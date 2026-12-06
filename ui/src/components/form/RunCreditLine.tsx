import { useEffect, useState } from "react";
import type { RunView } from "../../../../shared/run/view";
import { refreshCreditPlan, useCreditPlan } from "../../hooks/useCreditPlan";
import { useI18n } from "../../i18n";
import { uiCreditText } from "../../i18n/uiCredit";
import { runIsMoving } from "../../lib/nodeRunPlan";
import { runCreditOutcome } from "../../lib/runStepsModel";

/**
 * The balance of a read made after the run `requestId` ended: `undefined` until that read has answered (the balance shown is never the one from before the
 * run), null when it answered but gave no balance (the read failed, or the account has none).
 */
function useSettledBalance(requestId: string, settled: boolean): number | null | undefined {
  const answer = useCreditPlan();
  const [readFor, setReadFor] = useState<string | null>(null);
  useEffect(() => {
    if (!settled) return;
    let live = true;
    void refreshCreditPlan().then(() => { if (live) setReadFor(requestId); });
    return () => { live = false; };
  }, [requestId, settled]);
  if (readFor !== requestId) return undefined;
  return answer?.state === "ready" || answer?.state === "ready-beta" ? answer.view.balance.available : null;
}

/**
 * The one line after a run that spent credits (plan v2 C6): "about N credits used (estimated) · balance M", where M is the balance of a read made when the
 * run ended; "may be on temporary hold" for a credit step in doubt. A step that failed, was skipped or ran on the user's own account says nothing about
 * cost, and the line waits for the new balance instead of showing the old one (a read that gives none says the estimate alone). It sits in the step bar, where the run is, and takes the step's own
 * estimate off the step row, so the cost is said once.
 */
export function RunCreditLine({ run }: { run: RunView }) {
  const { locale } = useI18n();
  const outcome = !runIsMoving(run) ? runCreditOutcome(run) : null;
  const balance = useSettledBalance(run.requestId, outcome !== null);
  if (outcome === null || balance === undefined) return null;
  // No balance to state: the estimate alone for a run that used credits, nothing for one that may be on hold (its sentence is about the balance).
  if (balance === null && outcome.kind === "held") return null;
  const text = balance === null ? uiCreditText(locale, "stepCredits", { n: outcome.kind === "used" ? outcome.n : 0 })
    : outcome.kind === "used" ? uiCreditText(locale, "afterRun", { n: outcome.n, m: balance }) : uiCreditText(locale, "afterRunHeld", { m: balance });
  return <p className="run-steps__credit" data-after-run={outcome.kind} role="status">{text}</p>;
}
