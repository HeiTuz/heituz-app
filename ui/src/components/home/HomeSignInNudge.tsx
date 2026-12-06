import { useState } from "react";
import { Button } from "../ui";
import { useI18n } from "../../i18n";
import { openAccountSettings } from "../../lib/settingsFocus";
import { SIGN_IN_NUDGE_DISMISSED_STORAGE_KEY } from "../../store/persistenceRegistry";

function readDismissed(): boolean {
  try {
    return localStorage.getItem(SIGN_IN_NUDGE_DISMISSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * The one-line suggestion to sign in to HeiTuz. `connect` sits under the connect action and has no dismiss; `account` is its own
 * line for a user who already connected an AI account and is remembered as closed on this device. The action opens the plan block.
 */
export function HomeSignInNudge({ kind }: { readonly kind: "connect" | "account" }) {
  const { t } = useI18n();
  const [dismissed, setDismissed] = useState(readDismissed);
  if (kind === "account" && dismissed) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(SIGN_IN_NUDGE_DISMISSED_STORAGE_KEY, "1");
    } catch {
      /* ignore storage errors */
    }
    setDismissed(true);
  };
  return (
    <p className={`home-connect__nudge home-connect__nudge--${kind}`} data-sign-in-nudge={kind}>
      <span>{t("home.signIn.note")}</span>
      <Button variant="ghost" size="sm" className="home-connect__nudge-action" onClick={() => openAccountSettings("plan")}>{t("home.signIn.action")}</Button>
      {kind === "account" ? <Button variant="ghost" size="sm" className="home-connect__nudge-action home-connect__nudge-dismiss" onClick={dismiss}>{t("home.signIn.dismiss")}</Button> : null}
    </p>
  );
}
