import { useEffect, useRef, useState } from "react";
import { cloudLogin, cloudLogout, refreshCreditPlan } from "../../hooks/useCreditPlan";
import { Button } from "../ui";
import { BetaConsent } from "./BetaConsent";

type Translate = (key: string, vars?: Record<string, string | number>) => string;
/** The look of the dialog's buttons, or of the settings' buttons. */
type ButtonLook = "settings" | "modal";
let remoteLogoutWarning = false;
/** The settings' buttons carry the screen's own class (44px on a phone); the dialog's are plain. */
const lookClass = (look: ButtonLook): string | undefined => (look === "settings" ? "settings-btn" : undefined);

/** Starts the HeiTuz sign-in in the system browser and waits for it. The wait can be given up, and ends with the screen that started it. */
export function CloudLoginButton({ t, look = "settings", onDone, label }: { t: Translate; look?: ButtonLook; onDone?: () => void; label?: string }) {
  const [state, setState] = useState<"idle" | "waiting" | "failed">("idle");
  const [agreed, setAgreed] = useState(false);
  const [showRemoteLogoutWarning, setShowRemoteLogoutWarning] = useState(remoteLogoutWarning);
  const waiting = useRef<AbortController | null>(null);
  useEffect(() => () => waiting.current?.abort(), []);
  const start = () => {
    const controller = new AbortController();
    remoteLogoutWarning = false;
    setShowRemoteLogoutWarning(false);
    waiting.current = controller;
    setState("waiting");
    cloudLogin(controller.signal).then(() => { setState("idle"); onDone?.(); }, () => {
      if (waiting.current === controller && !controller.signal.aborted) setState("failed");
    });
  };
  const cancel = () => { waiting.current?.abort(); waiting.current = null; setState("idle"); };
  if (state === "waiting") {
    return (
      <div className="credit-account__login" data-cloud-login="waiting">
        <p role="status">{t("credits.login.waiting")}</p>
        <Button variant="secondary" size="md" className={lookClass(look)} onClick={cancel}>{t("settings.account.action.cancel")}</Button>
      </div>
    );
  }
  return (
    <div className="credit-account__login" data-cloud-login={state}>
      {showRemoteLogoutWarning ? <p role="alert" className="credit-plan__error">{t("credits.logoutRemoteFailed")}</p> : null}
      <BetaConsent t={t} agreed={agreed} onChange={setAgreed} />
      {state === "failed" ? <p role="alert" className="credit-plan__error">{t("credits.login.failed")}</p> : null}
      <Button variant="primary" size="md" className={lookClass(look)} data-cloud-login-start disabled={!agreed} onClick={start}>{label ?? t("settings.account.imggen2")}</Button>
    </div>
  );
}

/** Reads the credit state again; `read` replaces the plain re-read where the screen has to redo its verdict too. */
export function CreditRereadButton({ t, look = "settings", read = refreshCreditPlan }: { t: Translate; look?: ButtonLook; read?: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const again = () => { setBusy(true); void read().finally(() => setBusy(false)); };
  return <Button variant="secondary" size="md" className={lookClass(look)} data-credit-reread disabled={busy} onClick={again}>{t(busy ? "credits.rereading" : "credits.reread")}</Button>;
}

/** Copies the account id the operator registers for the beta; says so, or says it could not. */
export function CopyAccountIdButton({ accountId, t, look = "settings" }: { accountId: string; t: Translate; look?: ButtonLook }) {
  const [copy, setCopy] = useState<"idle" | "done" | "error">("idle");
  const copyId = () => { navigator.clipboard.writeText(accountId).then(() => setCopy("done"), () => setCopy("error")); };
  return (
    <>
      <Button variant="secondary" size="md" className={lookClass(look)} data-account-copy onClick={copyId}>{t("credits.copyAccountId")}</Button>
      {copy === "done" ? <small role="status">{t("credits.accountIdCopied")}</small> : null}
      {copy === "error" ? <small role="alert" className="credit-plan__error">{t("credits.accountIdCopyFailed")}</small> : null}
    </>
  );
}

/** The account the operator grants credits to, to copy and send, and the way out of the session. */
export function CloudAccountRow({ accountId, t }: { accountId: string; t: Translate }) {
  const [logout, setLogout] = useState<"idle" | "busy" | "failed">("idle");
  const leave = () => {
    setLogout("busy");
    cloudLogout(outcome => { remoteLogoutWarning = outcome === "remoteRevokeFailed"; })
      .then(() => setLogout("idle"), () => setLogout("failed"));
  };
  return (
    <div className="credit-account" data-cloud-account>
      <span className="credit-account__label">{t("credits.accountId")}</span>
      <code className="credit-account__id">{accountId}</code>
      <div className="credit-account__actions">
        <CopyAccountIdButton accountId={accountId} t={t} />
        <Button variant="secondary" size="md" className="settings-btn" data-cloud-logout disabled={logout === "busy"} onClick={leave}>{t("credits.logout")}</Button>
      </div>
      {logout === "failed" ? <small role="alert" className="credit-plan__error">{t("credits.logoutFailed")}</small> : null}
    </div>
  );
}
