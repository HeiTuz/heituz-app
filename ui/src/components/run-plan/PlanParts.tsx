import { useI18n } from "../../i18n";
import { uiCreditText, type UiCreditKey } from "../../i18n/uiCredit";
import { isManagedProvider } from "../../lib/customerDisplay";
import { holdModelLabel } from "../../lib/holdDisplay";
import { openAccountSettings } from "../../lib/settingsFocus";
import type { PlanDialogModel, PlanDialogRow, PlanRowEstimate } from "../../lib/runPlanDialogModel";
import { planSummaryParts } from "../../lib/runPlanSummary";
import { Button, CheckboxInput } from "../ui";
import { SettingsTable } from "./SettingsTable";
import { actionLabel, columnLabel, kindLabel, PLAN_COLUMNS } from "./planLabels";

/** The pieces of the plan dialog the short and the full drawing share: the table, the totals, the amount lines, the notes and the provisional check. */

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

function estimateText(t: Translate, estimate: PlanRowEstimate | null): string {
  switch (estimate?.kind) {
    case "images": return t("nodeRun.estimateImages", { n: estimate.n });
    case "credits": return t(estimate.provisional ? "nodeRun.estimateCreditsProvisional" : "nodeRun.estimateCredits", { n: estimate.n });
    case "text": return t("runPlan.estimate.text", { n: estimate.n });
    case "review": return t("runPlan.estimate.review");
    case "unavailable": return t("nodeRun.estimateUnavailable", { n: estimate.n });
    default: return "—";
  }
}

const laneText = (row: PlanDialogRow): string => {
  if (!row.lane) return "—";
  return isManagedProvider(row.lane.provider) ? holdModelLabel(row.lane.provider, row.lane.model) : `${row.lane.provider} · ${row.lane.model}`;
};

/** The model of the step that spends, as the user knows it, for the line under the short confirmation's title. */
export function creditModelLabel(model: PlanDialogModel): string {
  const row = model.rows.find((entry) => entry.action === "run" && entry.lane?.billing === "credits");
  return row ? laneText(row) : "—";
}

export function Rows({ model, t }: { model: PlanDialogModel; t: Translate }) {
  return (
    <div className="run-plan__table" role="table" aria-labelledby="run-plan-counts">
      <div className="run-plan__row run-plan__row--head" role="row">
        {PLAN_COLUMNS.map((col) => (
          <span key={col} role="columnheader">{columnLabel(t, col)}</span>
        ))}
      </div>
      {model.rows.map((row, index) => (
        <div key={`${row.action}:${row.nodeId}:${index}`} className="run-plan__row" role="row" data-action={row.action}>
          <span role="rowheader" className="run-plan__step">{row.label}</span>
          <span role="cell" className="run-plan__kind">{row.kind ? kindLabel(t, row.kind) : "—"}</span>
          <span role="cell" className="run-plan__lane">{laneText(row)}</span>
          <span role="cell"><span className={`run-plan__action run-plan__action--${row.action}`}>{actionLabel(t, row.action)}</span></span>
          <span role="cell" className="run-plan__estimate">{estimateText(t, row.estimate)}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * The totals of what the plan sends, as the table of the "details": what the user's own account makes, the credits, the one-line policy
 * notice and the steps without a price. The amount the user decides on is `AmountLines`, above; this is the same numbers in the long form.
 */
export function Totals({ model, t }: { model: PlanDialogModel; t: Translate }) {
  const { images, text, credits, creditsDevQuote, creditsUpperBound, unavailable } = model.totals;
  const subscription = images > 0 || text > 0;
  const empty = !subscription && credits === 0 && unavailable === 0;
  return (
    <section aria-labelledby="run-plan-totals" className="run-plan__section">
      <h3 id="run-plan-totals" className="run-plan__heading">{t("runPlan.totals")}</h3>
      <ul className="run-plan__totals">
        {subscription ? (
          <li>
            {text > 0 ? t("cost.line.subscriptionMpw", { n: images, m: text }) : t("cost.line.subscription", { n: images })}
            {model.blocked === "accountOffline" ? null : <small>{t("cost.line.subscriptionNote")}</small>}
          </li>
        ) : null}
        {credits > 0 ? (
          <li>
            {t(model.provisional ? "runPlan.total.creditsProvisional" : "runPlan.total.credits", { n: credits })}
            {creditsDevQuote ? <small>{t("cost.line.devQuote")}</small> : null}
            {creditsUpperBound ? <small>{t("cost.line.upperBound")}</small> : null}
          </li>
        ) : null}
        {model.spendsCredits ? <li className="run-plan__policy">{t("credits.policyNotice")}</li> : null}
        {unavailable > 0 ? <li>{t("nodeRun.estimateUnavailable", { n: unavailable })}<small>{t("cost.line.unknown")}</small></li> : null}
        {empty ? <li>{t("nodeRun.estimateNone")}</li> : null}
      </ul>
    </section>
  );
}

function Line({ id, locale, name, vars, className }: { id?: string; locale: Parameters<typeof uiCreditText>[0]; name: UiCreditKey; vars: Record<string, number | string>; className: string }) {
  return <p id={id} className={className}>{uiCreditText(locale, name, vars)}</p>;
}

/**
 * What the plan will use, said first. A firm credit price: the amount (in the full drawing; the short one has it in its title), the balance
 * before and after, and the read-only "up to" of this run (`totals.credits`, credits only: the ceiling the server compares is `spendCapDefault`
 * and goes with the yes). A provisional price is only a start, so it is said as a start, with no "up to" and no after: "from about N", that it can
 * cost more, and the balance next to the estimate with no arrow.
 */
export function AmountLines({ model, compact }: { model: PlanDialogModel; compact: boolean }) {
  const { locale, t } = useI18n();
  const n = model.totals.credits;
  if (!model.spendsCredits || n <= 0) return null;
  if (model.provisional) {
    return (
      <div className="run-plan__amount" data-amount="provisional">
        <Line locale={locale} name="provisionalFrom" vars={{ n }} className="run-plan__amount-main" />
        <Line locale={locale} name="provisionalMore" vars={{}} className="run-plan__amount-sub" />
        {model.balance ? <Line locale={locale} name="provisionalBalance" vars={{ have: model.balance.have, n }} className="run-plan__amount-sub" /> : null}
      </div>
    );
  }
  return (
    <div className={`run-plan__amount${compact ? " run-plan__amount--compact" : ""}`} data-amount="firm">
      {compact ? <Line locale={locale} name="compactModel" vars={{ model: creditModelLabel(model), n: modelImages(model) }} className="run-plan__amount-main" />
        : <Line locale={locale} name={model.totals.creditsUpperBound ? "fullAmountUpTo" : "fullAmount"} vars={{ n }} className="run-plan__amount-main" />}
      {model.balance ? <Line locale={locale} name={model.totals.creditsUpperBound ? "compactBalanceUpTo" : "compactBalance"} vars={{ have: model.balance.have, after: model.balance.after }} className="run-plan__amount-sub" /> : null}
      <Line locale={locale} name="runMax" vars={{ n }} className="run-plan__amount-max" />
      {model.totals.creditsUpperBound ? <p className="run-plan__amount-sub">{t("cost.line.upperBound")}</p> : null}
    </div>
  );
}

/** The images the plan makes (the same count the summary beside the run button gives), for the short confirmation's "model · N images" line. */
function modelImages(model: PlanDialogModel): number {
  return planSummaryParts(model).find((part) => part.key === "runPlan.summaryImages")?.n ?? 1;
}

/** A provisional price takes no ceiling: the server cannot check one against it. The user says they know the real bill can be higher. */
export function ProvisionalAck({ ack, onAck, reasonId }: { ack: boolean; onAck: (value: boolean) => void; reasonId: string }) {
  const { locale } = useI18n();
  return (
    <div className="run-plan__ack" data-reason-id={reasonId}>
      <CheckboxInput label={uiCreditText(locale, "provisionalAck")} value={ack} onChange={onAck} />
    </div>
  );
}

export function AccountOffline({ model, onSettle, t }: { model: PlanDialogModel; onSettle: (ok: boolean) => void; t: Translate }) {
  if (model.blocked !== "accountOffline") return null;
  return (
    <div className="run-plan__blocked" role="alert" data-account-offline={model.offlineAccounts.join(",")}>
      {model.offlineAccounts.map((account) => <p key={account}>{account === "grok" ? t("runPlan.blockedAccountGrok") : t("runPlan.blockedAccountChatgpt")}</p>)}
      <div className="run-plan__exits">
        <Button variant="secondary" size="md" onClick={() => { onSettle(false); openAccountSettings("connections"); }}>{t("runPlan.openConnections")}</Button>
      </div>
    </div>
  );
}

/** The warnings, the settings that will be sent and, in a development build, the plan's hash. */
export function Details({ model, t }: { model: PlanDialogModel; t: Translate }) {
  return (
    <>
      {model.warnings.length ? (
        <details className="run-plan__details">
          <summary>{t("runPlan.warnings")}</summary>
          <ul>{model.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
        </details>
      ) : null}
      <SettingsTable rows={model.settings} />
      {model.info ? (
        <details className="run-plan__details">
          <summary>{t("runPlan.info")}</summary>
          <dl>
            <div><dt>{t("polish.planHash")}</dt><dd>{model.info.planHash}</dd></div>
            {model.info.template ? <div><dt>{t("metadata.fields.template")}</dt><dd>{model.info.template}</dd></div> : null}
          </dl>
        </details>
      ) : null}
    </>
  );
}
