import { useState } from "react";
import { useI18n } from "../../i18n";
import { OAUTH_CHANGED_EVENT } from "../../hooks/useOAuthStatus";
import { fetchApi } from "../../lib/api-core";
import type { LoginProvider } from "../../lib/accountLoginClient";
import { Button, StatusNote } from "../ui";

/**
 * Disconnect an account: two presses (the second names what it does), then the stored session is removed on this computer. Nothing
 * of the user's account at the provider changes; they log in again whenever they want. Everything that shows the account reads it
 * again through the same change event a login uses.
 */
export function AccountDisconnect({ provider, onDone }: { provider: LoginProvider; onDone: () => void }) {
  const { t } = useI18n();
  const [step, setStep] = useState<"idle" | "confirm" | "working" | "failed">("idle");
  const disconnect = async () => {
    setStep("working");
    try {
      const res = await fetchApi("/api/auth/disconnect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider }) });
      if (!res.ok) return setStep("failed");
      window.dispatchEvent(new Event(OAUTH_CHANGED_EVENT));
      onDone();
      setStep("idle");
    } catch { setStep("failed"); }
  };
  if (step === "working") return <StatusNote tone="progress" live="polite">{t("settings.account.disconnecting")}</StatusNote>;
  if (step === "confirm") {
    return (
      <div className="account-login__row" role="group" aria-label={t("settings.account.action.disconnect")}>
        <p className="settings-row__microcopy">{t("settings.account.disconnectNote")}</p>
        <Button variant="destructive" size="md" className="settings-btn" onClick={() => void disconnect()}>{t("settings.account.action.disconnectConfirm")}</Button>
        <Button variant="secondary" size="md" className="settings-btn" onClick={() => setStep("idle")}>{t("settings.account.action.cancel")}</Button>
      </div>
    );
  }
  return (
    <>
      {step === "failed" ? <StatusNote tone="error">{t("settings.account.disconnectFailed")}</StatusNote> : null}
      <Button variant="secondary" size="md" className="settings-btn" onClick={() => setStep("confirm")}>{t("settings.account.action.disconnect")}</Button>
    </>
  );
}
