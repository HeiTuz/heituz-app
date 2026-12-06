import { useState, type CSSProperties } from "react";
import { InfoTip } from "../controls/InfoTip";
import type { PresetFeedItemView } from "../../../../shared/preset/feedTypes";
import { useI18n } from "../../i18n";
import { useIsMobile } from "../../hooks/useIsMobile";
import { feedGroupLabel, formatFeedDate } from "../../lib/presetFeedModel";
import { applyFeedPreset } from "../../store/applyFeedPreset";
import { Button, Drawer, Sheet } from "../ui";
import { FeedThumb } from "./FeedCard";

/** Until a picture has loaded, its ratio is the preset's (4:5 when the preset has none); the file's own ratio replaces it on load. */
const LANDSCAPE_FROM = 1.15;
function aspectNumber(aspect: string | null): number {
  const match = aspect === null ? null : /^(\d+):(\d+)$/.exec(aspect);
  return match && Number(match[1]) > 0 && Number(match[2]) > 0 ? Number(match[1]) / Number(match[2]) : 0.8;
}

/** The pictures, the facts and the prompt as it will be put in the form. */
function DetailBody({ preset }: { preset: PresetFeedItemView }) {
  const { t, locale } = useI18n();
  const [ratios, setRatios] = useState<Record<string, number>>({});
  const fallback = aspectNumber(preset.aspect);
  const ratioOf = (src: string) => ratios[src] ?? fallback;
  // Wide pictures go two to a row (four across would be too small); everything else shares one row.
  const wide = preset.images.length > 0 && ratioOf(preset.images[0]!) > LANDSCAPE_FROM;
  return (
    <div className="preset-detail__body">
      <ul className={`preset-detail__images${wide ? " preset-detail__images--wide" : ""}`} aria-label={t("presets.detail.images")} tabIndex={0}>
        {preset.images.map((src, index) => (
          <li key={src} style={{ "--preset-image-ratio": ratioOf(src) } as CSSProperties}>
            <FeedThumb src={src} alt={t("presets.detail.imageAlt", { title: preset.title, n: index + 1 })} onRatio={(ratio) => setRatios((known) => (known[src] === ratio ? known : { ...known, [src]: ratio }))} />
          </li>
        ))}
      </ul>
      <dl className="preset-detail__meta">
        <div><dt>{t("presets.detail.family")}</dt><dd><span className="preset-chip">{feedGroupLabel(preset, t)}</span></dd></div>
        {preset.aspect ? <div><dt>{t("presets.detail.aspect")}</dt><dd>{preset.aspect}</dd></div> : null}
        <div><dt>{t("presets.detail.model")}</dt><dd>{preset.modelLabel}</dd></div>
        <div><dt>{t("presets.detail.date")}</dt><dd><time dateTime={preset.date}>{formatFeedDate(preset.date, locale)}</time></dd></div>
      </dl>
      <section aria-labelledby="preset-detail-prompt-title">
        <h3 id="preset-detail-prompt-title" className="preset-detail__heading">{t("presets.detail.prompt")}</h3>
        <div className="preset-detail__prompt">{preset.prompt}</div>
      </section>
    </div>
  );
}

interface ActionsProps { readonly preset: PresetFeedItemView; readonly applying: boolean; readonly onClose: () => void; readonly onApply: () => void }

/** Close, the post it came from (opened in the system browser), and "create with this style": the last fills the form and nothing is generated from here. */
function DetailActions({ preset, applying, onClose, onApply }: ActionsProps) {
  const { t } = useI18n();
  return (
    <div className="preset-detail__actions">
      <InfoTip label={t("presets.detail.apply")}>{t("presets.detail.note")}</InfoTip>
      <Button variant="secondary" size="md" className="preset-detail__btn" data-autofocus data-modal-initial-focus onClick={onClose}>{t("common.close")}</Button>
      {preset.source.permalink
        ? <a className="preset-detail__source" href={preset.source.permalink} target="_blank" rel="noopener noreferrer">{t("presets.detail.source")}</a>
        : null}
      <Button variant="primary" size="md" className="preset-detail__btn" disabled={applying} onClick={onApply}>{t("presets.detail.apply")}</Button>
    </div>
  );
}

/**
 * One preset in full, over the screen it was opened from: a sheet on a phone (`ui/Sheet`), a drawer from the side on a desktop. Its pictures, the prompt as it
 * will be put in the form, the ratio, the model, and the post it came from. "Create with this style" fills the form and opens it; nothing is generated from here.
 * `onApplied` runs after the dialog has closed on a filled form, for a screen that is already the form and has to show it itself.
 */
export function PresetDetail({ preset, onClose, onApplied }: { preset: PresetFeedItemView; onClose: () => void; onApplied?: () => void }) {
  const phone = useIsMobile();
  const [applying, setApplying] = useState(false);

  async function apply() {
    setApplying(true);
    try {
      if (await applyFeedPreset(preset)) { onClose(); onApplied?.(); }
    } finally {
      setApplying(false);
    }
  }

  const content = <>
    <h2 id="preset-detail-title" className="preset-detail__title">{preset.title}</h2>
    <DetailBody preset={preset} />
    <DetailActions preset={preset} applying={applying} onClose={onClose} onApply={() => void apply()} />
  </>;
  return phone
    ? <Sheet open onClose={() => onClose()} label={preset.title} height="tall" padding={3} className="preset-detail preset-detail--sheet" data-testid="preset-detail">{content}</Sheet>
    : <Drawer isOpen onOpenChange={(open) => { if (!open) onClose(); }} label={preset.title} width={640} className="preset-detail" data-testid="preset-detail">{content}</Drawer>;
}
