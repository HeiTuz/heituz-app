import { useState } from "react";
import type { PresetFeedItemView } from "../../../../shared/preset/feedTypes";
import { useI18n } from "../../i18n";
import { feedGroupLabel, formatFeedDate } from "../../lib/presetFeedModel";
// The feed's rules sit on top of the base card's and several are equally specific, so the base sheet has to come first wherever a card is drawn.
import "../../styles/studio-home.css";
import "../../styles/preset-feed.css";

/** A preset's picture; a thumbnail that fails to load says so instead of leaving an empty box. `onRatio` reports the file's own width over height once it loads. */
export function FeedThumb({ src, alt, eager, onRatio }: { src: string; alt: string; eager?: boolean; onRatio?: (ratio: number) => void }) {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  if (failed) return <div className="home-preset__fallback" role="img" aria-label={alt || t("home.mediaUnavailable")}>{t("home.mediaUnavailable")}</div>;
  return <img src={src} alt={alt} loading={eager ? "eager" : "lazy"} decoding="async" onError={() => setFailed(true)}
    onLoad={onRatio ? (event) => { const { naturalWidth, naturalHeight } = event.currentTarget; if (naturalWidth > 0 && naturalHeight > 0) onRatio(naturalWidth / naturalHeight); } : undefined} />;
}

/** One preset of the feed as a card: cover, title, family chip and date. Opens the preset's details; it never starts anything. */
export function FeedCard({ preset, eager, onOpen }: { preset: PresetFeedItemView; eager?: boolean; onOpen: (preset: PresetFeedItemView) => void }) {
  const { t, locale } = useI18n();
  return (
    <button className="home-preset home-preset--feed" type="button" onClick={() => onOpen(preset)} aria-label={t("presets.cardLabel", { title: preset.title })}>
      <div className="home-preset__visual"><FeedThumb src={preset.cover} alt="" {...(eager ? { eager } : {})} /></div>
      <div className="home-preset__caption">
        <span className="home-preset__text">
          <strong>{preset.title}</strong>
          <small><span className="preset-chip">{feedGroupLabel(preset, t)}</span><time dateTime={preset.date}>{formatFeedDate(preset.date, locale)}</time></small>
        </span>
      </div>
    </button>
  );
}
