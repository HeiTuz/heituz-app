import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { FEED_STYLE_PREFIX, feedPhotoStyle, resolveFeedStyle, styleRatioOfSize, type StyleAspectRatio } from "../../lib/photoStyles";
import { usePresetList } from "../presets/usePresetFeed";
import { homeText } from "../../i18n/uiHome";
import { Button } from "../ui";
import { PageHeader } from "../shell/PageHeader";
import { StylesPhotoRow } from "./StylesPhotoRow";
import { StylesStrip } from "./StylesStrip";
import { StylesPreview } from "./StylesPreview";
import { StylesModelLine } from "./StylesModelLine";
import { useMyPhotos, type MyPhotosError } from "./useMyPhotos";
import { cancelStyleRun, clearStyleRunFailure, runStyle, styleReferenceLimit, useStyleRun } from "./styleRunStore";
import { StylesRatioPicker } from "./StylesRatioPicker";
import { photosToSend } from "../../lib/photoReferences";
import { StylesCandidates } from "./StylesCandidates";
import { StylesActionBar } from "./StylesActionBar";
import { useStyleCandidates } from "./useStyleCandidates";
import { useStylesGuard } from "./stylesGuard";

function PhotosLoadError({ retry }: { readonly retry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="styles-studio__feed-state" role="alert">
      <p>{t("styles.loadFailed")}</p>
      <Button variant="ghost" size="sm" className="styles-studio__text-btn" onClick={retry}>{t("presets.retry")}</Button>
    </div>
  );
}

/** Why a run ended without a picture, in one line. A credit model is refused before the run starts; the notice above the button says what to do. */
function failureText(reason: "failed" | "noReferenceLane" | "canceledInDoubt" | "creditModel", t: (key: string) => string, locale: Parameters<typeof homeText>[0]): string {
  if (reason === "creditModel") return homeText(locale, "stylesCreditTitle");
  return reason === "noReferenceLane" ? t("styles.referenceUnavailable") : t(`styles.${reason}`);
}

export function StylesWorkspace() {
  const { t, locale } = useI18n();
  const showToast = useAppStore((s) => s.showToast);
  const onError = useCallback((kind: MyPhotosError) => showToast(t(`styles.${kind}Failed`), true), [showToast, t]);
  const state = useStyleRun((s) => s.state);
  const photos = useMyPhotos(onError, state.kind === "running" || state.kind === "done" ? state.photoId : null);
  const [family, setFamily] = useState<string | null>(null);
  const feed = usePresetList({ family, query: "" }, photos.styleId?.slice(FEED_STYLE_PREFIX.length));
  const feedStyles = useMemo(() => feed.presets.map(feedPhotoStyle), [feed.presets]);
  const [managing, setManaging] = useState(false);
  const [pickedRatio, setPickedRatio] = useState<StyleAspectRatio | null>(null);
  const running = state.kind === "running";
  useEffect(() => { if (!photos.photos?.length) setManaging(false); }, [photos.photos?.length]);
  // A failure line is about the photo and style it was tried with; picking another one clears it.
  useEffect(() => { clearStyleRunFailure(); }, [photos.selectedId, photos.styleId]);

  const style = useMemo(() => resolveFeedStyle(feedStyles, photos.styleId), [feedStyles, photos.styleId]);
  const setStyleId = photos.setStyleId;
  useEffect(() => {
    if (feed.status === "loading" || feed.status === "error") return;
    const nextId = style?.id ?? null;
    if (nextId !== photos.styleId) setStyleId(nextId);
  }, [feed.status, style?.id, photos.styleId, setStyleId]);
  const limit = useAppStore(styleReferenceLimit);
  const { guard } = useStylesGuard();
  const canApply = style !== null && feed.status !== "loading" && feed.status !== "error" && limit > 0;
  // The ratio asked for. The picker and the run both turn one the selected lane does not take into the closest it does.
  const ratio = pickedRatio ?? (style ? styleRatioOfSize(style.size) : "2:3");
  // A6: the marked photos of the same person go with the picked one, as many as the selected model takes.
  const companions = useMemo(() => (photos.photos ?? []).filter((photo) => photos.companionIds.includes(photo.id)),
    [photos.photos, photos.companionIds]);
  const sent = useMemo(() => photos.selected ? photosToSend(photos.selected, companions, limit) : [],
    [photos.selected, companions, limit]);
  const found = useStyleCandidates(style, sent);
  const { result, compared, candidates } = found;
  const sending = sent.length;
  const wanted = photos.selected ? 1 + companions.filter((photo) => photo.id !== photos.selected!.id).length : 0;
  const note = wanted < 2 ? null : sending < wanted ? t("styles.togetherCapped", { n: sending, wanted }) : t("styles.togetherCount", { n: sending });
  const apply = () => { if (photos.selected && style && canApply) void runStyle(photos.selected, style, { companions, ratio }); };
  const original = photos.photos === null ? null : photos.selected?.url ?? "none";
  return (
    <main className="styles-studio" aria-labelledby="styles-studio-title">
      <PageHeader title={t("nav.styles")} description={homeText(locale, "stylesSubtitle")} titleId="styles-studio-title" className="styles-studio__head" />
      <StylesPreview original={original} result={result?.url || result?.image || null} compared={compared?.url || compared?.image || null}
        resultNumber={result ? candidates.indexOf(result) + 1 : 0} comparedNumber={compared ? candidates.indexOf(compared) + 1 : null}
        running={running} onCancel={cancelStyleRun} />
      <div className="styles-studio__controls">
        <StylesCandidates items={candidates} selected={result?.filename ?? null} compared={compared?.filename ?? null}
          onSelect={found.select} onCompare={found.toggleCompare} />
        {photos.loadError ? <PhotosLoadError retry={photos.retryLoad} /> : (
          <StylesPhotoRow
            photos={photos.photos ?? []} selectedId={photos.selectedId} defaultId={photos.defaultId}
            managing={managing} adding={photos.adding} locked={running} candidatesStatus={found.status}
            onSelect={photos.setSelectedId} onAdd={(file) => void photos.add(file)}
            onSetDefault={(id) => photos.setDefaultId(photos.defaultId === id ? null : id)}
            onRemove={(id) => void photos.remove(id)} onToggleManage={() => setManaging((on) => !on)}
            companionIds={photos.companionIds} onToggleCompanion={photos.toggleCompanion} note={note}
          />
        )}
        <StylesStrip selectedId={style?.id ?? null} feed={feedStyles} list={feed} family={family} disabled={running || feed.status === "loading"}
          onFamilyChange={setFamily} onSelect={photos.setStyleId} />
        {state.kind === "failed" ? <p className="styles-studio__error" role="alert">{failureText(state.reason, t, locale)}</p> : null}
        {photos.photos === null ? null : (
          <div className="styles-studio__footer">
            <StylesRatioPicker wanted={ratio} disabled={running} onChange={setPickedRatio} />
            <StylesActionBar hasPhoto={Boolean(photos.selected)} running={running} canApply={canApply} result={result} onApply={apply} />
            {limit === 0 && state.kind !== "failed" && guard === "clear" ? <p className="styles-studio__error" role="status">{t("styles.referenceUnavailable")}</p> : null}
            <StylesModelLine />
          </div>
        )}
      </div>
    </main>
  );
}
