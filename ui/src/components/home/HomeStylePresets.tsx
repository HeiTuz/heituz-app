import type { PresetFeedItemView } from "../../../../shared/preset/feedTypes";
import { StatusNote } from "../ui";
import { useI18n } from "../../i18n";
import { homeText } from "../../i18n/uiHome";
import { openPresets } from "../../lib/navigate";
import { openPresetFromHome } from "../../store/presetScreenStore";
import { FeedCard } from "../presets/FeedCard";
import { useHomeFeed } from "../presets/usePresetFeed";
import { InfoTip } from "../controls/InfoTip";

/**
 * "Choose a style to begin": the newest presets of the feed (what the Threads daily automation published), eight of them, with
 * "more" opening the full list. The section always holds its place: while the feed answers it says so, with no feed it says there is
 * nothing yet (and offers nothing to retry), and a request that failed, or a feed the server cannot read, says so and offers to try again.
 *
 * Home leaves for the list screen on a card or on "more"; a screen that must not be left for a card (create) passes its own handlers.
 */
export function HomeStylePresets({ onOpen = openPresetFromHome, onMore = openPresets }: { onOpen?: (preset: PresetFeedItemView) => void; onMore?: () => void }) {
  const { t, locale } = useI18n();
  const { status, presets, retry } = useHomeFeed();
  return (
    <section className="home-presets home-presets--feed" aria-labelledby="home-presets-title" aria-busy={status === "loading"}>
      <div className="home-presets__heading">
        <div><h2 id="home-presets-title">{t("home.studio.presetsTitle")} <InfoTip label={t("home.studio.presetsTitle")}>{t("home.feed.hint")}</InfoTip></h2></div>
        {status === "empty" ? null : <button className="home-presets__more" type="button" onClick={onMore} aria-label={t("home.feed.moreLabel")}>{t("home.feed.more")}</button>}
      </div>
      {status === "error" ? (
        <StatusNote tone="error" className="home-presets__loading">
          <span>{homeText(locale, "feedUnreadable")}</span>{" "}
          <button className="home-presets__more" type="button" onClick={retry}>{t("presets.retry")}</button>
        </StatusNote>
      ) : status === "loading" ? <p className="home-presets__loading" role="status">{t("home.feed.loading")}</p>
        : status === "empty" ? <StatusNote tone="info" live="polite" className="home-presets__loading">{homeText(locale, "feedEmpty")}</StatusNote> : (
        <div className="home-presets__grid" role="list" aria-label={t("home.feed.listLabel")}>
          {presets.map((preset, index) => <div key={preset.id} role="listitem" className="home-presets__item"><FeedCard preset={preset} eager={index < 4} onOpen={onOpen} /></div>)}
        </div>
      )}
    </section>
  );
}
