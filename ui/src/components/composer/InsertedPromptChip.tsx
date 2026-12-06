import { useI18n } from "../../i18n";

type InsertedPromptChipProps = {
  readonly name: string;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly onMove: (direction: "up" | "down") => void;
  readonly onRemove: () => void;
};

/** A prompt block the library put into the composer: its name, the two moves (before or after the main prompt) and the removal. */
export function InsertedPromptChip({ name, canMoveUp, canMoveDown, onMove, onRemove }: InsertedPromptChipProps) {
  const { t } = useI18n();
  return (
    <div className="composer__prompt-chip" title={name}>
      <span className="composer__prompt-chip-plus" aria-hidden="true">
        +
      </span>
      <span className="composer__prompt-chip-title">{name}</span>
      <div className="composer__prompt-chip-actions">
        <button
          type="button"
          className="composer__prompt-chip-move"
          onClick={() => onMove("up")}
          disabled={!canMoveUp}
          aria-label={t("prompt.moveBlockUp", { name })}
          title={t("prompt.moveBlockUp", { name })}
        >
          ^
        </button>
        <button
          type="button"
          className="composer__prompt-chip-move"
          onClick={() => onMove("down")}
          disabled={!canMoveDown}
          aria-label={t("prompt.moveBlockDown", { name })}
          title={t("prompt.moveBlockDown", { name })}
        >
          v
        </button>
        <button
          type="button"
          className="composer__prompt-chip-remove"
          onClick={onRemove}
          aria-label={t("promptLibrary.removeInserted", { name })}
        >
          x
        </button>
      </div>
    </div>
  );
}
