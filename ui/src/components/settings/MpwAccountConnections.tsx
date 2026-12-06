import { useCallback, useEffect, useRef, useState } from "react";
import type { UserCliStatus } from "../../../../lib/userCli/status";
import { OAUTH_CHANGED_EVENT } from "../../hooks/useOAuthStatus";
import { useAccountViews } from "../../hooks/useAccountViews";
import { createClaudeMpwLoginClient, type MpwLoginState } from "../../lib/mpwAccountLogin";
import { useI18n } from "../../i18n";
import { uiSettingsPromptAccountLead, uiSettingsPromptViaImageAccount } from "../../i18n/uiSettings";
import { withUsageLimit, type AccountStatus } from "../../lib/accountConnection";
import { useUserCliStatus } from "../../hooks/useUserCliStatus";
import { useMpwStore } from "../../store/mpwStore";
import { Button, StatusNote, type StatusTone } from "../ui";
import { AccountCard } from "./AccountCard";
import { StatusChip } from "./StatusChip";
import { CLI_TONE, cliHintKey } from "./UserCliStatus";
import { type useQuotaData } from "./QuotaCard";

/** What the accounts are called on screen: the product names, the same in every language (plan v2 2.4, the image accounts are ChatGPT and Grok). */
const ENGINE_NAMES = { codex: "ChatGPT", claude: "Claude Code", grok: "Grok" } as const;

/** The states in which the official sign-in can be started: Claude Code runs but is not logged in (or its login was not read). */
const LOGIN_STATES = new Set(["not_logged_in", "check_failed"]);

/** Claude Code told in the shape of the ChatGPT and Grok cards: the state, then what is known about it under a divider. */
function ClaudeAccountSummary({ connected, status, unread }: { connected: boolean; status: UserCliStatus | undefined; unread: boolean }) {
  const { t } = useI18n();
  const state = status?.state;
  const hint = cliHintKey("claude", status);
  const version = status?.version ?? "";
  const label = connected ? t("settings.account.state.connected")
    : state ? t(`cli.state.${state}`, { version }) : t(unread ? "cli.state.unread" : "cli.state.checking");
  const tone: StatusTone = connected ? "done" : state ? CLI_TONE[state] : "progress";
  return <>
    <StatusChip tone={tone} label={label} data={{ "data-cli": "claude", "data-state": state ?? "unread" }} />
    {version || hint || status?.path ? <div className="quota-card">
      {version ? <div className="quota-card__header"><span className="quota-card__account">{t("cli.name.claude")} {version}</span></div> : null}
      {hint ? <p className="cli-status__hint">{t(`cli.${hint}`, { min: status?.minVersion ?? "", version })}</p> : null}
      {status?.path ? <span className="quota-card__hint">{t("cli.foundAt", { path: status.path })}</span> : null}
    </div> : null}
  </>;
}

function ClaudeAccountConnection({ onComplete, disabled }: { onComplete: () => void; disabled: boolean }) {
  const { t } = useI18n();
  const cli = useUserCliStatus();
  const recheckCli = cli.recheck;
  const connected = useMpwStore().connected.claude;
  const cliStatus = cli.statuses?.claude;
  const canLogin = !connected && (cli.failed || (cliStatus !== undefined && LOGIN_STATES.has(cliStatus.state)));
  const [state, setState] = useState<MpwLoginState>({ phase: "idle" });
  const client = useRef<ReturnType<typeof createClaudeMpwLoginClient> | null>(null);
  useEffect(() => {
    const login = createClaudeMpwLoginClient(setState, onComplete);
    client.current = login;
    return () => { login.dispose(); client.current = null; };
  }, [onComplete]);
  useEffect(() => {
    if (state.phase === "complete" || state.phase === "canceled" || state.phase === "error") void recheckCli();
  }, [state.phase, recheckCli]);
  useEffect(() => {
    if (state.phase !== "pending") return;
    const timer = window.setTimeout(() => { void client.current?.poll(); }, 1500);
    return () => window.clearTimeout(timer);
  }, [state]);
  const busy = state.phase === "starting" || state.phase === "pending";
  return <>
    <ClaudeAccountSummary connected={connected} status={cliStatus} unread={cli.failed && !cli.loading} />
    {connected ? null : <p className="settings-row__microcopy">{t("mpw.connect.claudeHelp")}</p>}
    {connected ? null : <Button variant="primary" size="md" className="settings-btn" disabled={disabled || busy || !canLogin}
      onClick={() => { void client.current?.start(); }}>{busy ? t("mpw.connect.claudeWaiting") : t("mpw.connect.claudeStart")}</Button>}
    {busy || state.sessionId ? <Button variant="secondary" size="md" className="settings-btn"
      onClick={() => { void client.current?.cancel(); }}>{t("mpw.connect.cancel")}</Button> : null}
    {state.phase === "complete" && <StatusNote tone="done">{t("mpw.connect.claudeComplete")}</StatusNote>}
    {state.phase === "canceled" && <StatusNote tone="info" live="polite">{t("mpw.connect.claudeCanceled")}</StatusNote>}
    {state.phase === "error" && <StatusNote tone="error">{t("mpw.connect.claudeError")}</StatusNote>}
  </>;
}

type Quota = ReturnType<typeof useQuotaData>;

const ACCOUNT_TONE: Record<AccountStatus, StatusTone> = {
  connected: "done", not_connected: "info", expired: "warning", unavailable: "warning", unknown: "progress",
};

/**
 * The image accounts, ChatGPT and Grok: each one a card with its state, what it has left and the one button that fits. They read their
 * state from the same account views the home screen and the create form read (hooks/useAccountViews), so a login, a logout or an expiry
 * shows everywhere at once. The MPW store only tells whether Claude Code is signed in, and re-reads when an account changes.
 */
export function ImageAccountConnections({ quota }: { quota?: Quota } = {}) {
  const { t } = useI18n();
  const { phase, refresh } = useMpwStore();
  const views = useAccountViews();
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    const refreshStatus = () => { void refresh(); };
    refreshStatus();
    window.addEventListener(OAUTH_CHANGED_EVENT, refreshStatus);
    return () => window.removeEventListener(OAUTH_CHANGED_EVENT, refreshStatus);
  }, [refresh]);
  const refreshQuota = quota?.refreshQuota;
  const onChanged = useCallback(() => { void refresh(); void refreshQuota?.(); }, [refresh, refreshQuota]);
  const quotaOf = (engine: "codex" | "grok") => {
    const view = engine === "codex" ? views.chatgpt : views.grok;
    const result = quota?.data?.[engine];
    const matchesIdentity = view.email && result?.account?.email?.toLowerCase() === view.email.toLowerCase();
    return quota && !matchesIdentity ? { ...quota, data: null } : quota;
  };
  const viewOf = (engine: "codex" | "grok") =>
    withUsageLimit(engine === "codex" ? views.chatgpt : views.grok, quotaOf(engine)?.data?.[engine]?.windows);
  return <div className="account-engines" role="group" aria-label={t("settings.account.connections")}>
    <div className="mpw-engines">
      {(["codex", "grok"] as const).map(engine => <fieldset key={engine} className="mpw-engines__engine" disabled={phase === "preparing"}>
        <legend>{ENGINE_NAMES[engine]}</legend>
        <AccountCard provider={engine} view={viewOf(engine)} quota={quotaOf(engine)} onChanged={onChanged} />
      </fieldset>)}
    </div>
    <Button variant="ghost" size="md" className="settings-btn" disabled={refreshing}
      onClick={() => {
        setRefreshing(true);
        window.dispatchEvent(new Event(OAUTH_CHANGED_EVENT));
        void Promise.all([refresh(), refreshQuota?.()]).finally(() => setRefreshing(false));
      }}>
      {refreshing ? t("mpw.connect.refreshing") : t("mpw.connect.refresh")}
    </Button>
  </div>;
}

/**
 * The accounts that polish a prompt. ChatGPT and Grok are the accounts connected above, so they are only told here, with the state they
 * already have; Claude Code is connected here, through its own official sign-in. The state of ChatGPT and Grok comes from the image
 * accounts' block, which also re-reads the connection when an account changes.
 */
export function PromptAccountConnections() {
  const { t, locale } = useI18n();
  const { phase, refresh } = useMpwStore();
  const views = useAccountViews();
  const onComplete = useCallback(() => { void refresh(); }, [refresh]);
  return <div className="account-engines" role="group" aria-label={t("mpw.connect.title")}>
    <p className="settings-row__microcopy">{uiSettingsPromptAccountLead[locale]}</p>
    <ul className="prompt-accounts">
      {(["codex", "grok"] as const).map((engine) => {
        const view = engine === "codex" ? views.chatgpt : views.grok;
        return <li key={engine} className="prompt-accounts__row" data-engine={engine}>
          <span className="prompt-accounts__name">{ENGINE_NAMES[engine]}</span>
          <StatusChip tone={ACCOUNT_TONE[view.status]} label={t(`settings.account.state.${view.status}`)} />
          <span className="settings-row__microcopy">{uiSettingsPromptViaImageAccount[locale]}</span>
        </li>;
      })}
    </ul>
    <fieldset className="mpw-engines__engine" disabled={phase === "preparing"}>
      <legend>{ENGINE_NAMES.claude}</legend>
      <ClaudeAccountConnection onComplete={onComplete} disabled={phase === "preparing"} />
    </fieldset>
  </div>;
}
