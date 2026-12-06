import { useEffect, useRef } from "react";
import { useI18n } from "../../i18n";
import { IS_DEV_UI } from "../../lib/devMode";
import { focusIfAsked, useSettingsFocus, type AccountFocusTarget } from "../../lib/settingsFocusRequest";
import { DeveloperRouteSettings } from "../AccountSettings";
import { CreditPlanBody } from "./CreditPlanBody";
import { ImageAccountConnections, PromptAccountConnections } from "./MpwAccountConnections";
import { useQuotaData } from "./QuotaCard";

/** Takes keyboard focus when a button elsewhere asked for this block (see lib/settingsFocusRequest.ts). */
function useFocusWhenAsked(target: AccountFocusTarget) {
  const ref = useRef<HTMLElement | null>(null);
  const asked = useSettingsFocus((state) => state.target === target);
  useEffect(() => {
    if (asked) focusIfAsked(target, ref.current);
  }, [asked, target]);
  return ref;
}

/** The image accounts, ChatGPT and Grok, each with its usage. The routes behind them (OAuth sessions, API keys) are in the developer block. */
function ImageAccountsBlock() {
  const { t } = useI18n();
  const ref = useFocusWhenAsked("connections");
  const quota = useQuotaData();
  return (
    <section ref={ref} id="settings-account-connections" className="account-block" tabIndex={-1} aria-labelledby="settings-account-connections-title">
      <h4 id="settings-account-connections-title" className="account-block__title">{t("settings.account.connections")}</h4>
      <p className="settings-row__microcopy">{t("settings.account.connectionsBody")}</p>
      <ImageAccountConnections quota={quota} />
    </section>
  );
}

/** The accounts that polish a prompt: the same ChatGPT and Grok, told again, and Claude Code, connected here. */
function PromptAccountsBlock() {
  const { t } = useI18n();
  return (
    <section id="settings-account-prompt" className="account-block" tabIndex={-1} aria-labelledby="settings-account-prompt-title">
      <h4 id="settings-account-prompt-title" className="account-block__title">{t("mpw.connect.title")}</h4>
      <PromptAccountConnections />
    </section>
  );
}

/** The credit plan: "coming soon" until HeiTuz sign-in exists, then the plan, its balance and the per-run ceiling. Every payment step opens the web payment page. */
function PlanBlock() {
  const { t } = useI18n();
  const ref = useFocusWhenAsked("plan");
  return (
    <section ref={ref} id="settings-account-plan" className="account-block" tabIndex={-1} aria-labelledby="settings-account-plan-title">
      <h4 id="settings-account-plan-title" className="account-block__title">{t("settings.account.plan")}</h4>
      <CreditPlanBody />
    </section>
  );
}

/**
 * The first settings section: connect an image account, then the credit plan right under it (so the plan is on the first screen), then
 * the accounts that polish a prompt, all at the same level. A block for signing in to HeiTuz itself belongs before the plan; it is left
 * out until that sign-in exists (P6a). Routes only a development build uses sit in a folded block.
 */
export function AccountCreditsSection() {
  const { t } = useI18n();
  return (
    <>
      <ImageAccountsBlock />
      <PlanBlock />
      <PromptAccountsBlock />
      {IS_DEV_UI ? (
        <details className="account-block account-block--dev">
          <summary className="account-block__title">{t("settings.account.developer")}</summary>
          <DeveloperRouteSettings />
        </details>
      ) : null}
    </>
  );
}
