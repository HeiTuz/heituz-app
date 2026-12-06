import { useState } from "react";
import { readCreditContext, useCreditPlan } from "../../hooks/useCreditPlan";
import { useI18n } from "../../i18n";
import { uiCreditText } from "../../i18n/uiCredit";
import { localDateOf, openPlanPage, type PlanPageRequest } from "../../lib/creditPlan";
import { accountIdOf } from "../../lib/creditPlanModel";
import { BETA_CONTACT_URL } from "../../lib/betaContact";
import { openCloudConsent } from "../../lib/cloudConsentPrompt";
import type { PlanPageResult } from "../../lib/planPageOpen";
import { useRunCap } from "../../lib/runCreditCap";
import { withCreditContext, type PlanDialogModel, type PlanDialogOutcome } from "../../lib/runPlanDialogModel";
import { openAccountSettings } from "../../lib/settingsFocus";
import { CloudLoginButton, CreditRereadButton, CopyAccountIdButton } from "../settings/CreditAccount";
import { PlanPageNotice } from "../settings/PlanPageNotice";
import { Button } from "../ui";

type Translate = (key: string, vars?: Record<string, string | number>) => string;
type Settle = (ok: boolean, outcome?: PlanDialogOutcome) => void;

/**
 * Opens the web payment page from inside the dialog. The dialog stays: the person comes back to the same plan, which reads the credits again and
 * offers to go on (`usePaymentReturn`). `onPaying` is told once a window may be open (it opened, or the address is offered because nothing came back
 * to say); a page that could not be opened for sure is only said, with the address when there is one.
 */
function useExitOpener(onPaying: () => void) {
  const [result, setResult] = useState<PlanPageResult | null>(null);
  const open = (request: PlanPageRequest) => {
    setResult(null);
    void openPlanPage(request).then((outcome) => {
      if (outcome.kind !== "failed") onPaying();
      if (outcome.kind !== "opened") setResult(outcome);
    });
  };
  return { open, result };
}

/** The two ways out of "not enough" (decision 20), straight to the web payment page. The plan block of the settings stays as the third. */
function ShortfallExits({ model, open, t }: { model: PlanDialogModel; open: (request: PlanPageRequest) => void; t: Translate }) {
  const exits = model.shortfall?.balance.exits;
  if (!exits || (!exits.addCredits && !exits.upgradePlanId)) return null;
  return (
    <>
      {exits.addCredits ? <Button variant="primary" size="md" data-credit-exit="addon" onClick={() => open({ intent: "addon" })}>{t("credits.addCredits")}</Button> : null}
      {exits.upgradePlanId ? <Button variant="secondary" size="md" data-credit-exit="upgrade" onClick={() => open({ intent: "change", planId: exits.upgradePlanId! })}>{t("credits.upgradePlan")}</Button> : null}
    </>
  );
}

function BlockedLine({ model, t }: { model: PlanDialogModel; t: Translate }) {
  const { shortfall, overRunCap, blocked } = model;
  if (blocked === "noPlan") return <p>{t("credits.noPlan")}</p>;
  if (blocked === "insufficientCredits" && shortfall) return <p>{t("credits.insufficient", { need: shortfall.need, have: shortfall.have })}</p>;
  if (blocked === "overRunCap" && overRunCap) return <p>{t("credits.overRunCap", { need: overRunCap.need, cap: overRunCap.cap })}</p>;
  return null;
}

/**
 * Nothing can be bought in the beta: the dialog says who grants credits, and offers the user's own account and the block with the account id.
 * Not registered for the beta (`creditBetaRequired`) is the same exit with the id to copy and, when an address is named (`BETA_CONTACT_URL`), the way to apply.
 */
function BetaExits({ onSettle, t }: { onSettle: Settle; t: Translate }) {
  return (
    <>
      <p>{t("credits.beta.exit")}</p>
      <div className="run-plan__exits">
        <Button variant="primary" size="md" onClick={() => { onSettle(false); openAccountSettings("connections"); }}>{t("runPlan.openConnections")}</Button>
        <Button variant="secondary" size="md" onClick={() => { onSettle(false); openAccountSettings("plan"); }}>{t("credits.viewCredits")}</Button>
      </div>
    </>
  );
}

/** Registered users only: the account id to copy, the address to apply at when one is named, and the person's own account as the way on. */
function BetaRequired({ onSettle, t }: { onSettle: Settle; t: Translate }) {
  const { locale } = useI18n();
  const accountId = accountIdOf(useCreditPlan());
  return (
    <div className="run-plan__blocked" role="alert" data-credit-block="creditBetaRequired">
      <p>{t("model.betaRegisteredOnly")}</p>
      <p>{uiCreditText(locale, "betaCopyHint")}</p>
      <div className="run-plan__exits">
        {BETA_CONTACT_URL ? <Button variant="primary" size="md" data-beta-apply onClick={() => { window.open(BETA_CONTACT_URL ?? "", "_blank", "noopener"); }}>{uiCreditText(locale, "betaApply")}</Button> : null}
        {accountId ? <CopyAccountIdButton accountId={accountId} t={t} look="modal" /> : null}
        <Button variant="secondary" size="md" onClick={() => { onSettle(false); openAccountSettings("connections"); }}>{t("runPlan.openConnections")}</Button>
      </div>
    </div>
  );
}

/** The terms changed and need agreeing to again: the reason and the way to the consent sheet only. The dialog closes and sends nothing; the agreement is the person's own act in the sheet. */
function ConsentRequired({ onSettle, t }: { onSettle: Settle; t: Translate }) {
  return (
    <div className="run-plan__blocked" role="alert" data-credit-block="consentRequired">
      <p>{t("credits.consent.renewTitle")}</p>
      <p>{t("credits.consent.renewBody")}</p>
      <div className="run-plan__exits">
        <Button variant="primary" size="md" data-credit-exit="consent" onClick={() => { onSettle(false); openCloudConsent(); }}>{t("credits.consent.renewOpen")}</Button>
      </div>
    </div>
  );
}

/** Not signed in, or the state could not be read: the way out is here, and a success puts the same plan to the new answer. */
function ReadBlocked({ model, onChange, t }: { model: PlanDialogModel; onChange: (model: PlanDialogModel) => void; t: Translate }) {
  const verdict = () => readCreditContext().then((context) => onChange(withCreditContext(model, context)));
  return (
    <div className="run-plan__blocked" role="alert" data-credit-block={model.blocked}>
      {model.blocked === "signInRequired" ? (
        <>
          <p>{t("credits.signedOut")}</p>
          <CloudLoginButton t={t} look="modal" onDone={() => { void verdict(); }} />
        </>
      ) : (
        <>
          <p>{t("credits.unknownBlock")}</p>
          <div className="run-plan__exits"><CreditRereadButton t={t} look="modal" read={verdict} /></div>
        </>
      )}
    </div>
  );
}

/** The run is over the ceiling the user set for one run: raise it to what this run needs (kept on this device) and look at the same plan again. */
function RaiseCap({ model, onChange, locale }: { model: PlanDialogModel; onChange: (model: PlanDialogModel) => void; locale: Parameters<typeof uiCreditText>[0] }) {
  const need = model.overRunCap?.need;
  if (need === undefined) return null;
  const raise = () => {
    useRunCap.getState().set(need);
    void readCreditContext().then((context) => onChange(withCreditContext(model, context)));
  };
  return <Button variant="primary" size="md" data-credit-exit="raise-cap" onClick={raise}>{uiCreditText(locale, "raiseCap", { n: need })}</Button>;
}

export interface CreditsBlockedProps {
  readonly model: PlanDialogModel;
  readonly onSettle: Settle;
  readonly onChange: (model: PlanDialogModel) => void;
  /** A payment page may be open now: the dialog says it is checking the payment and reads the credits again when the person comes back. */
  readonly onPaying: () => void;
  readonly t: Translate;
}

/** Why a plan that spends credits cannot start, and the ways out that are true for this user. */
export function CreditsBlocked({ model, onSettle, onChange, onPaying, t }: CreditsBlockedProps) {
  const { locale } = useI18n();
  const { shortfall, blocked } = model;
  const { open, result } = useExitOpener(onPaying);
  if (blocked === "creditSoon") return <div className="run-plan__blocked" role="alert" data-credit-block={blocked}><p>{t("model.soon")}</p></div>;
  if (blocked === "creditBetaRequired") return <BetaRequired onSettle={onSettle} t={t} />;
  if (blocked === "consentRequired") return <ConsentRequired onSettle={onSettle} t={t} />;
  if (blocked === "signInRequired" || blocked === "creditsUnknown") return <ReadBlocked model={model} onChange={onChange} t={t} />;
  if (blocked !== "noPlan" && blocked !== "insufficientCredits" && blocked !== "overRunCap") return null;
  const plan = shortfall?.balance.plan ?? null, expiry = shortfall?.balance.nextExpiry ?? null;
  const beta = blocked === "insufficientCredits" && shortfall?.balance.beta === true;
  return (
    <div className="run-plan__blocked" role="alert" data-credit-block={blocked}>
      <BlockedLine model={model} t={t} />
      {plan?.active && plan.nextGrantAt !== null ? <p>{t("credits.nextGrant", { date: localDateOf(plan.nextGrantAt) })}</p> : null}
      {expiry ? <p>{t("credits.expiring", { n: expiry.amount, date: localDateOf(expiry.at) })}</p> : null}
      {beta ? <BetaExits onSettle={onSettle} t={t} /> : (
        <div className="run-plan__exits">
          {blocked === "overRunCap" ? <RaiseCap model={model} onChange={onChange} locale={locale} /> : null}
          {blocked === "insufficientCredits" ? <ShortfallExits model={model} open={open} t={t} /> : null}
          <Button variant="secondary" size="md" onClick={() => { onSettle(false); openAccountSettings("plan"); }}>
            {blocked === "overRunCap" ? t("credits.openRunCap") : t("credits.viewPlans")}
          </Button>
        </div>
      )}
      {result ? <PlanPageNotice result={result} t={t} /> : null}
    </div>
  );
}
