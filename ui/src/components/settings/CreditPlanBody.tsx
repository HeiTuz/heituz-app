import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { uiCreditText } from "../../i18n/uiCredit";
import { useCreditPlan } from "../../hooks/useCreditPlan";
import { useLaneCatalog } from "../../hooks/useLaneCatalog";
import { localDateOf, localMomentOf, openPlanPage, type PlanPageRequest } from "../../lib/creditPlan";
import type { PlanPageResult } from "../../lib/planPageOpen";
import { PlanPageNotice } from "./PlanPageNotice";
import { CloudAccountRow, CloudLoginButton, CreditRereadButton } from "./CreditAccount";
import { CreditBetaPlan } from "./CreditBetaPlan";
import { parseRunCap, planScreenOf, runCapOf, sampleImagesOf, type PlanPhase, type PlanScreenReady } from "../../lib/creditPlanModel";
import type { CreditHint } from "../../../../shared/capability/creditHint";
import { Button, TextInput } from "../ui";
import { useRunCap } from "../../lib/runCreditCap";
import { planNameOf } from "../../../../shared/cloud/planName";
import type { PlanOption } from "../../../../shared/cloud/plans";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

function phaseTitle(t: Translate, phase: PlanPhase): string {
  switch (phase) {
    case "none": return t("credits.plan.title.none");
    case "pending": return t("credits.plan.title.pending");
    case "active": return t("credits.plan.title.active");
    case "pastDue": return t("credits.plan.title.pastDue");
    case "canceled": return t("credits.plan.title.canceled");
    case "expired": return t("credits.plan.title.expired");
  }
}

/** The local day and moment come from lib/creditPlan.ts, the same functions the plan dialog uses: one date for one fact. */
const dateOf = localDateOf;
const momentOf = localMomentOf;

/** Notices every state carries: credits stay inside HeiTuz, and a policy-refused request can still use credits (decision 21). */
function Notices({ t }: { t: Translate }) {
  return (
    <>
      <p>{t("credits.notice")}</p>
      <p>{t("credits.policyNotice")}</p>
    </>
  );
}

function priceFormat(locale: string, planOption: PlanOption): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency: "KRW", maximumFractionDigits: 0 }).format(planOption.priceKrw);
}

const planLine = (t: Translate, locale: string, option: PlanOption): string =>
  t("credits.plan.line", { plan: planNameOf(option, locale), grant: option.grantCredits, price: priceFormat(locale, option) });

/** What the phase says in a sentence under the plan line. */
function phaseNote(t: Translate, screen: PlanScreenReady): string | null {
  const when = (at: number | null) => (at === null ? "" : dateOf(at));
  switch (screen.phase) {
    case "pending": return t("credits.plan.pendingCard");
    case "pastDue": return t("credits.plan.pastDue", { date: when(screen.nextChargeAt) });
    case "canceled": return t("credits.plan.canceled", { date: when(screen.periodEnd) });
    case "expired": return t("credits.plan.expired");
    case "none": return t("credits.plan.none");
    case "active": return null;
  }
}

/** What a plan's credits make on a representative model, in the words of the price the server states (a firm price says "about", a start says "up to about"). */
function sampleLine(locale: Parameters<typeof uiCreditText>[0], option: PlanOption, hints: readonly CreditHint[]): string | null {
  const sample = sampleImagesOf(option.grantCredits, hints);
  return sample ? uiCreditText(locale, sample.basis === "firm" ? "planSample" : "planSampleFrom", { n: sample.n }) : null;
}

function PlanList({ screen, act, t, locale, hints }: { screen: PlanScreenReady; act: (request: PlanPageRequest) => void; t: Translate; locale: string; hints: readonly CreditHint[] }) {
  return (
    <ul className="credit-plan__list">
      {screen.plans.map((option) => {
        const sample = sampleLine(locale as Parameters<typeof uiCreditText>[0], option, hints);
        return (
          <li key={option.planId}>
            <span>{planLine(t, locale, option)}{sample ? <small className="credit-plan__sample" data-plan-sample>{sample}</small> : null}</span>
            <Button variant="primary" size="md" className="settings-btn" onClick={() => act({ intent: "subscribe", planId: option.planId })}
              label={t("credits.plan.subscribeAria", { plan: planNameOf(option, locale) })}>{t("credits.plan.subscribe")}</Button>
          </li>
        );
      })}
    </ul>
  );
}

function ActiveFacts({ screen, t, locale, hints }: { screen: PlanScreenReady; t: Translate; locale: string; hints: readonly CreditHint[] }) {
  const { balance } = screen;
  const sample = screen.plan ? sampleLine(locale as Parameters<typeof uiCreditText>[0], screen.plan, hints) : null;
  return (
    <>
      {screen.plan ? <p data-plan-line>{planLine(t, locale, screen.plan)}{sample ? <small className="credit-plan__sample" data-plan-sample>{sample}</small> : null}</p> : null}
      {screen.phase === "active" && screen.nextChargeAt !== null ? <p>{t("credits.plan.nextCharge", { date: dateOf(screen.nextChargeAt) })}</p> : null}
      {screen.cardLabel ? <p>{t("credits.plan.card", { card: screen.cardLabel })}</p> : null}
      {screen.pendingPlan ? <p data-plan-pending>{t("credits.plan.pendingChange", { plan: planNameOf(screen.pendingPlan, locale) })}</p> : null}
      <p>{t("credits.balance", { n: balance.available })}
        {balance.held > 0 ? <span> · {t("credits.held", { n: balance.held })}</span> : null}
      </p>
      {balance.nextExpiry ? <p>{t("credits.expiring", { n: balance.nextExpiry.amount,
        date: momentOf(balance.nextExpiry.at) })} · {t("credits.expiryMoment")}</p> : null}
    </>
  );
}

function ActionRow({ screen, act, t }: { screen: PlanScreenReady; act: (request: PlanPageRequest) => void; t: Translate }) {
  const { actions, plan } = screen;
  const button = (label: string, request: PlanPageRequest) => <Button variant="secondary" size="md" className="settings-btn" onClick={() => act(request)}>{label}</Button>;
  return (
    <div className="credit-plan__actions">
      {actions.reopenCheckout && plan ? button(t("credits.plan.reopen"), { intent: "subscribe", planId: plan.planId }) : null}
      {actions.replaceCard && plan ? button(t("credits.plan.replaceCard"), { intent: "subscribe", planId: plan.planId }) : null}
      {actions.change ? button(t("credits.plan.change"), { intent: "change", ...(screen.upgradePlan ? { planId: screen.upgradePlan.planId } : {}) }) : null}
      {actions.addCredits ? button(t("credits.addCredits"), { intent: "addon" }) : null}
      {actions.cancel ? button(t("credits.plan.cancel"), { intent: "cancel" }) : null}
      {actions.resume ? button(t("credits.plan.resume"), { intent: "resume" }) : null}
    </div>
  );
}

/** The per-run credit ceiling (decision 23): the user's number, or 10% of the monthly grant. Saved when the field is left or Enter is pressed. */
function RunCap({ t }: { t: Translate }) {
  const answer = useCreditPlan();
  const stored = useRunCap((state) => state.stored), setStored = useRunCap((state) => state.set);
  const view = runCapOf(stored, answer);
  const defaultLine = view.defaultCap === null ? t("credits.runCap.none")
    : t(view.defaultBasis === "beta" ? "credits.runCap.defaultBeta" : "credits.runCap.default", { n: view.defaultCap });
  const [text, setText] = useState(view.cap === null ? "" : String(view.cap));
  useEffect(() => { setText(view.cap === null ? "" : String(view.cap)); }, [view.cap]);
  const parsed = parseRunCap(text), invalid = text.trim() !== "" && parsed === null;
  const commit = () => {
    if (text.trim() === "") {
      setStored(null);
      setText(view.defaultCap === null ? "" : String(view.defaultCap));
    }
    else if (parsed !== null) setStored(parsed === view.defaultCap ? null : parsed);
  };
  return (
    <div className="credit-plan__cap">
      <span className="credit-plan__cap-field">
        <TextInput
          id="credit-run-cap" label={t("credits.runCap.label")} type="text" inputMode="numeric" autoComplete="off" value={text}
          status={invalid ? { type: "error", message: t("credits.runCap.invalid") } : undefined} aria-describedby="credit-run-cap-help" onChange={(event) => setText(event.target.value)} onBlur={commit}
          onKeyDown={(event) => { if (event.key === "Enter") commit(); }}
        />
        <span>{t("runPlan.spendCapUnit")}</span>
        {view.source === "user" ? <Button variant="secondary" size="md" className="settings-btn" onClick={() => setStored(null)}>{t("credits.runCap.reset")}</Button> : null}
      </span>
      <small id="credit-run-cap-help">{defaultLine}</small>
      <small>{t("credits.runCap.help")}</small>
    </div>
  );
}

/** Next to every way of buying or changing a plan: that it can be canceled, and what happens to the credits left. Always drawn, never behind a click (I6). */
function CancelAndExpiry({ locale }: { locale: string }) {
  return <p className="credit-plan__cancel-note" data-cancel-note>{uiCreditText(locale as Parameters<typeof uiCreditText>[0], "cancelAndExpiry")}</p>;
}

function ReadyPlan({ screen, t, locale }: { screen: PlanScreenReady; t: Translate; locale: string }) {
  const [result, setResult] = useState<PlanPageResult | null>(null);
  const catalog = useLaneCatalog().catalog;
  const hints = Object.values(catalog ?? {}).flatMap((lane) => Object.values(lane.creditHints ?? {}));
  const act = (request: PlanPageRequest) => { setResult(null); void openPlanPage(request).then(setResult); };
  const note = phaseNote(t, screen), listed = screen.actions.subscribe;
  return (
    <article className="provider-card" data-plan-phase={screen.phase}>
      <div className="provider-card__head"><h4>{phaseTitle(t, screen.phase)}</h4></div>
      {note ? <p>{note}</p> : null}
      {screen.phase === "none" || screen.phase === "expired" ? null : <ActiveFacts screen={screen} t={t} locale={locale} hints={hints} />}
      {listed ? <PlanList screen={screen} act={act} t={t} locale={locale} hints={hints} /> : <ActionRow screen={screen} act={act} t={t} />}
      <CancelAndExpiry locale={locale} />
      {result ? <PlanPageNotice key={result.kind + (result.kind === "opened" ? "" : (result.url ?? ""))} result={result} t={t} /> : null}
      {screen.accountId ? <CloudAccountRow accountId={screen.accountId} t={t} /> : null}
      <p>{t("credits.plan.policy")}</p>
      <Notices t={t} />
      <RunCap t={t} />
    </article>
  );
}

/** The body of the credit plan block: coming soon without a cloud, sign-in, a read in progress or failed, then the beta or the plan. */
export function CreditPlanBody() {
  const { t, locale } = useI18n();
  const screen = planScreenOf(useCreditPlan());
  if (screen.kind === "ready" && screen.beta) return <CreditBetaPlan screen={screen} t={t}><Notices t={t} /><RunCap t={t} /></CreditBetaPlan>;
  if (screen.kind === "ready") return <ReadyPlan screen={screen} t={t} locale={locale} />;
  return (
    <article className="provider-card credit-plan__state" data-plan-phase={screen.kind}>
      {screen.kind === "unavailable" ? <div className="provider-card__head"><h4>{t("credits.planSoon")}</h4></div> : null}
      {screen.kind === "loading" ? <p role="status">{t("credits.loading")}</p> : null}
      {screen.kind === "signedOut" ? <><p>{t("credits.signedOut")}</p><CloudLoginButton t={t} /></> : null}
      {screen.kind === "error" ? <><p role="alert">{t("credits.readFailed")}</p><CreditRereadButton t={t} /></> : null}
      <Notices t={t} />
    </article>
  );
}
