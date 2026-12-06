import { useEffect, useRef, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { homeText } from "../../i18n/uiHome";
import { feedFilterLabel } from "../../lib/presetFeedModel";
import { Button, StatusNote } from "../ui";
import type { FeedPhotoStyle } from "../../lib/photoStyles";
import type { PresetList } from "../presets/usePresetFeed";

interface StylesStripProps {
  readonly selectedId: string | null;
  readonly feed: readonly FeedPhotoStyle[];
  readonly list: PresetList;
  readonly family: string | null;
  readonly disabled: boolean;
  readonly onFamilyChange: (family: string | null) => void;
  readonly onSelect: (id: string) => void;
}

interface StyleTileProps {
  readonly id: string;
  readonly label: string;
  readonly family: string;
  readonly swatch: ReactNode;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onSelect: (id: string) => void;
}

function StyleTile({ id, label, family, swatch, selected, disabled, onSelect }: StyleTileProps) {
  return (
    <li>
      <button type="button" className={`styles-studio__style${selected ? " is-selected" : ""}`} data-style-id={id} data-family={family} aria-pressed={selected} disabled={disabled}
        title={`${family} · ${label}`} onClick={() => onSelect(id)}>
        {swatch}
        <span className="styles-studio__style-name">{label}</span>
      </button>
    </li>
  );
}

export function StylesStrip({ selectedId, feed, list, family, disabled, onFamilyChange, onSelect }: StylesStripProps) {
  const { t, locale } = useI18n();
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const picked = listRef.current?.querySelector<HTMLElement>(".styles-studio__style.is-selected");
    picked?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selectedId]);
  const loading = list.status === "loading" && feed.length === 0;
  const failed = list.status === "error";
  const empty = !loading && !failed && feed.length === 0;
  // The tiles shorten names to fit the strip; the picked one is spelled out in full below it.
  const selectedTitle = feed.find((style) => style.id === selectedId)?.title;
  return (
    <section className="styles-studio__row" aria-labelledby="styles-strip-title" aria-busy={list.status === "loading"}>
      <div className="styles-studio__row-head">
        <h2 id="styles-strip-title">{t("styles.pickStyle")}</h2>
        {list.families.length >= 2 ? (
          <select className="styles-studio__family" aria-label={t("presets.familyLabel")} value={family ?? ""} disabled={disabled}
            onChange={(event) => onFamilyChange(event.target.value || null)}>
            <option value="">{t("presets.familyAll")}</option>
            {list.families.map((entry) => <option key={entry.family} value={entry.family}>{`${feedFilterLabel(entry.family, t)} (${entry.count})`}</option>)}
          </select>
        ) : null}
      </div>
      {loading ? <p className="styles-studio__feed-state" role="status">{t("home.feed.loading")}</p> : null}
      {failed ? (
        <StatusNote tone="error" className="styles-studio__feed-state">
          <span>{homeText(locale, "feedUnreadable")}</span>
          <Button variant="ghost" size="sm" className="styles-studio__text-btn" onClick={list.retry}>{t("presets.retry")}</Button>
        </StatusNote>
      ) : null}
      {empty ? <StatusNote tone="info" live="polite" className="styles-studio__feed-state">{family ? t("presets.noMatch") : homeText(locale, "feedEmpty")}</StatusNote> : null}
      {feed.length > 0 && !failed ? (
        <>
          <ul ref={listRef} className="styles-studio__styles">
            {feed.map((style) => {
              const swatch = <span className="styles-studio__swatch styles-studio__swatch--cover" aria-hidden="true"><img src={style.cover} alt="" loading="lazy" draggable={false} /></span>;
              return <StyleTile key={style.id} id={style.id} label={style.title} family={style.family} swatch={swatch} selected={selectedId === style.id} disabled={disabled} onSelect={onSelect} />;
            })}
          </ul>
          {selectedTitle ? <p className="styles-studio__selected-name" aria-hidden="true">{selectedTitle}</p> : null}
          {list.hasMore ? (
            <Button className="styles-studio__more" disabled={list.loadingMore || disabled} onClick={list.loadMore}>
              {list.loadingMore ? t("common.loading") : t("presets.loadMore")}
            </Button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
