import { useI18n } from "../../i18n";
import { uiCreditText } from "../../i18n/uiCredit";
import { CreditRereadButton } from "../settings/CreditAccount";
import { StatusNote } from "../ui";
import type { Translate } from "./PlanParts";
import type { PaymentPhase } from "./usePlanState";

/**
 * What the dialog says after the payment page was opened from it: that it is checking the payment (and how it will know, and a button to look
 * again by hand), then that the payment is confirmed and the plan can go on. Nothing here is a timer: the credits are read again when the person
 * comes back to the window (`usePlanState`).
 */
export function PaymentStatus({ phase, recheck, t }: { phase: PaymentPhase; recheck: () => Promise<void>; t: Translate }) {
  const { locale } = useI18n();
  if (phase === "idle") return null;
  if (phase === "resumed") {
    return <StatusNote tone="done" data-payment="resumed">{uiCreditText(locale, "resumeReady")}</StatusNote>;
  }
  return (
    <StatusNote tone="progress" title={uiCreditText(locale, "paying")} data-payment="waiting" live="polite">
      <p>{uiCreditText(locale, "payingHint")}</p>
      <div className="run-plan__exits"><CreditRereadButton t={t} look="modal" read={recheck} /></div>
    </StatusNote>
  );
}
