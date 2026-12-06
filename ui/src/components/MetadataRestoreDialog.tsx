import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { Button, Modal } from "./ui";
import "../styles/ui-dialogs.css";

function valueOrDash(value?: string | number | boolean | null): string {
  if (value === undefined || value === null || value === "") return "-";
  return String(value);
}

export function MetadataRestoreDialog() {
  const { t } = useI18n();
  const pending = useAppStore((s) => s.metadataRestore);
  const applyMetadataRestore = useAppStore((s) => s.applyMetadataRestore);
  const addMetadataRestoreAsReference = useAppStore((s) => s.addMetadataRestoreAsReference);
  const cancelMetadataRestore = useAppStore((s) => s.cancelMetadataRestore);

  if (!pending) return null;

  const meta = pending.metadata;
  const prompt = meta.userPrompt || meta.prompt || meta.revisedPrompt || "";

  // A choice about the file's settings: Escape cancels, a press on the scrim does not.
  return (
    <Modal open labelledBy="metadata-restore-title" size="lg" purpose="form" onClose={() => cancelMetadataRestore()}>
      <div className="ui-dialog metadata-restore">
        <h2 id="metadata-restore-title" className="ui-dialog__title">{t("metadata.restoreTitle")}</h2>
        <div className="ui-dialog__body metadata-restore__body">
          <p>{t("metadata.restoreBody")}</p>
          <div className="metadata-restore__preview">
            <img src={pending.image} alt={t("metadata.imageAlt")} />
            <div className="metadata-restore__details">
              <div>
                <span>{t("metadata.prompt")}</span>
                <strong title={prompt}>{valueOrDash(prompt)}</strong>
              </div>
              <div>
                <span>{t("metadata.size")}</span>
                <strong>{valueOrDash(meta.size)}</strong>
              </div>
              <div>
                <span>{t("metadata.quality")}</span>
                <strong>{valueOrDash(meta.quality)}</strong>
              </div>
              <div>
                <span>{t("metadata.model")}</span>
                <strong>{valueOrDash(meta.model)}</strong>
              </div>
              <div>
                <span>{t("metadata.source")}</span>
                <strong>
                  {pending.source === "png-comment"
                    ? t("metadata.sourcePngComment")
                    : t("metadata.sourceXmp")}
                </strong>
              </div>
            </div>
          </div>
        </div>
        <div className="ui-dialog__actions">
          <Button onClick={cancelMetadataRestore} data-modal-initial-focus>{t("common.cancel")}</Button>
          <Button onClick={addMetadataRestoreAsReference}>{t("metadata.useAsReferenceOnly")}</Button>
          <Button variant="primary" onClick={applyMetadataRestore}>{t("metadata.applySettings")}</Button>
        </div>
      </div>
    </Modal>
  );
}
