import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { OAUTH_CHANGED_EVENT } from "../../hooks/useOAuthStatus";
import { createAccountLoginClient, defaultLoginFlow, type AccountLoginDeps, type AccountLoginState, type LoginFlow, type LoginProvider } from "../../lib/accountLoginClient";
import { LAN_AUTH_REQUIRED_EVENT } from "../../lib/lanSession";
import { useFirstRunStore } from "../../store/firstRunStore";
import { Button, StatusNote } from "../ui";

const IDLE: AccountLoginState = { phase: "idle" };

/** What the button says before a login starts: connect a new account, log in again after it ended, or switch to another one. */
export type LoginIntent = "connect" | "relogin" | "switch";

function useLoginClient(provider: LoginProvider, onComplete: () => void, injected: Pick<AccountLoginDeps, "request" | "timers"> | undefined) {
  const [state, setState] = useState<AccountLoginState>(IDLE);
  const client = useRef<ReturnType<typeof createAccountLoginClient> | null>(null);
  useEffect(() => {
    const login = createAccountLoginClient(provider, setState, {
      ...injected,
      openUrl: (url) => { window.open(url, "_blank"); },
      onComplete: () => { window.dispatchEvent(new Event(OAUTH_CHANGED_EVENT)); },
    });
    client.current = login;
    // A LAN session that locks takes the server-side login with it: the card must not stay on "starting" or "waiting".
    const unlock = () => login.reset();
    window.addEventListener(LAN_AUTH_REQUIRED_EVENT, unlock);
    return () => { window.removeEventListener(LAN_AUTH_REQUIRED_EVENT, unlock); login.dispose(); client.current = null; };
  }, [provider, injected]);
  // After the account has changed, the rest of the settings read it again, then the card goes back to its button.
  useEffect(() => {
    if (state.phase !== "complete") return;
    const timer = window.setTimeout(() => { onComplete(); client.current?.reset(); }, 1000);
    return () => window.clearTimeout(timer);
  }, [state.phase, onComplete]);
  // The first-run welcome follows a login that starts here (store/firstRunStore.ts): a failure gives the connection up for this session, and a
  // login tried again after that is a connection again. Both are no-ops unless the first run is in the state they belong to.
  useEffect(() => {
    if (state.phase === "error") useFirstRunStore.getState().noteConnectAbandoned();
  }, [state.phase]);
  const start = useCallback((flow?: LoginFlow) => {
    const first = useFirstRunStore.getState();
    if (first.firstRun === "skippedSession") first.startConnecting();
    void client.current?.start(flow ?? defaultLoginFlow(provider, window.location.hostname));
  }, [provider]);
  const cancel = useCallback(() => { void client.current?.cancel(); }, []);
  return { state, start, cancel };
}

function WaitingPanel({ state, provider, onRetry, onUseCode, onCancel }: {
  state: Extract<AccountLoginState, { phase: "waiting" }>; provider: LoginProvider; onRetry: () => void; onUseCode: () => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    if (!state.verificationUrl) return;
    void navigator.clipboard?.writeText(state.verificationUrl).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2000); });
  };
  return (
    <div className="account-login__waiting" role="status">
      {state.userCode ? (
        <>
          <p>{t("settings.quota.enterCode")}</p>
          <p className="account-login__code">{state.userCode}</p>
        </>
      ) : <p>{t("settings.quota.completeInBrowser")}</p>}
      <div className="account-login__row">
        {state.verificationUrl ? <Button variant="secondary" size="md" className="settings-btn" onClick={copy}>{copied ? t("settings.quota.copied") : t("settings.quota.copyLink")}</Button> : null}
        <Button variant="secondary" size="md" className="settings-btn" onClick={onRetry}>{t("settings.quota.retry")}</Button>
        <Button variant="secondary" size="md" className="settings-btn" onClick={onCancel}>{t("settings.account.action.cancel")}</Button>
      </div>
      <p className="settings-row__microcopy">{t("settings.quota.waitingApproval")}</p>
      {provider === "codex" && state.flow === "browser" ? (
        <Button variant="secondary" size="md" className="settings-btn" onClick={onUseCode}>{t("settings.quota.useDeviceCode")}</Button>
      ) : null}
    </div>
  );
}

/**
 * The one button that logs an account in: first connection, a login that ended, or a switch to another account. What it says depends
 * on the intent; what happens after the click (code or browser page, waiting, done, or why it failed) is the same for all three.
 */
export function AccountLoginButton({ provider, intent, onComplete, injected }: { provider: LoginProvider; intent: LoginIntent; onComplete: () => void; injected?: Pick<AccountLoginDeps, "request" | "timers"> }) {
  const { t } = useI18n();
  const { state, start, cancel } = useLoginClient(provider, onComplete, injected);
  const account = provider === "grok" ? "Grok" : "ChatGPT";
  if (state.phase === "starting") return <StatusNote tone="progress" live="polite">{t("settings.quota.startingLogin")}</StatusNote>;
  if (state.phase === "waiting") {
    return <WaitingPanel state={state} provider={provider} onRetry={() => start(state.flow)} onUseCode={() => start("device")} onCancel={cancel} />;
  }
  if (state.phase === "complete") return <StatusNote tone="done">{t("settings.account.loginDone")}</StatusNote>;
  return (
    <>
      {state.phase === "error" ? <StatusNote tone="error">{t(`settings.account.loginError.${state.code}`)}</StatusNote> : null}
      <Button variant="primary" size="md" className="settings-btn" onClick={() => start()}>
        {state.phase === "error" ? t("settings.quota.tryAgain") : t(`settings.account.action.${intent}`, { account })}
      </Button>
    </>
  );
}
