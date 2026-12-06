import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { Button } from "../ui";

interface StylesPreviewProps {
  /** null while the saved photos are still loading; "none" when there are none. */
  readonly original: string | null | "none";
  readonly result: string | null;
  readonly compared: string | null;
  readonly resultNumber: number;
  readonly comparedNumber: number | null;
  readonly running: boolean;
  readonly onCancel: () => void;
}

function Busy({ onCancel }: { readonly onCancel: () => void }) {
  const { t } = useI18n();
  return (
    <div className="styles-studio__busy" role="status">
      <span className="styles-studio__spinner" data-motion-essential="true" aria-hidden="true" />
      <span className="styles-studio__busy-title">{t("styles.running")}</span>
      <span className="styles-studio__busy-hint">{t("styles.runningHint")}</span>
      <Button className="styles-studio__cancel" onClick={onCancel}>{t("styles.cancel")}</Button>
    </div>
  );
}

/**
 * The big picture. With a result, pressing and holding shows the original underneath, the way photo filter apps compare; the
 * "original" button does the same for a keyboard or a screen reader. While a run is going the photo stays under a spinner.
 */
export function StylesPreview({ original, result, compared, resultNumber, comparedNumber, running, onCancel }: StylesPreviewProps) {
  const { t } = useI18n();
  const [holding, setHolding] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  useEffect(() => { setShowOriginal(false); }, [result, compared]);
  if (original === null) return <div className="styles-studio__preview" aria-busy="true" />;
  if (original === "none") {
    return (
      <div className="styles-studio__preview styles-studio__preview--empty">
        <p className="styles-studio__empty-title">{t("styles.emptyTitle")}</p>
        <p className="styles-studio__empty-body">{t("styles.emptyBody")}</p>
      </div>
    );
  }
  const compare = Boolean(result) && !running;
  const twoCandidates = Boolean(result && compared && comparedNumber !== null);
  const seeingOriginal = !result || holding || showOriginal;
  return (
    <div className="styles-studio__preview">
      {twoCandidates ? (
        <div className="styles-studio__compare" data-testid="style-two-candidate-compare">
          <figure className="styles-studio__compare-panel">
            <img data-testid="style-compare-primary" src={result!} alt={t("styles.candidateAlt", { n: resultNumber })} draggable={false} />
            <figcaption>{t("assetGen.candidates")} {resultNumber}</figcaption>
          </figure>
          <figure className="styles-studio__compare-panel">
            <img data-testid="style-compare-secondary" src={compared!} alt={t("styles.candidateAlt", { n: comparedNumber! })} draggable={false} />
            <figcaption>{t("assetGen.candidates")} {comparedNumber}</figcaption>
          </figure>
        </div>
      ) : <img
        className="styles-studio__image"
        src={seeingOriginal || !result ? original : result}
        alt={seeingOriginal ? t("styles.originalAlt") : t("styles.resultAlt")}
        draggable={false}
        onPointerDown={compare ? () => setHolding(true) : undefined}
        onPointerUp={() => setHolding(false)}
        onPointerLeave={() => setHolding(false)}
        onPointerCancel={() => setHolding(false)}
        onContextMenu={compare ? (event) => event.preventDefault() : undefined}
      />}
      {compare && !twoCandidates ? (
        <button type="button" className="styles-studio__chip" aria-pressed={showOriginal} title={t("styles.holdToCompare")} onClick={() => setShowOriginal((on) => !on)}>
          {t("styles.original")}
        </button>
      ) : null}
      {running ? <Busy onCancel={onCancel} /> : null}
    </div>
  );
}
