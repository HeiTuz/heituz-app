import { useI18n } from "../../i18n";
import { uiCreditText } from "../../i18n/uiCredit";
import type { Locale } from "../../i18n/locale";
import type { PlanDialogModel, PlanDialogOutcome } from "../../lib/runPlanDialogModel";
import { presentationOf } from "../../lib/runPlanPresentation";
import { planSummaryText } from "../../lib/runPlanSummary";
import { Collapsible, CheckboxInput } from "../ui";
import { CreditsBlocked } from "./CreditsBlocked";
import { DialogActions } from "./DialogActions";
import { PaymentStatus } from "./PaymentStatus";
import { PlanFirstCreate } from "./PlanFirstCreate";
import { AccountOffline, AmountLines, Details, ProvisionalAck, Rows, Totals, type Translate } from "./PlanParts";
import { usePlanState, type PaymentPhase } from "./usePlanState";

/**
 * The plan variant of the confirmation: what the run will use, said first, then what will run. A plan at one firm credit price is drawn short
 * (the amount in the title and on the button, the balance before and after, the table folded under "Details"); every other plan lists its steps.
 * The two drawings differ only in what is shown: what a yes sends back is the plan's own (`planOutcome`), so the short one cannot confirm what the
 * full one would not. The confirm button is the approval of the amount (and, for credits at a firm price, of the ceiling the server compares:
 * there is no field to type another); "don't ask again" exists only for one subscription image. Focus starts on "cancel" so a habitual Enter never runs a plan.
 */

export interface PlanContentProps {
  readonly model: PlanDialogModel;
  readonly onSettle: (ok: boolean, outcome?: PlanDialogOutcome) => void;
  /** `continue`: the plan is what is left of a run that waited at a review step; the confirm button says so and the title is the caller's. */
  readonly mode?: "continue";
  /** Shown instead of "run" when the plan is held by a request in doubt; opens the list of what needs a check. */
  readonly onOpenHolds?: (() => void) | undefined;
}

/** The confirm button's words: the amount where there is one (a firm price, or "from" for a start), "continue" after a payment, else the steps. */
function confirmLabel(t: Translate, locale: Locale, model: PlanDialogModel, mode: PlanContentProps["mode"], payment: PaymentPhase): string {
  if (mode === "continue") return t("review.continue");
  const n = model.totals.credits;
  if (!model.spendsCredits || n <= 0) return t("runPlan.run", { n: model.counts.run });
  if (payment === "resumed") return uiCreditText(locale, model.provisional ? "resumeConfirmFrom" : "resumeConfirm", { n });
  return uiCreditText(locale, model.provisional ? "provisionalConfirm" : model.totals.creditsUpperBound ? "compactConfirmUpTo" : "compactConfirm", { n });
}

/** Everything the short drawing folds away, and what the full one lists after the amount. */
function PlanDetails({ model, t, compact }: { model: PlanDialogModel; t: Translate; compact: boolean }) {
  const { run, reuse, unchanged } = model.counts;
  const lines = (
    <>
      <p id="run-plan-counts" className="run-plan__counts">{t("nodeRun.confirmCounts", { run, reuse, unchanged })}</p>
      <Rows model={model} t={t} />
      <Totals model={model} t={t} />
      {model.lead !== null ? <p className="run-plan__warning">{t("nodeRun.confirmWarn")}</p> : null}
      <Details model={model} t={t} />
    </>
  );
  return compact ? <Collapsible className="run-plan__more" trigger={<DetailsLabel />} defaultIsOpen={false}><div className="run-plan__folded">{lines}</div></Collapsible> : lines;
}

function DetailsLabel() {
  const { locale } = useI18n();
  return <span>{uiCreditText(locale, "details")}</span>;
}

/** A plan held by a request in doubt has nothing to confirm: its one other answer takes the person to the list of what needs a check. */
function holdsExit(t: Translate, onOpenHolds: PlanContentProps["onOpenHolds"], onSettle: PlanContentProps["onSettle"]) {
  return onOpenHolds ? { label: t("runPlan.openHolds"), onClick: () => { onSettle(false); onOpenHolds(); } } : null;
}

export function PlanContent({ model: asked, onSettle, onOpenHolds, mode }: PlanContentProps) {
  const { t, locale } = useI18n();
  const state = usePlanState(asked);
  const { model, outcome, payment } = state;
  const compact = mode !== "continue" && (model.presentation ?? presentationOf(model)) === "compact";
  const summary = planSummaryText(t, model);
  const blocked = model.blocked !== null;
  const reasonShown = model.provisional && !state.ack && !blocked;
  const confirm = model.blocked === "held" ? holdsExit(t, onOpenHolds, onSettle) : blocked ? null : {
    label: confirmLabel(t, locale, model, mode, payment), disabled: outcome === null, cap: outcome?.spendCap ?? null,
    // The numbers next to the run button of a full drawing, so the last thing before a yes says what it sends; the short one says it on the button.
    ...(compact ? {} : { title: summary, describedBy: reasonShown ? "run-plan-reason" : "run-plan-summary" }),
    onClick: () => { if (outcome) onSettle(true, outcome); },
  };
  return (
    <>
      <div id="run-plan-body" className="run-plan__body" data-presentation={compact ? "compact" : "full"}>
        {model.notice === "changed" ? <p className="run-plan__lead" role="status">{t("runPlan.changed")}</p> : null}
        {mode === "continue" ? <p className="run-plan__lead">{t("runPlan.continueRemaining")}</p> : null}
        {model.lead ? <p className="run-plan__lead">{t(model.lead === "dirty" ? "nodeRun.confirmTitleDirty" : "nodeRun.confirmTitleUpstream")}</p> : null}
        <AmountLines model={model} compact={compact} />
        <PlanFirstCreate model={model} mode={mode} onSettle={onSettle} />
        {model.blocked === "credits-unpriced" ? <p className="run-plan__blocked" role="alert">{t("runPlan.blockedCredits")}</p> : null}
        {model.blocked === "held" ? <p className="run-plan__blocked" role="alert">{t("runPlan.blockedHeld")}</p> : null}
        <AccountOffline model={model} onSettle={onSettle} t={t} />
        <CreditsBlocked model={model} onSettle={onSettle} onChange={state.setModel} onPaying={state.startPayment} t={t} />
        <PaymentStatus phase={payment} recheck={state.recheck} t={t} />
        {model.provisional && !blocked ? <ProvisionalAck ack={state.ack} onAck={state.setAck} reasonId="run-plan-reason" /> : null}
        <PlanDetails model={model} t={t} compact={compact} />
        {model.allowDontAsk ? (
          <div className="run-plan__dont-ask">
            <CheckboxInput label={t("runPlan.dontAsk")} value={state.dontAsk} onChange={state.setDontAsk} />
          </div>
        ) : null}
      </div>
      <DialogActions
        onCancel={() => onSettle(false)} confirm={confirm}
        lead={compact ? null : <p id="run-plan-summary" className="run-plan__summary">{summary}</p>}
      />
      {reasonShown ? <p id="run-plan-reason" className="run-plan__reason">{uiCreditText(locale, "provisionalReason")}</p> : null}
    </>
  );
}
