import { useEffect, useState } from "react";
import { refreshCreditPlan, useCreditPlan } from "../../hooks/useCreditPlan";
import { useCreditPrice } from "../../hooks/useFormQuote";
import { useI18n } from "../../i18n";
import { uiCreditText } from "../../i18n/uiCredit";
import { costLineText, subscriptionCountText } from "../../lib/costLine";
import { runIsMoving } from "../../lib/nodeRunPlan";
import { runCreditOutcome } from "../../lib/runStepsModel";
import { useFormRunStore } from "../../store/formRunState";
import { CloudLoginButton } from "../settings/CreditAccount";
import { Button, InfoTip } from "../ui";
import { useCostLine } from "./useCostLine";

/**
 * The cost line above the generate button, before anything is sent. It says who pays from the selected model's capability: the user's own account
 * says it uses the account's limit and no credits (never "free"), on a line that is always in view; a credit model in an answered state says "about N
 * credits · balance M" from the server's read-only quote, or "from about N" when the quote is not to be had and only the model's price hint is. The
 * quote never confirms anything: the run asks the server for a plan, and the plan dialog is what the user confirms. A credit state that is not yet an
 * answer says what it is, and a signed-out one carries the one sign-in right here; a credit read that failed is a button that reads again.
 * Right after a run, the line under it says what the run used and the balance of a read made when it finished.
 */

/** The balance of a read made after the run `requestId` ended: null until that read has answered (the balance shown is never the one from before the run). */
function useSettledBalance(requestId: string | null, settled: boolean): number | null {
  const answer = useCreditPlan();
  const [readFor, setReadFor] = useState<string | null>(null);
  useEffect(() => {
    if (requestId === null || !settled) return;
    let live = true;
    void refreshCreditPlan().then(() => { if (live) setReadFor(requestId); });
    return () => { live = false; };
  }, [requestId, settled]);
  if (readFor !== requestId || (answer?.state !== "ready" && answer?.state !== "ready-beta")) return null;
  return answer.view.balance.available;
}

/** What the run that just ended used, in credits, with the balance read when it ended. Nothing for a run on the user's own account or a step that failed. */
function AfterRunLine() {
  const { locale } = useI18n();
  const run = useFormRunStore((state) => state.run);
  const outcome = run !== null && !runIsMoving(run) ? runCreditOutcome(run) : null;
  const balance = useSettledBalance(run?.requestId ?? null, outcome !== null);
  if (outcome === null || balance === null) return null;
  const text = outcome.kind === "used" ? uiCreditText(locale, "afterRun", { n: outcome.n, m: balance }) : uiCreditText(locale, "afterRunHeld", { m: balance });
  return <div className="cost-line__after" data-after-run={outcome.kind} role="status">{text}</div>;
}

export function CostLine() {
  const { t, locale } = useI18n();
  const base = useCostLine();
  // A credit model in an answered state states its price: the quote's, or the model's hint as a start (hooks/useFormQuote.ts).
  const price = useCreditPrice(base.kind === "credits");
  const view = base.kind === "credits" ? { ...base, price } : base;
  const text = costLineText(t, view);
  const basis = view.kind === "credits" ? (view.price?.basis ?? "none") : undefined;
  return (
    <>
      <div className="cost-line" data-cost={view.kind} {...(view.kind === "creditsState" ? { "data-credit-state": view.state } : {})} {...(basis ? { "data-price": basis } : {})}>
        {view.kind === "creditsState" && view.state === "error"
          ? <Button variant="secondary" size="sm" className="cost-line__text" onClick={() => { void refreshCreditPlan(); }}>{text}</Button>
          : <span className="cost-line__text">{text}</span>}
        {view.kind === "subscription" ? <InfoTip label={text} describedById="subscription-cost-note">{`${subscriptionCountText(t, view)} · ${t("cost.line.subscriptionNote")}`}</InfoTip> : null}
        {view.kind === "credits" ? <InfoTip label={t("cost.line.credits")}>{t("cost.line.creditsHelp")}</InfoTip> : null}
      </div>
      {view.kind === "creditsState" && view.state === "signedOut" ? (
        <div className="cost-line__login"><CloudLoginButton t={t} label={uiCreditText(locale, "loginInline")} /></div>
      ) : null}
      <AfterRunLine />
    </>
  );
}
