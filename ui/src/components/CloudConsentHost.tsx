import { useState } from "react";
import { useI18n } from "../i18n";
import { cloudConsent } from "../hooks/useCreditPlan";
import { closeCloudConsent, useCloudConsentOpen } from "../lib/cloudConsentPrompt";
import { useAppStore } from "../store/useAppStore";
import { BetaConsent } from "./settings/BetaConsent";
import { Button, Modal } from "./ui";
import "../styles/ui-dialogs.css";

/** The terms changed while the person was signed in: the new text and one box, answered with the session's own token. No sign-out; the person runs the request again afterwards. */
export function CloudConsentHost() {
  const open = useCloudConsentOpen();
  const { t } = useI18n();
  const [agreed, setAgreed] = useState(false);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const close = () => { setAgreed(false); setState("idle"); closeCloudConsent(); };
  const send = () => {
    setState("busy");
    cloudConsent().then(() => { close(); useAppStore.getState().showToast(t("credits.consent.renewDone"), false); }, () => setState("failed"));
  };
  return (
    <Modal open={open} labelledBy="cloud-consent-title" size="md" onClose={close}>
      <div className="ui-dialog" data-cloud-consent>
        <h2 id="cloud-consent-title" className="ui-dialog__title">{t("credits.consent.renewTitle")}</h2>
        <div className="ui-dialog__body">
          <p>{t("credits.consent.renewBody")}</p>
          <BetaConsent t={t} agreed={agreed} onChange={setAgreed} />
          {state === "failed" ? <p role="alert" className="credit-plan__error">{t("credits.consent.renewFailed")}</p> : null}
        </div>
        <div className="ui-dialog__actions">
          <Button variant="secondary" onClick={close} data-modal-initial-focus>{t("common.cancel")}</Button>
          <Button variant="primary" disabled={!agreed || state === "busy"} onClick={send}>{t("credits.consent.renewAction")}</Button>
        </div>
      </div>
    </Modal>
  );
}
