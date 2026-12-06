import { useI18n } from "../i18n";
import type { GenerationRequestLogEntry } from "../lib/api";
import { Button, IconButton, Modal, StatusMark } from "./ui";
import { PhosphorIcon } from "./icons/PhosphorIcon";
import "../styles/ui-dialogs.css";

/**
 * Detail popup for one generation-request log row (260819 unit).
 *
 * It is a Modal like every dialog: the browser's top layer carries it, so it sits above the drawer it was opened from (on mobile the right
 * panel is a transformed drawer, and a fixed element inside it would be dragged along) and above any other dialog under it.
 */
export function GenerationLogDetailModal({
  entry,
  onClose,
  onCopyPrompt,
}: {
  entry: GenerationRequestLogEntry;
  onClose: () => void;
  onCopyPrompt: (entry: GenerationRequestLogEntry) => void;
}) {
  const { t } = useI18n();
  const failed = entry.succeeded === 0;

  return (
    <Modal open labelledBy="generation-log-detail-title" size="lg" purpose="info" onClose={() => onClose()}>
      <div className="ui-dialog">
        <div className="ui-dialog__head">
          <h2 id="generation-log-detail-title" className="ui-dialog__title">
            {t("generationLog.detailTitle")}
            <StatusMark tone={failed ? "error" : "done"} label={`${entry.succeeded}/${entry.requested}`} />
          </h2>
          <IconButton label={t("common.close")} icon={<PhosphorIcon name="x" size={16} />} onClick={onClose} />
        </div>

        <dl className="ui-dialog__grid">
          <dt className="ui-dialog__label">{t("generationLog.detailTime")}</dt>
          <dd>{new Date(entry.createdAt).toLocaleString()}</dd>

          <dt className="ui-dialog__label">{t("generationLog.detailRequestId")}</dt>
          <dd className="ui-dialog__mono">{entry.requestId}</dd>

          <dt className="ui-dialog__label">{t("generationLog.detailCounts")}</dt>
          <dd>{entry.succeeded} / {entry.requested}</dd>

          {entry.error ? (
            <>
              <dt className="ui-dialog__label">{t("generationLog.detailError")}</dt>
              <dd className="ui-dialog__mono">{entry.error}</dd>
            </>
          ) : null}

          {entry.errorMessage ? (
            <>
              <dt className="ui-dialog__label">{t("generationLog.detailErrorMessage")}</dt>
              <dd>{entry.errorMessage}</dd>
            </>
          ) : null}
        </dl>

        <div className="ui-dialog__section">
          <div className="ui-dialog__label">{t("generationLog.detailPrompt")}</div>
          <div className="ui-dialog__text">{entry.prompt || t("generationLog.detailPromptEmpty")}</div>
        </div>

        <div className="ui-dialog__actions">
          <Button variant="primary" onClick={() => onCopyPrompt(entry)} data-modal-initial-focus>{t("generationLog.copy")}</Button>
        </div>
      </div>
    </Modal>
  );
}
