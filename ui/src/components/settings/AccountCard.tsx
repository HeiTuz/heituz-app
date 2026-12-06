import { useI18n } from "../../i18n";
import type { AccountStatus, AccountView } from "../../lib/accountConnection";
import { StatusNote, type StatusTone } from "../ui";
import { AccountDisconnect } from "./AccountDisconnect";
import { AccountLoginButton, type LoginIntent } from "./AccountLoginButton";
import { CodexQuota, GrokQuota, type useQuotaData } from "./QuotaCard";

type Quota = ReturnType<typeof useQuotaData>;

/** What each state draws: its icon and word come from the tone, the line is the tone's own, so colour is never the only sign. */
const TONE: Record<AccountStatus, StatusTone> = {
  connected: "done", not_connected: "info", expired: "warning", unavailable: "warning", unknown: "progress",
};

const INTENT: Record<AccountStatus, LoginIntent> = {
  connected: "switch", expired: "relogin", not_connected: "connect", unavailable: "connect", unknown: "connect",
};

/**
 * What an account has left, from the quota read the parent passes in. Only a connected account shows it, so a signed-out account never
 * shows old usage; without a read the block has no windows and says so.
 */
function quotaFor(provider: "codex" | "grok", view: AccountView, quota: Quota | undefined) {
  const connected = view.status === "connected";
  const read = connected ? quota?.data?.[provider] : undefined;
  const account = { email: view.email ?? read?.account?.email ?? null, plan: view.plan ?? read?.account?.plan ?? null };
  const data = { [provider]: { provider, windows: read?.windows ?? [], authenticated: connected,
    account, error: read?.error ?? (quota?.data === null), ...(read?.billing ? { billing: read.billing } : {}) } };
  return { data, loading: connected ? (quota?.loading ?? false) : false };
}

/**
 * One connected account (ChatGPT or Grok) as the settings tell it: its state in the words every screen uses, why it cannot be used
 * if it cannot, what it has left, and the actions that fit the state: connect, log in again, switch to another account, disconnect.
 */
export function AccountCard({ provider, view, quota, onChanged }: { provider: "codex" | "grok"; view: AccountView; quota: Quota | undefined; onChanged: () => void }) {
  const { t } = useI18n();
  const connected = view.status === "connected";
  const identity = [view.email, view.plan].filter(Boolean).join(" · ");
  const shown = provider === "codex"
    ? <CodexQuota {...quotaFor("codex", view, quota)} />
    : <GrokQuota {...quotaFor("grok", view, quota)} />;
  const detail = view.problem ? <span data-problem={view.problem}>{t(`settings.account.problem.${view.problem}`)}</span> : (!connected && identity ? identity : null);
  return (
    <>
      <StatusNote tone={TONE[view.status]} title={t(`settings.account.state.${view.status}`)} data-account-state={view.status}>{detail}</StatusNote>
      {connected ? shown : null}
      {provider === "grok" && view.status === "not_connected" ? (
        // The long explanation is folded: the summary is the one line a user has to know before connecting.
        <details className="settings-row__microcopy" data-account-note="grok-session-moved">
          <summary>{t("settings.account.grokMigrationSummary")}</summary>
          <p>{t("settings.account.grokMigrationNote")}</p>
        </details>
      ) : null}
      <div className="account-card__actions">
        <AccountLoginButton provider={provider} intent={INTENT[view.status]} onComplete={onChanged} />
        {connected || view.status === "expired" ? <AccountDisconnect provider={provider} onDone={onChanged} /> : null}
      </div>
    </>
  );
}
