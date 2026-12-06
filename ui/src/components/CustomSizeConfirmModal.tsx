import { useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import type { CustomSizeAdjustmentReason } from "../lib/size";
import { Button, Modal } from "./ui";
import "../styles/ui-dialogs.css";

function reasonKey(reasons: CustomSizeAdjustmentReason[]): string {
  if (reasons.includes("ratio")) return "sizeConfirm.reasonRatio";
  if (reasons.includes("maxPixels") || reasons.includes("pixels")) return "sizeConfirm.reasonPixels";
  if (reasons.includes("minPixels")) return "sizeConfirm.reasonMinPixels";
  if (reasons.includes("min")) return "sizeConfirm.reasonMin";
  if (reasons.includes("maxEdge") || reasons.includes("max")) return "sizeConfirm.reasonMax";
  return "sizeConfirm.reasonSnap";
}

/** A custom size the app has to change before it can use it: what was asked, what it becomes and why, and a choice. Cancel holds first focus. */
export function CustomSizeConfirmModal() {
  const pending = useAppStore((s) => s.customSizeConfirm);
  const confirm = useAppStore((s) => s.confirmCustomSizeAdjustment);
  const cancel = useAppStore((s) => s.cancelCustomSizeAdjustment);
  const { t } = useI18n();
  const [answering, setAnswering] = useState(false);

  if (!pending) return null;

  // Approving can ask one more thing before it goes on (the confirmation of a run of several images, a dialog of the plan's own that is not on this
  // layer). This dialog steps aside while the answer runs so that one is not drawn under it, and returns if the answer was no: the size is still
  // to be decided then, as it was.
  const approve = async () => {
    setAnswering(true);
    try { await confirm(); } finally { setAnswering(false); }
  };

  const requested = `${pending.requestedW}x${pending.requestedH}`;
  const adjusted = `${pending.adjustedW}x${pending.adjustedH}`;

  // Escape cancels; a press on the scrim does not (the size is answered, not dismissed).
  return (
    <Modal open={!answering} labelledBy="custom-size-confirm-title" describedBy="custom-size-confirm-body" size="md" purpose="form" onClose={() => cancel()}>
      <div className="ui-dialog">
        <h2 id="custom-size-confirm-title" className="ui-dialog__title">{t("sizeConfirm.title")}</h2>
        <div id="custom-size-confirm-body" className="ui-dialog__body">
          <p>{t("sizeConfirm.body")}</p>
          <dl className="ui-dialog__pairs">
            <div className="ui-dialog__pair">
              <dt>{t("sizeConfirm.requested")}</dt>
              <dd>{requested}</dd>
            </div>
            <div className="ui-dialog__pair">
              <dt>{t("sizeConfirm.adjusted")}</dt>
              <dd>{adjusted}</dd>
            </div>
          </dl>
          <p className="ui-dialog__hint">{t(reasonKey(pending.reasons))}</p>
        </div>
        <div className="ui-dialog__actions">
          <Button onClick={cancel} data-modal-initial-focus>{t("sizeConfirm.cancel")}</Button>
          <Button variant="primary" onClick={() => void approve()}>{t("sizeConfirm.approve")}</Button>
        </div>
      </div>
    </Modal>
  );
}
