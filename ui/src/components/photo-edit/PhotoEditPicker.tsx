import { useMemo, useState } from "react";
import { useI18n } from "../../i18n";
import { getGalleryItemKey } from "../../lib/galleryNavigation";
import { photoEditCurrentCandidate, photoEditRecentItems } from "../../lib/photoEditPicker";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { RecentMedia } from "../home/HomeRecentRow";
import { PhotoEditFileZone } from "./PhotoEditFileZone";
import { ResultsLoadMore } from "../library/ResultsLoadMore";
import { PageHeader } from "../shell/PageHeader";
import { Notice } from "../ui";
import { editSessionText } from "../../i18n/uiEditSession";
import { usePhotoLabel } from "./usePhotoLabel";

function CurrentCard({ item, onOpen }: { item: GenerateItem; onOpen: () => void }) {
  const { t } = useI18n();
  const promptOf = usePhotoLabel();
  return (
    <button type="button" className="photo-edit-picker__current"
      aria-label={t("photoEdit.continueAria", { prompt: promptOf(item) })} onClick={onOpen}>
      <span className="photo-edit-picker__thumb"><RecentMedia item={item} featured /></span>
      <span className="photo-edit-picker__current-copy">
        <strong>{t("photoEdit.continue")}</strong>
        <span>{promptOf(item)}</span>
      </span>
    </button>
  );
}

function RecentResults({ items, onPick }: { items: GenerateItem[]; onPick: (item: GenerateItem) => void }) {
  const { t, locale } = useI18n();
  const promptOf = usePhotoLabel();
  return (
    <section aria-labelledby="photo-edit-recent-title">
      <h2 id="photo-edit-recent-title">{t("photoEdit.recentTitle")}</h2>
      {items.length === 0 ? (
        <div className="home-recent-empty" role="status">
          <p>{t("photoEdit.recentEmpty")}</p>
          {/* Every retouch tool runs here, on this computer, and asks no account for it; the list says what is offered. */}
          <ul className="photo-edit-picker__intro">
            <li>{t("photoEdit.intro.face")}</li>
            <li>{t("photoEdit.intro.skin")}</li>
            <li>{t("photoEdit.intro.color")}</li>
          </ul>
          <Notice tone="info" className="photo-edit-picker__beta" title={editSessionText(locale, "betaTitle")}>{editSessionText(locale, "betaBody")}</Notice>
          <p className="photo-edit-picker__intro-note">{t("photoEdit.intro.noAccount")}</p>
        </div>
      ) : (
        <div className="home-recent-row" role="list" aria-label={t("photoEdit.recentTitle")}>
          {items.map((item, index) => (
            <figure key={getGalleryItemKey(item)} className="home-recent-card" role="listitem">
              <button type="button" className="home-recent-card__open"
                aria-label={t("photoEdit.pickAria", { prompt: promptOf(item) })} onClick={() => onPick(item)}>
                <RecentMedia item={item} featured={index === 0} />
              </button>
            </figure>
          ))}
        </div>
      )}
    </section>
  );
}

/** The first step of the photo-edit screen: which photo to edit. `onPicked` is called with the chosen photo once the store holds it. */
export function PhotoEditPicker({ onPicked }: { onPicked: (item: GenerateItem) => void }) {
  const { t } = useI18n();
  const history = useAppStore((state) => state.history);
  const current = useAppStore(photoEditCurrentCandidate);
  const selectHistory = useAppStore((state) => state.selectHistory);
  const importLocalImageToHistory = useAppStore((state) => state.importLocalImageToHistory);
  const [importing, setImporting] = useState(false);
  const recent = useMemo(() => photoEditRecentItems(history), [history]);

  const pickRecent = (item: GenerateItem): void => {
    selectHistory(item);
    onPicked(item);
  };
  const importFile = async (file: File): Promise<void> => {
    setImporting(true);
    const item = await importLocalImageToHistory(file);
    setImporting(false);
    if (item) onPicked(item);
  };

  return (
    <div className="photo-edit-picker">
      <div className="photo-edit-picker__inner">
        <PageHeader titleId="photo-edit-title" title={t("nav.photoEdit")} description={t("photoEdit.title")} />
        <div className="photo-edit-picker__top">
          {current && <CurrentCard item={current} onOpen={() => onPicked(current)} />}
          <PhotoEditFileZone busy={importing} onFile={(file) => void importFile(file)} />
        </div>
        <RecentResults items={recent} onPick={pickRecent} />
        <ResultsLoadMore showSessions={false} favoritesOnly={false} query="" />
      </div>
    </div>
  );
}
