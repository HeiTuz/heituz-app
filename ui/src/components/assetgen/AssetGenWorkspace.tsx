import { Select } from "../controls/Select";
import { InfoTip } from "../controls/InfoTip";
import { useCallback, useState } from "react";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { InFlightList } from "../InFlightList";
import { AssetMediaLightbox } from "./AssetMediaLightbox";
import { AssetGenErrorNotice } from "./AssetGenErrorNotice";
import { AssetGenGenerateButton } from "./AssetGenGenerateButton";
import { AssetGenProjectRail } from "./AssetGenProjectRail";
import { BackgroundPresetPicker } from "./BackgroundPresetPicker";
import { AssetGenModelPicker } from "./AssetGenModelPicker";
import { ProjectSelect } from "./ProjectSelect";
import { KeyingPanel } from "./KeyingPanel";
import { VectorizePanel } from "./VectorizePanel";

export function AssetGenWorkspace() {
  const { t } = useI18n();
  const prompt = useAppStore((s) => s.assetGenPrompt);
  const setPrompt = useAppStore((s) => s.setAssetGenPrompt);
  const kind = useAppStore((s) => s.assetGenKind);
  const setKind = useAppStore((s) => s.setAssetGenKind);
  const provider = useAppStore((s) => s.assetGenProvider);
  const videoDuration = useAppStore((s) => s.assetGenVideoDuration);
  const setVideoDuration = useAppStore((s) => s.setAssetGenVideoDuration);
  const videoResolution = useAppStore((s) => s.assetGenVideoResolution);
  const setVideoResolution = useAppStore((s) => s.setAssetGenVideoResolution);
  const videoAspect = useAppStore((s) => s.assetGenVideoAspect);
  const setVideoAspect = useAppStore((s) => s.setAssetGenVideoAspect);
  const items = useAppStore((s) => s.assetGenItems);
  const saveFailures = useAppStore((s) => s.assetGenSaveFailures);
  const retrySave = useAppStore((s) => s.retryAssetGenSave);
  const setKeyingTarget = useAppStore((s) => s.setKeyingTarget);
  const setVectorizeTarget = useAppStore((s) => s.setVectorizeTarget);
  const [previewItem, setPreviewItem] = useState<GenerateItem | null>(null);
  const [railSelectedId, setRailSelectedId] = useState<string | null>(null);
  const [projectAssetCount, setProjectAssetCount] = useState(0);
  const closePreview = useCallback(() => { setPreviewItem(null); setRailSelectedId(null); }, []);
  const openRailPreview = useCallback((item: GenerateItem, assetId: string) => {
    setRailSelectedId(assetId);
    setPreviewItem(item);
  }, []);
  const focusPrompt = useCallback(() => {
    document.getElementById("assetgen-prompt")?.focus();
  }, []);

  const isGrok = provider === "grok" || provider === "grok-api";
  const videoAllowed = isGrok;
  const effectiveKind = kind === "video" && !videoAllowed ? "image" : kind;
  const canGenerate = prompt.trim().length > 0;

  return (
    <section className="assetgen-workspace" aria-labelledby="assetgen-title">
      <aside className="assetgen-form">
        <div className="assetgen-form__fields">
        <h1 id="assetgen-title">{t("assetGen.title")} <InfoTip label={t("assetGen.title")}>{t("assetGen.lede")}</InfoTip></h1>
        <ProjectSelect />
        <div className="assetgen-field">
          <label className="assetgen-field__label" htmlFor="assetgen-prompt">{t("assetGen.prompt")}</label>
          <textarea
            id="assetgen-prompt"
            value={prompt}
            rows={4}
            placeholder={t("assetGen.promptPlaceholder")}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </div>
        <BackgroundPresetPicker />
        <AssetGenModelPicker />
        <div className="assetgen-field">
          <span className="assetgen-field__label" id="assetgen-kind-label">{t("assetGen.kind")} {!videoAllowed ? <InfoTip label={t("assetGen.kind")}>{t("assetGen.videoGrokOnly")}</InfoTip> : null}</span>
          <Select items={[{ value: "image", label: t("assetGen.kindImage") },
            { value: "video", label: t("assetGen.kindVideo"), disabled: !videoAllowed }]}
            value={effectiveKind} onChange={setKind} ariaLabel={t("assetGen.kind")} />
        </div>
        {effectiveKind === "video" ? (
          <div className="assetgen-field">
            <span className="assetgen-field__label" id="assetgen-video-label">{t("assetGen.videoOptions")}</span>
            <Select items={[3, 5, 8].map(value => ({ value: String(value), label: `${value}s` }))}
              value={String(videoDuration)} onChange={next => setVideoDuration(Number(next))} ariaLabel={t("assetGen.videoDuration")} />
            <Select items={(["480p", "720p"] as const).map(value => ({ value, label: value }))}
              value={videoResolution} onChange={setVideoResolution} ariaLabel={t("assetGen.videoResolution")} />
            <Select items={(["1:1", "16:9", "9:16"] as const).map(value => ({ value, label: value }))}
              value={videoAspect} onChange={setVideoAspect} ariaLabel={t("assetGen.videoAspect")} />
          </div>
        ) : null}
        </div>
        <div className="assetgen-form__submit">
          <AssetGenGenerateButton canGenerate={canGenerate} />
          <InFlightList />
        </div>
      </aside>
      <main className="assetgen-results">
        <div className="assetgen-results__main">
          <AssetGenErrorNotice />
          {items.length === 0 ? (
          <div className="assetgen-empty">
            {projectAssetCount > 0 ? (
              <>
                <h2>{t("assetGen.emptySessionTitle")}</h2>
                <InfoTip label={t("assetGen.emptySessionTitle")}>{t("assetGen.emptySessionBody")}</InfoTip>
              </>
            ) : (
              <>
                <h2>{t("assetGen.emptyTitle")}</h2>
                <InfoTip label={t("assetGen.emptyTitle")}>{t("assetGen.emptyBody")}</InfoTip>
                <button type="button" className="assetgen-empty__cta" onClick={focusPrompt}>
                  {t("assetGen.emptyCta")}
                </button>
              </>
            )}
          </div>
          ) : (
          <>
          <div className="assetgen-grid">
            {items.map((item) => {
              const isKeyed = item.kind === "edit";
              // A transparent generation already carries alpha, so it renders on
              // the checkerboard and is never offered to the keying flow.
              const isAlpha = item.backgroundPreset === "transparent";
              const isVideo = item.mediaType === "video";
              const fallback = t(isVideo ? "assetGen.videoFallback" : "assetGen.imageFallback");
              const mediaLabel = t(isVideo ? "assetGen.previewVideo" : "assetGen.previewImage", {
                prompt: item.prompt?.trim() || fallback,
              });
              return (
              <figure key={`${item.requestId}-${item.filename ?? item.createdAt}`} className={`assetgen-tile${isKeyed ? " is-keyed" : ""}${isAlpha ? " is-alpha" : ""}`}>
                {isKeyed ? <span className="assetgen-tile__badge">{t("keying.resultBadge")}</span> : null}
                <button
                  type="button"
                  className="assetgen-tile__media"
                  aria-label={mediaLabel}
                  onClick={() => setPreviewItem(item)}
                >
                  {isVideo ? (
                    <video
                      src={item.url || item.image}
                      poster={item.thumb || undefined}
                      muted
                      playsInline
                      preload="metadata"
                      aria-hidden="true"
                    />
                  ) : (
                    <img src={item.url || item.image} alt="" loading="lazy" />
                  )}
                  <span className="assetgen-tile__open-hint" aria-hidden="true">
                    {t(isVideo ? "assetGen.openHintVideo" : "assetGen.openHintImage")}
                  </span>
                </button>
                <figcaption title={item.prompt}>{item.prompt}</figcaption>
                {!isKeyed && !isAlpha ? (
                  <button type="button" className="assetgen-tile__key" onClick={() => setKeyingTarget(item)}>
                    {t("keying.open")}
                  </button>
                ) : null}
                {!isVideo && Boolean(item.filename) && !/\.svg$/i.test(item.filename ?? "") ? (
                  <button type="button" className="assetgen-tile__key" onClick={() => setVectorizeTarget(item)}>
                    {t("vectorize.open")}
                  </button>
                ) : null}
                {!isKeyed && item.requestId && saveFailures.includes(item.requestId) ? (
                  <button
                    type="button"
                    className="assetgen-tile__retry"
                    onClick={() => void retrySave(item.requestId!)}
                  >
                    {t("project.saveRetry")}
                  </button>
                ) : null}
              </figure>
              );
            })}
          </div>
          </>
          )}
        </div>
        <AssetGenProjectRail selectedAssetId={railSelectedId} onPreview={openRailPreview} onAssetsLoaded={setProjectAssetCount} />
      </main>
      <KeyingPanel />
      <VectorizePanel />
      {previewItem ? <AssetMediaLightbox item={previewItem} onClose={closePreview} /> : null}
    </section>
  );
}
