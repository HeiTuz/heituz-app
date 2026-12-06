import { useI18n } from "../i18n";
import { Button, Modal } from "./ui";
import "../styles/ui-dialogs.css";

type Props = {
  open: boolean;
  providerLabel: string;
  reason: string;
  hint?: string;
  onClose: () => void;
};

/** Why a provider cannot be turned on: the reason, an optional hint, and one answer. */
export function ApiDisabledModal({ open, providerLabel, reason, hint, onClose }: Props) {
  const { t } = useI18n();
  const title = t("apiDisabled.title", { provider: providerLabel });
  return (
    <Modal open={open} labelledBy="api-disabled-title" size="sm" purpose="info" onClose={() => onClose()}>
      <div className="ui-dialog">
        <h2 id="api-disabled-title" className="ui-dialog__title">{title}</h2>
        <div className="ui-dialog__body">
          <p>{reason}</p>
          {hint ? <p className="ui-dialog__hint">{hint}</p> : null}
        </div>
        <div className="ui-dialog__actions">
          <Button variant="primary" onClick={onClose} data-modal-initial-focus>{t("common.ok")}</Button>
        </div>
      </div>
    </Modal>
  );
}
