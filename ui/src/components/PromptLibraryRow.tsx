import { useRef, useState } from "react";
import { useI18n } from "../i18n";
import type { PromptItem } from "../lib/api";
import { FavoriteStarIcon } from "./controls";
import { PromptDetailModal } from "./PromptDetailModal";
import { Button, IconButton } from "./ui";

export function PromptLibraryRow({
  prompt,
  onLoad,
  onInsert,
  onDelete,
  onToggleFavorite,
}: {
  prompt: PromptItem;
  onLoad: () => void;
  onInsert: () => void;
  onDelete: () => void;
  onToggleFavorite: () => void;
}) {
  const { t } = useI18n();
  const [detailOpen, setDetailOpen] = useState(false);
  const detailButtonRef = useRef<HTMLButtonElement>(null);
  const openDetail = () => {
    detailButtonRef.current?.focus();
    setDetailOpen(true);
  };

  const preview = prompt.text.length > 45 ? prompt.text.slice(0, 45) + "..." : prompt.text;

  return (
    <>
      <div className="prompt-library-row" onClick={openDetail}>
        <button
          ref={detailButtonRef}
          type="button"
          className="prompt-library-row__main"
          aria-label={`${t("promptLibrary.previewPrompt")}: ${prompt.name || t("promptLibrary.untitled")}`}
          aria-haspopup="dialog"
          onClick={(e) => {
            e.stopPropagation();
            openDetail();
          }}
        >
          <span className="prompt-library-row__title">{prompt.name || t("promptLibrary.untitled")}</span>
          <span className="prompt-library-row__preview">{preview}</span>
        </button>
        <div className="prompt-library-row__actions">
          <Button
            size="sm"
            className="prompt-library-row__insert"
            onClick={(e) => {
              e.stopPropagation();
              onInsert();
            }}
            title={t("promptLibrary.insert")}
            label={t("promptLibrary.insert")}
          >
            +
          </Button>
          <IconButton
            size="sm"
            variant="ghost"
            className={`prompt-library-row__star${prompt.isFavorite ? " prompt-library-row__star--on" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite();
            }}
            label={prompt.isFavorite ? t("promptLibrary.unfavorite") : t("promptLibrary.favorite")}
            aria-pressed={prompt.isFavorite}
            icon={<FavoriteStarIcon filled={prompt.isFavorite} />}
          />
          <span className="prompt-library-row__chevron">›</span>
        </div>
      </div>

      {detailOpen && (
        <PromptDetailModal
          prompt={prompt}
          onClose={() => setDetailOpen(false)}
          onLoad={() => {
            onLoad();
            setDetailOpen(false);
          }}
          onInsert={() => {
            onInsert();
            setDetailOpen(false);
          }}
          onDelete={onDelete}
          onToggleFavorite={onToggleFavorite}
        />
      )}
    </>
  );
}
