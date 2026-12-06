import { useAccountViews } from "../../hooks/useAccountViews";
import { useCreditPlan } from "../../hooks/useCreditPlan";
import { useI18n } from "../../i18n";
import { mpwBlockReason, mpwRunBlocked } from "../../lib/mpwGate";
import { openAccountSettings } from "../../lib/settingsFocus";
import { useMpwStore } from "../../store/mpwStore";

/** True while MPW is on and its account cannot be used: the generate button stays off and the notice below it says why. */
export function useMpwRunBlocked(): boolean {
  return useMpwStore(mpwRunBlocked);
}

/**
 * The two ways to run MPW when no account is usable: connect one, or (when the credit plans exist) run it on credits - shown now,
 * off, so the second way is not a surprise. Only the notice shows them: the refining is on and its account is gone. With the
 * refining off the create form asks for one connection only, the image account's.
 */
export function MpwWays() {
  const { t } = useI18n();
  const engine = useMpwStore((state) => state.engine);
  const views = useAccountViews();
  // The credit way exists only once payments are open; in the beta there is nothing to pay with, so the button is not drawn.
  const answer = useCreditPlan();
  const creditsOpen = answer?.state === "ready" && answer.paymentsOpen !== false;
  // An account whose login ended is asked to log in again, in the same words the settings card uses.
  const expired = (engine === "codex" ? views.chatgpt : engine === "grok" ? views.grok : null)?.status === "expired";
  return (
    <>
      <button type="button" className="mpw-switch__action mpw-switch__action--primary" onClick={() => openAccountSettings("connections")}>{t(expired ? "home.connect.expiredAction" : "home.connect.action")}</button>
      {creditsOpen ? <button type="button" className="mpw-switch__action" disabled>{t("mpw.useCredits")} · {t("model.soon")}</button> : null}
    </>
  );
}

/**
 * MPW is switched on and has no usable account. Nothing is planned or sent, and nothing quietly runs without MPW. Two ways on:
 * connect an account, or (when the credit plans exist) run MPW on credits - shown now, off, so the second way is not a surprise.
 * Turning MPW off is the third. Each is its own button.
 */
export function MpwBlockedNotice() {
  const { t } = useI18n();
  const reason = useMpwStore(mpwBlockReason);
  const configure = useMpwStore((state) => state.configure);
  if (!reason) return null;
  return (
    <div className="mpw-blocked" role="alert">
      <p className="mpw-blocked__reason">{t(reason === "model" ? "mpw.modelUnavailable" : "mpw.disconnected")}{reason === "disconnected" ? ` · ${t("cost.line.subscriptionNote")}` : ""}</p>
      <div className="mpw-blocked__actions">
        {reason === "disconnected" ? <MpwWays /> : null}
        <button type="button" className="mpw-switch__action" onClick={() => { configure({ enabled: false }); }}>{t("mpw.turnOff")}</button>
      </div>
    </div>
  );
}
