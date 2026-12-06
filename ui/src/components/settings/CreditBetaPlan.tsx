import type { ReactNode } from "react";
import type { PlanScreenReady } from "../../lib/creditPlanModel";
import { localMomentOf } from "../../lib/creditPlan";
import { openAccountSettings } from "../../lib/settingsFocus";
import { Button } from "../ui";
import { CloudAccountRow } from "./CreditAccount";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** The local moment (YYYY-MM-DD HH:mm) of lib/creditPlan.ts, the one the plan block and the plan dialog share. */
const dateOf = localMomentOf;

function ExpiryLine({ balance, t }: { balance: PlanScreenReady["balance"]; t: Translate }) {
  const at = balance.nextExpiry?.at ?? balance.expiresAt;
  if (at === null) return null;
  const date = dateOf(at);
  return <p>{balance.nextExpiry ? t("credits.expiring", { n: balance.nextExpiry.amount, date }) : t("credits.beta.expires", { date })} · {t("credits.expiryMoment")}</p>;
}

/** Little or nothing left. Credits cannot be bought in the beta, so the true ways on are the operator and the user's own account. */
function LowBalanceExit({ level, t }: { level: "low" | "zero"; t: Translate }) {
  return (
    <div className="credit-plan__exit" role="status" data-credit-exit={level}>
      <p>{t(level === "zero" ? "credits.beta.zero" : "credits.beta.low")}</p>
      <Button variant="secondary" size="md" className="settings-btn" onClick={() => openAccountSettings("connections")}>{t("runPlan.openConnections")}</Button>
    </div>
  );
}

/** The beta (decision 15): the balance, when it lapses and who grants it. No plan, price or checkout is drawn. */
export function CreditBetaPlan({ screen, t, children }: { screen: PlanScreenReady; t: Translate; children: ReactNode }) {
  return (
    <article className="provider-card" data-plan-phase="beta" data-credit-level={screen.level}>
      <div className="provider-card__head"><h4>{t("credits.beta.title")}</h4></div>
      <p className="credit-plan__balance">{t("credits.balance", { n: screen.balance.available })}
        {screen.balance.held > 0 ? <span> · {t("credits.held", { n: screen.balance.held })}</span> : null}
      </p>
      <ExpiryLine balance={screen.balance} t={t} />
      <p>{t("credits.beta.line")}</p>
      {screen.level === "ok" ? null : <LowBalanceExit level={screen.level} t={t} />}
      {screen.accountId ? <CloudAccountRow accountId={screen.accountId} t={t} /> : null}
      {children}
    </article>
  );
}
