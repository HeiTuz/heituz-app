import { useI18n } from "../../i18n";
import { Button, SelectableCard } from "../ui";
import type { GenerateItem } from "../../types";

interface StylesCandidatesProps {
  readonly items: readonly GenerateItem[];
  readonly selected: string | null;
  readonly compared: string | null;
  readonly onSelect: (filename: string) => void;
  readonly onCompare: (filename: string) => void;
}

/** The reel shows saved generations of this exact photo/style input, newest first. */
export function StylesCandidates({ items, selected, compared, onSelect, onCompare }: StylesCandidatesProps) {
  const { t } = useI18n();
  if (!items.length) return null;
  return (
    <section className="styles-studio__row" aria-labelledby="styles-candidates-title">
      <div className="styles-studio__row-head">
        <h2 id="styles-candidates-title">{t("assetGen.candidates")} · {items.length}</h2>
      </div>
      <ul className="styles-studio__candidates">
        {items.map((item, index) => (
          <li key={item.filename} className="styles-studio__candidate-item">
            <SelectableCard
              className="styles-studio__candidate" data-testid="style-candidate" padding={0}
              label={`${t("assetGen.candidates")} ${index + 1}`} isSelected={selected === item.filename}
              onChange={() => { if (item.filename) onSelect(item.filename); }}
            >
              <img src={item.thumb || item.url || item.image} alt="" draggable={false} />
              <span>{index + 1}</span>
            </SelectableCard>
            {items.length > 1 && item.filename ? (
              <Button variant={compared === item.filename ? "secondary" : "ghost"} size="sm" className="styles-studio__compare-choice" data-testid="style-compare-choice"
                disabled={selected === item.filename} aria-pressed={compared === item.filename}
                label={t("styles.compareCandidate", { n: index + 1 })} onClick={() => onCompare(item.filename!)}>
                {t("styles.compare")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
