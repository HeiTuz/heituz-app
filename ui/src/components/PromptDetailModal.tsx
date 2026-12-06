import { useRef, useState } from "react";
import { useI18n } from "../i18n";
import type { PromptItem } from "../lib/api";
import { FavoriteStarIcon } from "./controls";
import { PhosphorIcon } from "./icons/PhosphorIcon";
import { Button, IconButton, Modal, StatusNote } from "./ui";
import "../styles/ui-dialogs.css";

export function PromptDetailModal({
  prompt,
  onClose,
  onLoad,
  onInsert,
  onDelete,
  onToggleFavorite,
}: {
  prompt: PromptItem;
  onClose: () => void;
  onLoad: () => void;
  onInsert: () => void;
  onDelete: () => void;
  onToggleFavorite: () => void;
}) {
  const { t } = useI18n();
  const [copyStatus, setCopyStatus] = useState<"idle" | "copying" | "done" | "error">("idle");
  const copyingRef = useRef(false);

  const handleCopy = async () => {
    if (copyingRef.current) return;
    copyingRef.current = true;
    setCopyStatus("copying");
    try {
      await navigator.clipboard.writeText(prompt.text);
      setCopyStatus("done");
    } catch {
      setCopyStatus("error");
    } finally {
      copyingRef.current = false;
    }
  };

  return (
    <Modal open labelledBy="prompt-detail-title" size="lg" purpose="info" onClose={() => onClose()}>
      <div className="ui-dialog">
        <div className="ui-dialog__head">
          <h2 id="prompt-detail-title" className="ui-dialog__title">
            {prompt.name || t("promptLibrary.untitled")}
          </h2>
          <IconButton label={t("common.close")} icon={<PhosphorIcon name="x" size={16} />} onClick={onClose} />
        </div>

        <div className="ui-dialog__body">
          <div className="ui-dialog__section">
            <div className="ui-dialog__label">{t("promptLibrary.content")}</div>
            <div className="ui-dialog__text prompt-detail__text">{prompt.text}</div>
          </div>

          {prompt.tags.length > 0 && (
            <div className="ui-dialog__section">
              <div className="ui-dialog__label">{t("promptLibrary.tags")}</div>
              <div className="ui-dialog__tags">
                {prompt.tags.map((tag) => (
                  <span key={tag} className="ui-dialog__tag">
                    #{tag}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="prompt-detail__copy-status" role="status" aria-live="polite" aria-atomic="true">
          {copyStatus === "done" ? <StatusNote tone="done" live="off">{t("toast.promptCopied")}</StatusNote> : null}
          {copyStatus === "error" ? (
            <StatusNote tone="error" live="off" title={t("toast.copyFailed")}>{t("promptLibrary.copyManually")}</StatusNote>
          ) : null}
        </div>

        <div className="ui-dialog__actions">
          <Button className="ui-dialog__apart" onClick={onDelete}>{t("common.delete")}</Button>
          <Button isLoading={copyStatus === "copying"} onClick={() => void handleCopy()}>{t("promptLibrary.copy")}</Button>
          <Button onClick={onInsert}>{`+ ${t("promptLibrary.insert")}`}</Button>
          <Button
            className="ui-dialog__favorite"
            icon={<FavoriteStarIcon size={14} filled={prompt.isFavorite} />}
            onClick={onToggleFavorite}
            aria-pressed={prompt.isFavorite}
          >
            {prompt.isFavorite ? t("promptLibrary.unfavorite") : t("promptLibrary.favorite")}
          </Button>
          <Button variant="primary" onClick={onLoad} data-modal-initial-focus>{t("promptLibrary.load")}</Button>
        </div>
      </div>
    </Modal>
  );
}
